from collections.abc import Callable
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest

from app.modules.identity.authentication import (
    AuthenticationCandidate,
    InvalidCredentialsError,
    LoginCommand,
    LoginService,
    RefreshTokenMaterial,
)


class FakeLoginUnitOfWork:
    def __init__(
        self,
        candidate: AuthenticationCandidate | None,
        locked: AuthenticationCandidate | None = None,
    ) -> None:
        self.candidate = candidate
        self.locked = locked if locked is not None else candidate
        self.emails: list[str] = []
        self.sessions = []
        self.commits = 0
        self.rollbacks = 0
        self.transaction_open = False

    async def find_authentication_candidate(self, email: str):
        self.emails.append(email)
        return self.candidate

    @asynccontextmanager
    async def transaction(self):
        self.transaction_open = True
        try:
            yield self
        except BaseException:
            self.rollbacks += 1
            raise
        else:
            self.commits += 1
        finally:
            self.transaction_open = False

    async def lock_authentication_candidate(self, _user_id: UUID):
        return self.locked

    def add_session(self, new_session) -> None:
        self.sessions.append(new_session)


class RecordingVerifier:
    def __init__(self, result: bool, assertion: Callable[[], None] | None = None) -> None:
        self.result = result
        self.assertion = assertion
        self.hashes: list[str | None] = []

    async def verify(self, _password: str, encoded_hash: str | None) -> bool:
        if self.assertion is not None:
            self.assertion()
        self.hashes.append(encoded_hash)
        return self.result


class FixedRefreshTokens:
    def create(self) -> RefreshTokenMaterial:
        return RefreshTokenMaterial(token="refresh-token", digest=b"h" * 32)


class FixedAccessTokens:
    def __init__(self, expires_at: datetime) -> None:
        self.expires_at = expires_at

    def issue(self, **_identity) -> tuple[str, datetime]:
        return "access-token", self.expires_at


def candidate(**changes) -> AuthenticationCandidate:
    values = {
        "user_id": uuid4(),
        "password_hash": "encoded-password",
        "status": "active",
        "security_version": 1,
        "is_staff": False,
    }
    values.update(changes)
    return AuthenticationCandidate(**values)


def service(unit_of_work, verifier, now: datetime) -> LoginService:
    return LoginService(
        unit_of_work=unit_of_work,
        password_verifier=verifier,
        refresh_tokens=FixedRefreshTokens(),
        access_tokens=FixedAccessTokens(now + timedelta(minutes=15)),
        session_ttl_seconds=604800,
        clock=lambda: now,
        uuid_factory=lambda: UUID("00000000-0000-4000-8000-000000000098"),
    )


async def test_valid_credentials_commit_one_session_from_normalized_email() -> None:
    now = datetime(2026, 9, 10, tzinfo=UTC)
    account = candidate(is_staff=True)
    unit_of_work = FakeLoginUnitOfWork(account)
    verifier = RecordingVerifier(True, lambda: assert_transaction_closed(unit_of_work))

    established = await service(unit_of_work, verifier, now).establish(
        LoginCommand(email="  USER@Example.TEST ", password="correct-password"),
    )

    assert unit_of_work.emails == ["user@example.test"]
    assert verifier.hashes == [account.password_hash]
    assert len(unit_of_work.sessions) == 1
    assert unit_of_work.sessions[0].refresh_token_hash == b"h" * 32
    assert unit_of_work.sessions[0].expires_at == now + timedelta(days=7)
    assert established.user_id == account.user_id
    assert established.is_staff is True
    assert established.refresh_token == "refresh-token"
    assert unit_of_work.commits == 1
    assert unit_of_work.rollbacks == 0


@pytest.mark.parametrize(
    ("account", "password_matches", "expected_hash", "expected_rollbacks"),
    [
        (None, False, None, 0),
        (candidate(), False, "encoded-password", 0),
        (candidate(status="suspended"), True, "encoded-password", 1),
    ],
)
async def test_all_credential_and_account_failures_share_one_exception(
    account: AuthenticationCandidate | None,
    password_matches: bool,
    expected_hash: str | None,
    expected_rollbacks: int,
) -> None:
    now = datetime(2026, 9, 10, tzinfo=UTC)
    unit_of_work = FakeLoginUnitOfWork(account)
    verifier = RecordingVerifier(password_matches)

    with pytest.raises(InvalidCredentialsError):
        await service(unit_of_work, verifier, now).establish(
            LoginCommand(email="user@example.test", password="candidate-password"),
        )

    assert verifier.hashes == [expected_hash]
    assert unit_of_work.sessions == []
    assert unit_of_work.commits == 0
    assert unit_of_work.rollbacks == expected_rollbacks


async def test_changed_security_snapshot_rejects_session_creation() -> None:
    now = datetime(2026, 9, 10, tzinfo=UTC)
    original = candidate()
    changed = candidate(
        user_id=original.user_id,
        password_hash=original.password_hash,
        security_version=2,
    )
    unit_of_work = FakeLoginUnitOfWork(original, locked=changed)

    with pytest.raises(InvalidCredentialsError):
        await service(unit_of_work, RecordingVerifier(True), now).establish(
            LoginCommand(email="user@example.test", password="correct-password"),
        )

    assert unit_of_work.sessions == []
    assert unit_of_work.rollbacks == 1


def assert_transaction_closed(unit_of_work: FakeLoginUnitOfWork) -> None:
    assert unit_of_work.transaction_open is False
