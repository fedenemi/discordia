"""Define the public HTTP schemas owned by account registration."""

from pydantic import BaseModel, ConfigDict, Field

from app.modules.identity.sessions.schemas import RefreshTokenDelivery


class RegisterAccountRequest(BaseModel):
    """Bound registration input before validation or memory-hard password work."""

    model_config = ConfigDict(extra="forbid")

    display_name: str = Field(min_length=1, max_length=100)
    email: str = Field(min_length=1, max_length=254)
    password: str = Field(min_length=1, max_length=128)
    refresh_token_delivery: RefreshTokenDelivery


class EmailInUseErrorResponse(BaseModel):
    """Disclose an existing registration because the product contract requires it."""

    code: str = "email_in_use"
    message: str = "Email is already in use."


class InvalidEmailErrorResponse(BaseModel):
    """Describe malformed registration email without reflecting submitted input."""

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
