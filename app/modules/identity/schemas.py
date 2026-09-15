"""Define public and internal HTTP schemas for authenticated sessions.

FastAPI validates these Pydantic models before application policy sees untrusted
credentials or Gateway-provided claims. Bounded login and refresh inputs prevent
unnecessary work, while distinct validation/error shapes keep mutable identity and
rejection details within their agreed contracts.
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


class RegisterAccountRequest(BaseModel):
    """Bound registration input before validation or memory-hard password work."""

    model_config = ConfigDict(extra="forbid")

    display_name: str = Field(min_length=1, max_length=100)
    email: str = Field(min_length=1, max_length=254)
    password: str = Field(min_length=1, max_length=128)
    refresh_token_delivery: RefreshTokenDelivery


class RefreshSessionRequest(BaseModel):
    """Bound one native credential while leaving authentication to session policy."""

    model_config = ConfigDict(extra="forbid")

    refresh_token: str = Field(
        max_length=128,
    )


class SessionValidationRequest(BaseModel):
    """Receive only immutable JWT claims already verified by Gateway."""

    model_config = ConfigDict(extra="forbid")

    user_id: UUID
    session_id: UUID
    security_version: int = Field(strict=True, ge=1)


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


class EmailInUseErrorResponse(BaseModel):
    """Disclose an existing registration because the product contract requires it."""

    code: str = "email_in_use"
    message: str = "Email is already in use."


class InvalidEmailErrorResponse(BaseModel):
    """Describe the rejected policy without returning validator detail or input."""

    code: str = "invalid_email"
    message: str = "Email format is invalid."


class WeakPasswordErrorResponse(BaseModel):
    """Expose the fixed parent-story policy without reflecting password material."""

    code: str = "weak_password"
    message: str = (
        "Password must be at least 8 characters and include an uppercase letter, "
        "a lowercase letter, and a number."
    )


class InvalidDisplayNameErrorResponse(BaseModel):
    """Give a stable error when a display name contains only whitespace."""

    code: str = "invalid_display_name"
    message: str = "Display name must not be blank."


class SessionValidationResponse(BaseModel):
    """Return current Users-owned identity after every mutable check succeeds."""

    user_id: UUID
    session_id: UUID
    security_version: int
    is_staff: bool


class InvalidSessionErrorResponse(BaseModel):
    """Keep every credential and current-state rejection indistinguishable."""

    code: str = "invalid_session"
    message: str = "Session is invalid or expired."


class UntrustedOriginErrorResponse(BaseModel):
    """Reject cross-origin cookie mutation without disclosing allowed origins."""

    code: str = "untrusted_origin"
    message: str = "Request origin is not allowed."
