from collections.abc import Callable
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest

from app.modules.identity.sessions.login import (
    AuthenticationCandidate,
    InvalidCredentialsError,
    LoginCommand,
    LoginService,
    OpaqueCredential,
    PendingTwoFactorChallenge,
    RefreshCredential,
)


class FakeLoginUnitOfWork:
    def __init__(
        self,
        initial_candidate: AuthenticationCandidate | None,
        current_candidate: AuthenticationCandidate | None = None,
    ) -> None:
        self.initial_candidate = initial_candidate
        self.current_candidate = (
            current_candidate if current_candidate is not None else initial_candidate
        )
        self.requested_emails: list[str] = []
        self.pending_sessions = []
        self.pending_challenges = []
        self.recorded_failures: list[tuple[int, datetime | None]] = []
        self.failure_resets = 0
        self.commits = 0
        self.rollbacks = 0
        self.transaction_open = False

    async def find_authentication_candidate(self, email: str):
        self.requested_emails.append(email)
        return self.initial_candidate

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
        return self.current_candidate

    def add_session(self, new_session) -> None:
        self.pending_sessions.append(new_session)

    def add_two_factor_challenge(self, challenge) -> None:
        self.pending_challenges.append(challenge)

    async def record_failed_password_attempt(
        self,
        _user_id: UUID,
        failed_attempts: int,
        locked_until: datetime | None,
    ) -> None:
        self.recorded_failures.append((failed_attempts, locked_until))

    async def reset_failed_password_attempts(self, _user_id: UUID) -> None:
        self.failure_resets += 1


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


class FixedRefreshCredentialIssuer:
    def issue(self) -> RefreshCredential:
        return RefreshCredential(client_value="refresh-token", lookup_key=b"h" * 32)


class FixedChallengeIssuer:
    def issue(self) -> OpaqueCredential:
        return OpaqueCredential(client_value="challenge", lookup_key=b"c" * 32)


class FixedAccessTokenIssuer:
    def __init__(self, expires_at: datetime) -> None:
        self.expires_at = expires_at

    def issue(self, **_identity) -> tuple[str, datetime]:
        return "access-token", self.expires_at


def authentication_candidate(**changes) -> AuthenticationCandidate:
    values = {
        "user_id": uuid4(),
        "password_hash": "encoded-password",
        "status": "active",
        "security_version": 1,
        "is_staff": False,
    }
    values.update(changes)
    return AuthenticationCandidate(**values)


def build_login_service(unit_of_work, verifier, authentication_time: datetime) -> LoginService:
    return LoginService(
        unit_of_work=unit_of_work,
        password_verifier=verifier,
        refresh_credential_issuer=FixedRefreshCredentialIssuer(),
        access_token_issuer=FixedAccessTokenIssuer(authentication_time + timedelta(minutes=15)),
        session_ttl_seconds=604800,
        challenge_issuer=FixedChallengeIssuer(),
        clock=lambda: authentication_time,
    )


async def test_valid_credentials_commit_one_session_from_normalized_email() -> None:
    now = datetime(2026, 9, 10, tzinfo=UTC)
    account = authentication_candidate(is_staff=True)
    unit_of_work = FakeLoginUnitOfWork(account)
    verifier = RecordingVerifier(True, lambda: assert_transaction_closed(unit_of_work))

    established = await build_login_service(unit_of_work, verifier, now).establish(
        LoginCommand(email="  USER@Example.TEST ", password="correct-password"),
    )

    assert unit_of_work.requested_emails == ["user@example.test"]
    assert verifier.hashes == [account.password_hash]
    assert len(unit_of_work.pending_sessions) == 1
    assert unit_of_work.pending_sessions[0].refresh_token_hash == b"h" * 32
    assert unit_of_work.pending_sessions[0].expires_at == now + timedelta(days=7)
    assert established.user_id == account.user_id
    assert established.is_staff is True
    assert established.refresh_token == "refresh-token"
    assert unit_of_work.commits == 1
    assert unit_of_work.rollbacks == 0


async def test_active_two_factor_commits_challenge_without_creating_session() -> None:
    now = datetime(2026, 9, 10, tzinfo=UTC)
    account = authentication_candidate(two_factor_enabled=True)
    unit_of_work = FakeLoginUnitOfWork(account)

    result = await build_login_service(unit_of_work, RecordingVerifier(True), now).establish(
        LoginCommand(
            email="user@example.test",
            password="correct-password",
            refresh_token_delivery="cookie",
        )
    )

    assert isinstance(result, PendingTwoFactorChallenge)
    assert result.challenge == "challenge"
    assert result.expires_at == now + timedelta(minutes=5)
    assert unit_of_work.pending_sessions == []
    assert len(unit_of_work.pending_challenges) == 1
    assert unit_of_work.pending_challenges[0].authenticated_security_version == 1
    assert unit_of_work.pending_challenges[0].refresh_token_delivery == "cookie"


