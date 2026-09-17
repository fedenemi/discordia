"""Define the public HTTP schemas owned by password recovery."""

from pydantic import BaseModel, ConfigDict, Field


class PasswordRecoveryRequest(BaseModel):
    """Bound an unauthenticated email before recovery policy evaluates it."""

    model_config = ConfigDict(extra="forbid")

    email: str = Field(min_length=1, max_length=254)


class InvalidRecoveryEmailErrorResponse(BaseModel):
    """Describe malformed recovery email without reflecting submitted input."""

    code: str = "invalid_email"
    message: str = "Email format is invalid."


class PasswordRecoveryAcceptedResponse(BaseModel):
    """Keep every valid account and throttle outcome externally indistinguishable."""

    message: str = "If an account exists for that email, a password recovery email will be sent."


class RecoveryUnavailableErrorResponse(BaseModel):
    """Report disabled recovery without exposing key or deployment detail."""

    code: str = "recovery_unavailable"
    message: str = "Password recovery is temporarily unavailable."
