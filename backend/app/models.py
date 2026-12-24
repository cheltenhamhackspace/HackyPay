from uuid import UUID, uuid4
from pydantic import BaseModel, Field, field_validator, model_validator
from typing import Annotated, List, Literal, Optional
from decimal import Decimal

PositiveUnit = Annotated[int, Field(strict=True, ge=1, le=99999)]


class ManualPrice(BaseModel, extra="forbid"):
    mode: Literal["manual"] = "manual"
    presets: list[PositiveUnit] = Field(default_factory=lambda: [100, 200, 500], max_length=4)


class FixedPrice(BaseModel, extra="forbid"):
    mode: Literal["fixed"]
    price_pence: PositiveUnit


class MeasuredPrice(BaseModel, extra="forbid"):
    mode: Literal["duration", "weight"]
    rate_pence: PositiveUnit
    presets: list[PositiveUnit] = Field(default_factory=list, max_length=4)

    def price_pence(self, units: int) -> int:
        # Minutes billed at the hourly rate, rounded half up to the penny.
        if self.mode == "duration":
            return (units * self.rate_pence + 30) // 60
        return units * self.rate_pence


class ItemTypeConfig(BaseModel):
    id: str
    name: str
    icon: str
    description: str
    enabled: bool
    pricing: ManualPrice | FixedPrice | MeasuredPrice = Field(
        default_factory=ManualPrice, discriminator="mode"
    )

    def accepts(self, item: "CartItem") -> bool:
        pricing = self.pricing
        if isinstance(pricing, MeasuredPrice):
            return item.units is not None and item.price * 100 == pricing.price_pence(item.units)
        if item.units is not None:
            return False
        return isinstance(pricing, ManualPrice) or item.price * 100 == pricing.price_pence


class ItemsConfig(BaseModel):
    item_types: List[ItemTypeConfig]
    settings: dict

    @model_validator(mode="after")
    def validate_catalogue(self):
        names = [item.name for item in self.item_types]
        if len(set(names)) != len(names):
            raise ValueError("Item names must be unique for checkout")
        timeout = self.settings.get("idle_seconds", 120)
        if type(timeout) is not int or not 30 <= timeout <= 3600:
            raise ValueError("idle_seconds must be an integer from 30 to 3600")
        return self


class CartItem(BaseModel):
    item_type: str = Field(..., min_length=1, max_length=100)
    price: Decimal = Field(..., gt=0, le=999.99, description="Price in GBP")
    units: PositiveUnit | None = None
    quantity: int = Field(default=1, gt=0, le=100)

    @field_validator('price')
    @classmethod
    def validate_price(cls, v):
        if v.as_tuple().exponent < -2:
            raise ValueError('Price cannot have more than 2 decimal places')
        return v

class CheckoutRequest(BaseModel):
    attempt_id: UUID = Field(default_factory=uuid4)
    items: List[CartItem] = Field(..., min_length=1, max_length=50)
    total_amount: Decimal = Field(..., gt=0, le=9999.99)
    description: Optional[str] = Field(None, max_length=500)

    @field_validator('total_amount')
    @classmethod
    def validate_total_amount(cls, v):
        if v.as_tuple().exponent < -2:
            raise ValueError('Total amount cannot have more than 2 decimal places')
        return v

    @model_validator(mode='after')
    def validate_total(self):
        calculated_total = sum(item.price * item.quantity for item in self.items)
        if calculated_total != self.total_amount:
            raise ValueError('Total amount does not match sum of items')
        return self

class PaymentResponse(BaseModel):
    attempt_id: Optional[str] = None
    success: bool
    transaction_id: Optional[str] = None
    client_transaction_id: Optional[str] = None
    message: str
    status_code: int


class ReaderStatus(BaseModel):
    reader_id: str
    online: bool
    state: Optional[str] = None
    last_seen: Optional[str] = None


class TransactionStatusResponse(BaseModel):
    found: bool
    status: Optional[str] = None
    transaction_id: Optional[str] = None
    amount: Optional[float] = None

class HealthCheck(BaseModel):
    status: str
    timestamp: str
    version: str = "1.5.0"

class ErrorResponse(BaseModel):
    error: str
    detail: Optional[str] = None
    timestamp: str
