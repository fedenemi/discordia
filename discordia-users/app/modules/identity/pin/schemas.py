"""Define the public transport contract for device-bound PIN access."""

from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field

_PIN_PATTERN = r"^[0-9]+$"
_DEVICE_CREDENTIAL_PATTERN = r"^[A-Za-z0-9_-]+$"


class EnrollPinRequest(BaseModel):
    """Accept only bounded ASCII digits for a new device PIN."""

    model_config = ConfigDict(extra="forbid")

    pin: str = Field(min_length=6, max_length=64, pattern=_PIN_PATTERN)


class EnrollPinResponse(BaseModel):
    """Return the installation credential once for platform secure storage."""

    device_credential: str
    created_at: datetime


class CreatePinSessionRequest(BaseModel):
    """Require possession of the canonical device credential and its numeric PIN."""

    model_config = ConfigDict(extra="forbid")

    device_credential: str = Field(
        min_length=43,
        max_length=43,
        pattern=_DEVICE_CREDENTIAL_PATTERN,
    )
    pin: str = Field(min_length=6, max_length=64, pattern=_PIN_PATTERN)


class InvalidPinCredentialsResponse(BaseModel):
    """Collapse device, PIN, account, and credential-version failures."""

    code: str = "invalid_pin_credentials"
    message: str = "Device credential or PIN is invalid."


class PinTemporarilyLockedResponse(BaseModel):
    """Tell the client when PIN access can be attempted again."""

    code: str = "pin_temporarily_locked"
    message: str = "PIN access is temporarily locked; use email and password."
    retry_at: datetime


class PinEnrollmentUnavailableResponse(BaseModel):
    """Avoid describing account state when enrollment cannot be committed."""

    code: str = "pin_enrollment_unavailable"
    message: str = "PIN access cannot be configured for this session."
