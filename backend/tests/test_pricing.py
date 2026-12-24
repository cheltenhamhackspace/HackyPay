import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.main import app
from app.models import CartItem, ItemsConfig, ItemTypeConfig
from app.services.items_service import items_service


def category(**kwargs):
    return ItemTypeConfig(id="test", name="Test", description="Test", icon="T", enabled=True, **kwargs)


def test_existing_catalogues_keep_manual_entry():
    item = category()
    assert item.pricing.presets == [100, 200, 500]
    assert item.accepts(CartItem(item_type="Test", price="1.23"))


@pytest.mark.parametrize("pricing,units,price", [
    (dict(mode="fixed", price_pence=250), None, "2.50"),
    (dict(mode="duration", rate_pence=1200), 15, "3.00"),
    (dict(mode="duration", rate_pence=100), 10, "0.17"),
    (dict(mode="duration", rate_pence=3), 30, "0.02"),
    (dict(mode="weight", rate_pence=4), 35, "1.40"),
])
def test_pricing_rules(pricing, units, price):
    item = category(pricing=pricing)
    assert item.accepts(CartItem(item_type="Test", price=price, units=units, quantity=2))
    assert not item.accepts(CartItem(item_type="Test", price="0.99", units=units))


@pytest.mark.parametrize("pricing", [
    dict(mode="fixed", price_pence=0),
    dict(mode="manual", presets=[1, 2, 3, 4, 5]),
    dict(mode="weight", rate_pence=0.5),
    dict(mode="duration", rate_pence=-1),
])
def test_invalid_price_config(pricing):
    with pytest.raises(ValidationError):
        category(pricing=pricing)


def test_invalid_idle_seconds():
    with pytest.raises(ValidationError):
        ItemsConfig(item_types=[], settings={"idle_seconds": 10})


def test_checkout_rejects_stale_calculated_price(monkeypatch):
    item = category(pricing=dict(mode="duration", rate_pence=1200, presets=[15]))
    monkeypatch.setattr(items_service, "_config", ItemsConfig(item_types=[item], settings={}))
    client = TestClient(app)
    assert client.get("/api/item-types").json()["item_types"][0]["pricing"]["presets"] == [15]
    response = client.post("/api/checkout", json={
        "items": [dict(item_type="Test", price="1.00", units=15)],
        "total_amount": "1.00",
    })
    assert response.json()["status_code"] == 400
    assert "Price has changed" in response.json()["message"]
