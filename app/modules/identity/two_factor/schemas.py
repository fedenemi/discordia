"""Define bounded HTTP contracts for TOTP management and challenge verification."""

from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field, model_validator


class TwoFactorStateResponse(BaseModel):
    enabled: bool
    confirmed_at: datetime | None = None


class StartTotpEnrollmentResponse(BaseModel):
    provisioning_uri: str
    expires_at: datetime


class ConfirmTotpEnrollmentRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    code: str = Field(pattern=r"^[0-9]{6}$")


class ConfirmTotpEnrollmentResponse(BaseModel):
    recovery_codes: list[str]
    confirmed_at: datetime


class DisableTwoFactorRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    password: str = Field(min_length=1, max_length=128)


class TwoFactorChallengeResponse(BaseModel):
    two_factor_required: bool = True
    challenge: str
    expires_at: datetime


class VerifyTwoFactorSessionRequest(BaseModel):
    """Require a challenge and exactly one bounded second-factor input."""

    model_config = ConfigDict(extra="forbid")

    challenge: str = Field(min_length=1, max_length=128)
    totp_code: str | None = Field(default=None, pattern=r"^[0-9]{6}$")
    recovery_code: str | None = Field(default=None, min_length=1, max_length=64)

    @model_validator(mode="after")
    def require_exactly_one_factor(self) -> "VerifyTwoFactorSessionRequest":
        if (self.totp_code is None) == (self.recovery_code is None):
            raise ValueError("exactly one two-factor code is required")
        return self


class TwoFactorAlreadyEnabledResponse(BaseModel):
    code: str = "two_factor_already_enabled"
    message: str = "Two-factor authentication is already enabled."


class TwoFactorSetupUnavailableResponse(BaseModel):
    code: str = "two_factor_setup_unavailable"
    message: str = "Two-factor setup is unavailable or expired."


class InvalidTwoFactorCodeResponse(BaseModel):
    code: str = "invalid_two_factor_code"
    message: str = "Two-factor code is invalid or expired."


class InvalidTwoFactorChallengeResponse(BaseModel):
    code: str = "invalid_two_factor_challenge"
    message: str = "Two-factor challenge is invalid or expired."


class TwoFactorAttemptsExceededResponse(BaseModel):
    code: str = "two_factor_attempts_exceeded"
    message: str = "Start a new login with email and password."


class InvalidCurrentPasswordResponse(BaseModel):
    code: str = "invalid_current_password"
    message: str = "Current password is invalid."


class TwoFactorNotEnabledResponse(BaseModel):
    code: str = "two_factor_not_enabled"
    message: str = "Two-factor authentication is not enabled."


class TwoFactorUnavailableResponse(BaseModel):
    code: str = "two_factor_unavailable"
    message: str = "Two-factor authentication is temporarily unavailable."
