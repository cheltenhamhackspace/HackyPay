"""Persistent single-reader checkout coordination. One process per reader."""
import os
import sqlite3
from contextlib import contextmanager, closing
from decimal import Decimal
from threading import Lock

from fastapi import HTTPException

from .models import PaymentResponse

# Terminate targets the reader, so never let it race a new submission.
reader_lock = Lock()


@contextmanager
def journal():
    with closing(sqlite3.connect(os.getenv("PAYMENT_DB", "payments.sqlite3"))) as db:
        db.row_factory = sqlite3.Row
        with db:
            db.execute("""CREATE TABLE IF NOT EXISTS payments (
                id TEXT PRIMARY KEY, created TEXT DEFAULT CURRENT_TIMESTAMP,
                updated TEXT DEFAULT CURRENT_TIMESTAMP, cart TEXT, pence INTEGER,
                state TEXT, client_id TEXT, transaction_id TEXT, reason TEXT,
                active INTEGER UNIQUE CHECK(active IS NULL OR active = 1))""")
            yield db


def read(key):
    with journal() as db:
        row = db.execute("SELECT * FROM payments WHERE id=?", (key,)).fetchone()
    if not row:
        raise HTTPException(404, "Unknown payment")
    return row


def update(key, state, *, final=False, client=None, transaction=None, reason=None):
    with journal() as db:
        db.execute("""UPDATE payments SET state=?, updated=CURRENT_TIMESTAMP,
            active=?, client_id=coalesce(?,client_id), transaction_id=?, reason=?
            WHERE id=? AND active=1""",
            (state, None if final else 1, client, transaction, reason, key))


def submit(request, service):
    key = str(request.attempt_id)
    with journal() as db:
        inserted = db.execute("""INSERT OR IGNORE INTO payments
            (id,cart,pence,state,active) VALUES (?,?,?,'SUBMITTING',1)""",
            (key, request.model_dump_json(), int(request.total_amount * 100)))
        if not inserted.rowcount:
            previous = db.execute("SELECT cart FROM payments WHERE id=?", (key,)).fetchone()
            if previous and previous["cart"] == request.model_dump_json():
                return PaymentResponse(success=True, attempt_id=key, status_code=202,
                                       message="Check existing payment")
            return PaymentResponse(success=False, status_code=409,
                                   message="Another payment needs checking. Ask for assistance.")

    with reader_lock:
        try:
            result = service.process_payment(request)
        except Exception:
            update(key, "UNVERIFIED")
            raise
        result.attempt_id = key
        if result.success and result.client_transaction_id:
            update(key, "PENDING", client=result.client_transaction_id)
        elif not result.success and result.status_code in (400, 401, 402, 403, 404, 409, 422, 429):
            update(key, "FAILED", final=True, reason=result.message)
        else:
            update(key, "UNVERIFIED")
            result.success = False
            result.message = "Payment unverified. Do not pay again."
        return result


def check(key, service):
    # A lost POST may still be in flight. Reserve its key before telling the
    # browser it is safe to retry. A delayed submission cannot use it again.
    with journal() as db:
        db.execute("""INSERT OR IGNORE INTO payments (id,state,reason)
                      VALUES (?, 'FAILED', 'Checkout did not reach the reader')""", (key,))
    row = read(key)
    if row["active"] and row["client_id"]:
        tx = service.find_transaction_status(row["client_id"])
        state = tx.get("status")
        with reader_lock:
            if tx.get("found") and state in ("FAILED", "CANCELLED", "REFUNDED", "CHARGE_BACK"):
                update(key, state, final=True, transaction=tx.get("transaction_id"))
            elif (tx.get("found") and state == "SUCCESSFUL" and tx.get("transaction_id")
                  and tx.get("currency") == "GBP" and tx.get("amount") is not None
                  and Decimal(str(tx["amount"])) * 100 == row["pence"]):
                update(key, state, final=True, transaction=tx["transaction_id"])
        row = read(key)
    return {field: row[field] for field in ("state", "transaction_id", "reason")}


def cancel(key, service):
    with reader_lock:
        row = read(key)
        if row["state"] == "PENDING":
            update(key, "CANCELLING")
            if not service.terminate():
                update(key, "UNVERIFIED")
        return {"state": read(key)["state"]}


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description="Reconcile only after checking SumUp and stopping the kiosk")
    parser.add_argument("--resolve")
    parser.add_argument("--outcome", choices=["SUCCESSFUL", "CANCELLED"])
    parser.add_argument("--transaction")
    args = parser.parse_args()
    if args.resolve:
        if not args.outcome or (args.outcome == "SUCCESSFUL" and not args.transaction):
            parser.error("Provide outcome and, for a successful payment, the transaction ID")
        read(args.resolve)
        update(args.resolve, args.outcome, final=True, transaction=args.transaction,
               reason="Manually reconciled")
    with journal() as db:
        for row in db.execute("SELECT id,created,pence,state,client_id FROM payments WHERE active=1"):
            print(dict(row))
