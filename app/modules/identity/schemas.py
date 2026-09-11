"""Define the JSON request and response shapes for the login endpoint.

FastAPI uses these Pydantic models before calling the route and again when serializing
its result. Input limits reject malformed or unexpectedly large credentials before
password hashing consumes work. The request explicitly selects cookie or response-
body delivery because browsers and native clients store refresh tokens differently.
The response exposes only the identity and token information promised by the API.
"""

from datetime import datetime
from enum import StrEnum
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class RefreshTokenDelivery(StrEnum):
    """Force callers to choose browser-cookie or native secure-storage delivery."""

    COOKIE = "cookie"
    BODY = "body"


class CreateSessionRequest(BaseModel):
    """Reject oversized work and unknown fields before password verification begins."""

    model_config = ConfigDict(extra="forbid")

    email: str = Field(min_length=1, max_length=254)
    password: str = Field(min_length=1, max_length=128)
    refresh_token_delivery: RefreshTokenDelivery


class SessionIdentity(BaseModel):
    """Return current presentation identity separately from the deliberately minimal JWT."""

    user_id: UUID
    session_id: UUID
    is_staff: bool


class CreateSessionResponse(BaseModel):
    """Represent both refresh channels while allowing the router to emit only one."""

    access_token: str
    token_type: str = "Bearer"
    access_token_expires_at: datetime
    session_expires_at: datetime
    identity: SessionIdentity
    refresh_token: str | None = None


class AuthenticationErrorResponse(BaseModel):
    """Keep every credential and account-state rejection externally indistinguishable."""

    code: str = "invalid_credentials"
    message: str = "Invalid email or password."