@pytest.mark.parametrize(
    ("account", "password_matches", "expected_hash", "expected_commits", "expected_rollbacks"),
    [
        (None, False, None, 0, 0),
        (authentication_candidate(), False, "encoded-password", 1, 0),
        (authentication_candidate(status="suspended"), True, "encoded-password", 0, 1),
        (
            authentication_candidate(
                password_failed_attempts=5,
                password_locked_until=datetime(2026, 9, 10, 0, 1, tzinfo=UTC),
            ),
            True,
            "encoded-password",
            1,
            0,
        ),
    ],
)
async def test_all_credential_and_account_failures_share_one_exception(
    account: AuthenticationCandidate | None,
    password_matches: bool,
    expected_hash: str | None,
    expected_commits: int,
    expected_rollbacks: int,
) -> None:
    now = datetime(2026, 9, 10, tzinfo=UTC)
    unit_of_work = FakeLoginUnitOfWork(account)
    verifier = RecordingVerifier(password_matches)

    with pytest.raises(InvalidCredentialsError):
        await build_login_service(unit_of_work, verifier, now).establish(
            LoginCommand(email="user@example.test", password="candidate-password"),
        )

    assert verifier.hashes == [expected_hash]
    assert unit_of_work.pending_sessions == []
    assert unit_of_work.commits == expected_commits
    assert unit_of_work.rollbacks == expected_rollbacks


@pytest.mark.parametrize(
    ("previous_failures", "expected_failures", "locks"),
    [(0, 1, False), (3, 4, False), (4, 5, True)],
)
async def test_wrong_password_commits_one_more_failure_and_locks_at_the_limit(
    previous_failures: int,
    expected_failures: int,
    locks: bool,
) -> None:
    now = datetime(2026, 9, 10, tzinfo=UTC)
    account = authentication_candidate(password_failed_attempts=previous_failures)
    unit_of_work = FakeLoginUnitOfWork(account)

    with pytest.raises(InvalidCredentialsError):
        await build_login_service(unit_of_work, RecordingVerifier(False), now).establish(
            LoginCommand(email="user@example.test", password="wrong-password"),
        )

    expected_lock = now + timedelta(minutes=15) if locks else None
    assert unit_of_work.recorded_failures == [(expected_failures, expected_lock)]
    assert unit_of_work.commits == 1
    assert unit_of_work.rollbacks == 0


@pytest.mark.parametrize("password_matches", [True, False])
async def test_active_lock_rejects_even_the_correct_password_without_extending(
    password_matches: bool,
) -> None:
    now = datetime(2026, 9, 10, tzinfo=UTC)
    account = authentication_candidate(
        password_failed_attempts=5,
        password_locked_until=now + timedelta(seconds=1),
    )
    unit_of_work = FakeLoginUnitOfWork(account)
    verifier = RecordingVerifier(password_matches)

    with pytest.raises(InvalidCredentialsError):
        await build_login_service(unit_of_work, verifier, now).establish(
            LoginCommand(email="user@example.test", password="candidate-password"),
        )

    assert verifier.hashes == [account.password_hash]
    assert unit_of_work.pending_sessions == []
    assert unit_of_work.recorded_failures == []
    assert unit_of_work.failure_resets == 0


async def test_expired_lock_restarts_counting_after_a_wrong_password() -> None:
    now = datetime(2026, 9, 10, tzinfo=UTC)
    account = authentication_candidate(password_failed_attempts=5, password_locked_until=now)
    unit_of_work = FakeLoginUnitOfWork(account)

    with pytest.raises(InvalidCredentialsError):
        await build_login_service(unit_of_work, RecordingVerifier(False), now).establish(
            LoginCommand(email="user@example.test", password="wrong-password"),
        )

    assert unit_of_work.recorded_failures == [(1, None)]


@pytest.mark.parametrize(
    ("account", "expected_resets"),
    [
        (authentication_candidate(), 0),
        (authentication_candidate(password_failed_attempts=4), 1),
        (
            authentication_candidate(
                password_failed_attempts=5,
                password_locked_until=datetime(2026, 9, 9, tzinfo=UTC),
            ),
            1,
        ),
    ],
)
async def test_correct_password_outside_a_lock_clears_earlier_failures(
    account: AuthenticationCandidate,
    expected_resets: int,
) -> None:
    now = datetime(2026, 9, 10, tzinfo=UTC)
    unit_of_work = FakeLoginUnitOfWork(account)

    await build_login_service(unit_of_work, RecordingVerifier(True), now).establish(
        LoginCommand(email="user@example.test", password="correct-password"),
    )

    assert unit_of_work.failure_resets == expected_resets
    assert len(unit_of_work.pending_sessions) == 1
    assert unit_of_work.recorded_failures == []


async def test_correct_password_with_two_factor_clears_failures_with_the_challenge() -> None:
    now = datetime(2026, 9, 10, tzinfo=UTC)
    account = authentication_candidate(two_factor_enabled=True, password_failed_attempts=2)
    unit_of_work = FakeLoginUnitOfWork(account)

    result = await build_login_service(unit_of_work, RecordingVerifier(True), now).establish(
        LoginCommand(email="user@example.test", password="correct-password"),
    )

    assert isinstance(result, PendingTwoFactorChallenge)
    assert unit_of_work.failure_resets == 1
    assert unit_of_work.pending_sessions == []


async def test_changed_security_snapshot_rejects_session_creation() -> None:
    now = datetime(2026, 9, 10, tzinfo=UTC)
    original = authentication_candidate()
    changed = authentication_candidate(
        user_id=original.user_id,
        password_hash=original.password_hash,
        security_version=2,
    )
    unit_of_work = FakeLoginUnitOfWork(original, current_candidate=changed)

    with pytest.raises(InvalidCredentialsError):
        await build_login_service(unit_of_work, RecordingVerifier(True), now).establish(
            LoginCommand(email="user@example.test", password="correct-password"),
        )

    assert unit_of_work.pending_sessions == []
    assert unit_of_work.rollbacks == 1


def assert_transaction_closed(unit_of_work: FakeLoginUnitOfWork) -> None:
    assert unit_of_work.transaction_open is False
