from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from app.main import app, get_sumup_service
from app.models import PaymentResponse
from .reader import SimulatedReader


@pytest.fixture
def kiosk():
    reader = SimulatedReader()
    app.dependency_overrides[get_sumup_service] = lambda: reader
    try:
        yield TestClient(app), reader
    finally:
        app.dependency_overrides.pop(get_sumup_service)


def order():
    return dict(attempt_id=str(uuid4()), items=[dict(item_type="Food & Drink", price="5.00")],
                total_amount="5.00")


@pytest.mark.parametrize("cancel", [True, False])
def test_recovery_and_exclusion(kiosk, cancel):
    client, reader = kiosk
    data = order()
    url = "/api/checkout/" + data["attempt_id"]
    for _ in range(2):
        assert client.post("/api/checkout", json=data).json()["success"]
    if cancel:
        assert client.post(url + "/cancel").json()["state"] == "CANCELLING"
    for _ in range(2):
        assert client.post(url + "/check").json()["state"] == ("CANCELLING" if cancel else "PENDING")
        assert client.post("/api/checkout", json=order()).json()["status_code"] == 409
    assert reader.submissions == 1
    expected = "CANCELLED" if cancel else "SUCCESSFUL"
    assert client.post(url + "/check").json()["state"] == expected
    assert client.post("/api/checkout", json=order()).json()["success"]
    assert client.post(url + "/cancel").json()["state"] == expected
    assert not reader.cancelled


@pytest.mark.parametrize("code", [201, 408, 503])
def test_no_reference_blocks_resubmission(kiosk, code):
    client, reader = kiosk
    reader.process_payment = lambda _: PaymentResponse(success=code == 201, status_code=code, message="")
    data = order()
    assert not client.post("/api/checkout", json=data).json()["success"]
    assert client.post("/api/checkout/" + data["attempt_id"] + "/check").json()["state"] == "UNVERIFIED"
    assert client.post("/api/checkout", json=order()).json()["status_code"] == 409


@pytest.mark.parametrize("change", [dict(amount=6), dict(currency="EUR"), dict(transaction_id=None)])
def test_unmatched_receipt(kiosk, change):
    client, reader = kiosk
    data = order()
    client.post("/api/checkout", json=data)
    reader.find_transaction_status = lambda _: dict(
        found=True, status="SUCCESSFUL", transaction_id="tx", amount=5, currency="GBP") | change
    assert client.post("/api/checkout/" + data["attempt_id"] + "/check").json()["state"] == "PENDING"


def test_check_before_late_submission_prevents_charge(kiosk):
    client, reader = kiosk
    data = order()
    status = client.post("/api/checkout/" + data["attempt_id"] + "/check")
    assert status.json()["state"] == "FAILED"
    assert not client.post("/api/checkout", json=data).json()["success"]
    assert reader.submissions == 0
