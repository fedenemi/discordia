from datetime import UTC, datetime, timedelta

import pytest

from app.modules.identity.accounts.registration import (
    EmailAlreadyRegisteredError,
    InvalidDisplayNameError,
    InvalidRegistrationEmailError,
    RegistrationCommand,
    RegistrationService,
)
from app.modules.identity.passwords import WeakPasswordError
from app.modules.identity.sessions.login import RefreshCredential


class RecordingRepository:
    def __init__(self, error: Exception | None = None) -> None:
        self.error = error
        self.registrations = []

    async def add(self, registration) -> None:
        if self.error is not None:
            raise self.error
        self.registrations.append(registration)


class RecordingPasswordHasher:
    def __init__(self) -> None:
        self.passwords: list[str] = []

    async def hash(self, password: str) -> str:
        self.passwords.append(password)
        return "argon2id-password-hash"


class FixedRefreshCredentialIssuer:
    def issue(self) -> RefreshCredential:
        return RefreshCredential(client_value="refresh-token", lookup_key=b"r" * 32)


class FixedAccessTokenIssuer:
    def __init__(self, expires_at: datetime) -> None:
        self.expires_at = expires_at
        self.identities = []

    def issue(self, **identity) -> tuple[str, datetime]:
        self.identities.append(identity)
        return "access-token", self.expires_at


def build_service(repository=None, password_hasher=None):
    now = datetime(2026, 9, 15, 12, 0, tzinfo=UTC)
    repository = repository or RecordingRepository()
    password_hasher = password_hasher or RecordingPasswordHasher()
    token_issuer = FixedAccessTokenIssuer(now + timedelta(minutes=15))
    service = RegistrationService(
        repository=repository,
        password_hasher=password_hasher,
        refresh_credential_issuer=FixedRefreshCredentialIssuer(),
        access_token_issuer=token_issuer,
        session_ttl_seconds=604800,
        clock=lambda: now,
    )
    return service, repository, password_hasher, token_issuer, now


async def test_valid_registration_normalizes_and_establishes_one_session() -> None:
    service, repository, password_hasher, token_issuer, now = build_service()

    established = await service.register(
        RegistrationCommand(
            display_name="  Learning User  ",
            email="  USER@Example.COM ",
            password="CorrectPassword1",
        )
    )

    [registration] = repository.registrations
    assert registration.display_name == "Learning User"
    assert registration.email == "user@example.com"
    assert registration.password_hash == "argon2id-password-hash"
    assert registration.status == "active"
    assert registration.security_version == 1
    assert registration.is_staff is False
    assert password_hasher.passwords == ["CorrectPassword1"]
    assert registration.session.user_id == registration.user_id == established.user_id
    assert registration.session.session_id == established.session_id
    assert registration.session.refresh_token_hash == b"r" * 32
    assert registration.session.expires_at == now + timedelta(days=7)
    assert token_issuer.identities[0]["security_version"] == 1
    assert established.refresh_token == "refresh-token"
    assert established.is_staff is False


@pytest.mark.parametrize(
    "email",
    ["missing-at.example.com", "user@", "@example.com", "user@example"],
)
async def test_malformed_email_stops_before_hashing_or_persistence(email: str) -> None:
    service, repository, password_hasher, _, _ = build_service()

    with pytest.raises(InvalidRegistrationEmailError):
        await service.register(RegistrationCommand("User", email, "CorrectPassword1"))

    assert password_hasher.passwords == []
    assert repository.registrations == []


@pytest.mark.parametrize(
    "password",
    [
        "Short1A",
        "lowercase1",
        "UPPERCASE1",
        "NoNumberHere",
    ],
)
async def test_weak_password_stops_before_hashing_or_persistence(password: str) -> None:
    service, repository, password_hasher, _, _ = build_service()

    with pytest.raises(WeakPasswordError):
        await service.register(RegistrationCommand("User", "user@example.com", password))

    assert password_hasher.passwords == []
    assert repository.registrations == []


async def test_blank_display_name_stops_before_other_registration_work() -> None:
    service, repository, password_hasher, _, _ = build_service()

    with pytest.raises(InvalidDisplayNameError):
        await service.register(RegistrationCommand("   ", "user@example.com", "CorrectPassword1"))

    assert password_hasher.passwords == []
    assert repository.registrations == []


async def test_duplicate_email_failure_returns_no_session() -> None:
    repository = RecordingRepository(EmailAlreadyRegisteredError())
    service, _, _, _, _ = build_service(repository=repository)

    with pytest.raises(EmailAlreadyRegisteredError):
        await service.register(RegistrationCommand("User", "user@example.com", "CorrectPassword1"))
