"""Local-only development server. Run from backend with python -m tests.reader."""
import os
from uuid import uuid4

from app.models import PaymentResponse


class SimulatedReader:
    def __init__(self, outcome="SUCCESSFUL"):
        self.outcome = outcome
        self.submissions = 0

    def process_payment(self, request):
        self.submissions += 1
        self.cancelled = False
        self.checks = 0
        self.amount = request.total_amount
        self.client = str(uuid4())
        return PaymentResponse(success=True, client_transaction_id=self.client,
                               status_code=201, message="Simulation")

    def check_reader_status(self):
        return dict(reader_id="simulator", online=True, state="IDLE")

    def terminate(self):
        self.cancelled = True
        return True

    def find_transaction_status(self, key):
        self.checks += 1
        if self.checks < 3 or key != self.client:
            return dict(found=False, status="NOT_FOUND")
        return dict(found=True, status="CANCELLED" if self.cancelled else self.outcome,
                    transaction_id="sim-" + key, amount=self.amount, currency="GBP")


if __name__ == "__main__":
    import tempfile
    import uvicorn
    from . import conftest
    from app.main import app, get_sumup_service

    with tempfile.TemporaryDirectory() as tmp:
        os.environ["PAYMENT_DB"] = tmp + "/simulation.sqlite3"
        reader = SimulatedReader(os.getenv("SIM_OUTCOME", "SUCCESSFUL"))
        app.dependency_overrides[get_sumup_service] = lambda: reader
        uvicorn.run(app, host="127.0.0.1", port=8014)
