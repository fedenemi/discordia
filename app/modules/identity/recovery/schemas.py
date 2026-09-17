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


class PasswordResetRequest(BaseModel):
    """Bound recovery-link and new-password input before security processing."""

    model_config = ConfigDict(extra="forbid")

    reset_id: str = Field(max_length=128)
    token: str = Field(max_length=128)
    new_password: str = Field(min_length=1, max_length=128)
    new_password_confirmation: str = Field(min_length=1, max_length=128)


class InvalidRecoveryLinkErrorResponse(BaseModel):
    """Hide whether a reset ID, bearer, expiry, or terminal state rejected use."""

    code: str = "invalid_recovery_link"
    message: str = "Password recovery link is invalid or expired."


class PasswordConfirmationMismatchErrorResponse(BaseModel):
    """Report only that the submitted password fields differ."""

    code: str = "password_confirmation_mismatch"
    message: str = "Password confirmation does not match."
