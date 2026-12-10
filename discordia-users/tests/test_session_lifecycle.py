from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest

from app.modules.identity.sessions.lifecycle import (
    CurrentSessionIdentity,
    InvalidSessionError,
    SessionLifecycleService,
    SessionValidationClaims,
)
from app.modules.identity.sessions.login import RefreshCredential

NOW = datetime(2026, 9, 14, 12, 0, tzinfo=UTC)
USER_ID = UUID("00000000-0000-4000-8000-000000000001")
SESSION_ID = UUID("00000000-0000-4000-8000-000000000002")


def current_session_identity(**changes) -> CurrentSessionIdentity:
    values = {
        "user_id": USER_ID,
        "session_id": SESSION_ID,
        "security_version": 3,
        "is_staff": True,
        "expires_at": NOW + timedelta(hours=1),
    }
    values.update(changes)
    return CurrentSessionIdentity(**values)


class FakeSessionLifecycleRepository:
    def __init__(self, current_identity: CurrentSessionIdentity | None) -> None:
        self.current_identity = current_identity
        self.validations = []
        self.rotations = []
        self.revocations = []

    async def find_current_identity(self, claims, checked_at):
        self.validations.append((claims, checked_at))
        return self.current_identity

    async def rotate_refresh_token(
        self,
        presented_lookup_key,
        replacement_lookup_key,
        rotated_at,
    ):
        self.rotations.append((presented_lookup_key, replacement_lookup_key, rotated_at))
        return self.current_identity

    async def revoke_session(self, presented_lookup_key, revoked_at):
        self.revocations.append((presented_lookup_key, revoked_at))
        return self.current_identity is not None


class FixedRefreshTokenLookupKeyDeriver:
    def derive(self, presented_refresh_token: str) -> bytes | None:
        return b"p" * 32 if presented_refresh_token == "presented-token" else None


class FixedRefreshCredentialIssuer:
    def issue(self) -> RefreshCredential:
        return RefreshCredential(client_value="replacement-token", lookup_key=b"r" * 32)


class RecordingAccessTokenIssuer:
    def __init__(self) -> None:
        self.calls = []

    def issue(self, **identity):
        self.calls.append(identity)
        return "access-token", identity["expires_no_later_than"]


def build_session_lifecycle(
    session_repository: FakeSessionLifecycleRepository,
) -> tuple[SessionLifecycleService, RecordingAccessTokenIssuer]:
    access_token_issuer = RecordingAccessTokenIssuer()
    return (
        SessionLifecycleService(
            session_repository=session_repository,
            refresh_token_lookup_key_deriver=FixedRefreshTokenLookupKeyDeriver(),
            refresh_credential_issuer=FixedRefreshCredentialIssuer(),
            access_token_issuer=access_token_issuer,
            clock=lambda: NOW,
        ),
        access_token_issuer,
    )


async def test_validation_returns_only_current_repository_identity() -> None:
    expected = current_session_identity()
    session_repository = FakeSessionLifecycleRepository(expected)
    lifecycle, _ = build_session_lifecycle(session_repository)
    claims = SessionValidationClaims(USER_ID, SESSION_ID, 3)

    assert await lifecycle.validate(claims) == expected
    assert session_repository.validations == [(claims, NOW)]


async def test_validation_collapses_every_missing_current_state() -> None:
    lifecycle, _ = build_session_lifecycle(FakeSessionLifecycleRepository(None))

    with pytest.raises(InvalidSessionError):
        await lifecycle.validate(SessionValidationClaims(USER_ID, SESSION_ID, 3))


async def test_refresh_rotates_then_caps_access_identity_at_absolute_session_expiry() -> None:
    expected = current_session_identity()
    session_repository = FakeSessionLifecycleRepository(expected)
    lifecycle, access_token_issuer = build_session_lifecycle(session_repository)

    refreshed_session = await lifecycle.refresh("presented-token")

    assert session_repository.rotations == [(b"p" * 32, b"r" * 32, NOW)]
    assert access_token_issuer.calls == [
        {
            "user_id": USER_ID,
            "session_id": SESSION_ID,
            "security_version": 3,
            "issued_at": NOW,
            "expires_no_later_than": expected.expires_at,
        }
    ]
    assert refreshed_session.refresh_token == "replacement-token"
    assert refreshed_session.access_token_expires_at == expected.expires_at
    assert refreshed_session.session_expires_at == expected.expires_at


@pytest.mark.parametrize("presented_refresh_token", ["malformed", "presented-token"])
async def test_refresh_rejects_malformed_or_noncurrent_credentials(
    presented_refresh_token: str,
) -> None:
    session_repository = FakeSessionLifecycleRepository(None)
    lifecycle, access_token_issuer = build_session_lifecycle(session_repository)

    with pytest.raises(InvalidSessionError):
        await lifecycle.refresh(presented_refresh_token)

    assert access_token_issuer.calls == []
    assert session_repository.rotations == (
        [] if presented_refresh_token == "malformed" else [(b"p" * 32, b"r" * 32, NOW)]
    )


@pytest.mark.parametrize("presented_refresh_token", [None, "malformed"])
async def test_logout_is_idempotent_for_missing_or_malformed_credentials(
    presented_refresh_token: str | None,
) -> None:
    session_repository = FakeSessionLifecycleRepository(None)
    lifecycle, _ = build_session_lifecycle(session_repository)

    await lifecycle.logout(presented_refresh_token)

    assert session_repository.revocations == []


async def test_logout_delegates_one_atomic_revoke() -> None:
    session_repository = FakeSessionLifecycleRepository(current_session_identity())
    lifecycle, _ = build_session_lifecycle(session_repository)

    await lifecycle.logout("presented-token")

    assert session_repository.revocations == [(b"p" * 32, NOW)]
