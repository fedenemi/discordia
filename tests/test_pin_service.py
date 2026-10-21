from contextlib import asynccontextmanager
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest

from app.modules.identity.pin.service import (
    LOCK_DURATION,
    AuthenticateWithPinCommand,
    DeviceCredential,
    EnrollPinCommand,
    InvalidPinCredentialsError,
    PinAccountState,
    PinAuthenticationService,
    PinCredentialCandidate,
    PinEnrollmentService,
    PinEnrollmentUnavailableError,
    PinTemporarilyLockedError,
)
from app.modules.identity.sessions.login import RefreshCredential

USER_ID = UUID("00000000-0000-4000-8000-000000000001")
CREDENTIAL_ID = UUID("00000000-0000-4000-8000-000000000002")
DEVICE_CREDENTIAL = "d" * 43


class FakePinUnitOfWork:
    def __init__(
        self,
        *,
        account: PinAccountState | None,
        candidate: PinCredentialCandidate | None = None,
    ) -> None:
        self.account = account
        self.candidate = candidate
        self.added_credentials = []
        self.added_sessions = []
        self.lookup_keys = []
        self.commits = 0
        self.rollbacks = 0
        self.transaction_open = False

    async def find_credential(self, lookup_key: bytes):
        assert self.transaction_open is False
        self.lookup_keys.append(lookup_key)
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

    async def lock_active_account(self, _user_id: UUID):
        return (
            self.account if self.account is not None and self.account.status == "active" else None
        )

    async def lock_credential(self, _credential_id: UUID, _user_id: UUID):
        return self.candidate

    def add_credential(self, credential) -> None:
        self.added_credentials.append(credential)

    def record_failed_attempt(
        self,
        _credential_id,
        failed_attempts,
        locked_until,
        _changed_at,
    ) -> None:
        self.candidate = replace(
            self.candidate,
            failed_attempts=failed_attempts,
            locked_until=locked_until,
        )

    def reset_failed_attempts(self, _credential_id, _changed_at) -> None:
        self.candidate = replace(self.candidate, failed_attempts=0, locked_until=None)

    def add_session(self, session) -> None:
        self.added_sessions.append(session)


class RecordingSecretProcessor:
    def __init__(self, *, matches: bool = True) -> None:
        self.matches = matches
        self.hashed = []
        self.verified = []

    async def hash(self, secret: str) -> str:
        self.hashed.append(secret)
        return "argon2-pin-hash"

    async def verify(self, secret: str, encoded_hash: str | None) -> bool:
        self.verified.append((secret, encoded_hash))
        return self.matches if encoded_hash is not None else False


class FixedDeviceCredentialIssuer:
    def issue(self) -> DeviceCredential:
        return DeviceCredential(DEVICE_CREDENTIAL, b"d" * 32)


class FixedLookupDeriver:
    def derive(self, credential: str) -> bytes | None:
        return b"d" * 32 if credential == DEVICE_CREDENTIAL else None


class VisibleBinder:
    def bind(self, credential: str, pin: str) -> str:
        return f"{credential}:{pin}"


class FixedRefreshIssuer:
    def issue(self) -> RefreshCredential:
        return RefreshCredential("refresh-token", b"r" * 32)


class FixedAccessIssuer:
    def __init__(self, now: datetime) -> None:
        self.now = now

    def issue(self, **_claims):
        return "access-token", self.now + timedelta(minutes=15)


def account(**changes) -> PinAccountState:
    return PinAccountState(
        user_id=changes.get("user_id", USER_ID),
        status=changes.get("status", "active"),
        security_version=changes.get("security_version", 3),
        is_staff=changes.get("is_staff", False),
    )


def candidate(**changes) -> PinCredentialCandidate:
    return PinCredentialCandidate(
        credential_id=changes.get("credential_id", CREDENTIAL_ID),
        user_id=changes.get("user_id", USER_ID),
        credential_hash=changes.get("credential_hash", b"d" * 32),
        pin_hash=changes.get("pin_hash", "argon2-pin-hash"),
        enrolled_security_version=changes.get("enrolled_security_version", 3),
        failed_attempts=changes.get("failed_attempts", 0),
        locked_until=changes.get("locked_until"),
    )


def authentication_service(
    unit_of_work: FakePinUnitOfWork,
    processor: RecordingSecretProcessor,
    now: datetime,
) -> PinAuthenticationService:
    return PinAuthenticationService(
        unit_of_work=unit_of_work,
        secret_processor=processor,
        lookup_key_deriver=FixedLookupDeriver(),
        secret_binder=VisibleBinder(),
        refresh_credential_issuer=FixedRefreshIssuer(),
        access_token_issuer=FixedAccessIssuer(now),
        session_ttl_seconds=604800,
        clock=lambda: now,
    )


async def test_enrollment_hashes_both_factors_before_the_account_transaction() -> None:
    now = datetime(2026, 10, 20, tzinfo=UTC)
    unit_of_work = FakePinUnitOfWork(account=account())
    processor = RecordingSecretProcessor()
    service = PinEnrollmentService(
        unit_of_work=unit_of_work,
        secret_processor=processor,
        device_credential_issuer=FixedDeviceCredentialIssuer(),
        secret_binder=VisibleBinder(),
        clock=lambda: now,
    )

    enrolled = await service.enroll(EnrollPinCommand(USER_ID, "123456"))

    assert enrolled.device_credential == DEVICE_CREDENTIAL
    assert processor.hashed == [f"{DEVICE_CREDENTIAL}:123456"]
    assert unit_of_work.commits == 1
    stored = unit_of_work.added_credentials[0]
    assert stored.user_id == USER_ID
    assert stored.credential_hash == b"d" * 32
    assert stored.pin_hash == "argon2-pin-hash"
    assert stored.enrolled_security_version == 3


async def test_enrollment_rechecks_active_account_before_persisting() -> None:
    unit_of_work = FakePinUnitOfWork(account=account(status="suspended"))
    service = PinEnrollmentService(
        unit_of_work=unit_of_work,
        secret_processor=RecordingSecretProcessor(),
        device_credential_issuer=FixedDeviceCredentialIssuer(),
        secret_binder=VisibleBinder(),
    )

    with pytest.raises(PinEnrollmentUnavailableError):
        await service.enroll(EnrollPinCommand(USER_ID, "123456"))

    assert unit_of_work.added_credentials == []
    assert unit_of_work.rollbacks == 1


async def test_valid_pin_creates_the_standard_session_and_resets_failures() -> None:
    now = datetime(2026, 10, 20, tzinfo=UTC)
    unit_of_work = FakePinUnitOfWork(account=account(), candidate=candidate(failed_attempts=2))
    service = authentication_service(unit_of_work, RecordingSecretProcessor(), now)

    established = await service.establish(AuthenticateWithPinCommand(DEVICE_CREDENTIAL, "123456"))

    assert established.access_token == "access-token"
    assert established.refresh_token == "refresh-token"
    assert established.user_id == USER_ID
    assert len(unit_of_work.added_sessions) == 1
    assert unit_of_work.candidate.failed_attempts == 0
    assert unit_of_work.commits == 1


async def test_unknown_device_still_performs_dummy_argon2_verification() -> None:
    processor = RecordingSecretProcessor()
    service = authentication_service(
        FakePinUnitOfWork(account=account(), candidate=None),
        processor,
        datetime(2026, 10, 20, tzinfo=UTC),
    )

    with pytest.raises(InvalidPinCredentialsError):
        await service.establish(AuthenticateWithPinCommand("x" * 43, "123456"))

    assert processor.verified == [("xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx:123456", None)]


async def test_fifth_wrong_pin_commits_a_fifteen_minute_device_lock() -> None:
    now = datetime(2026, 10, 20, tzinfo=UTC)
    unit_of_work = FakePinUnitOfWork(account=account(), candidate=candidate(failed_attempts=4))
    service = authentication_service(
        unit_of_work,
        RecordingSecretProcessor(matches=False),
        now,
    )

    with pytest.raises(PinTemporarilyLockedError) as caught:
        await service.establish(AuthenticateWithPinCommand(DEVICE_CREDENTIAL, "000000"))

    assert caught.value.retry_at == now + LOCK_DURATION
    assert unit_of_work.candidate.failed_attempts == 5
    assert unit_of_work.candidate.locked_until == now + LOCK_DURATION
    assert unit_of_work.commits == 1
    assert unit_of_work.added_sessions == []


async def test_active_lock_rejects_even_the_correct_pin_without_creating_a_session() -> None:
    now = datetime(2026, 10, 20, tzinfo=UTC)
    retry_at = now + timedelta(minutes=4)
    unit_of_work = FakePinUnitOfWork(
        account=account(),
        candidate=candidate(failed_attempts=5, locked_until=retry_at),
    )
    service = authentication_service(unit_of_work, RecordingSecretProcessor(), now)

    with pytest.raises(PinTemporarilyLockedError) as caught:
        await service.establish(AuthenticateWithPinCommand(DEVICE_CREDENTIAL, "123456"))

    assert caught.value.retry_at == retry_at
    assert unit_of_work.added_sessions == []


async def test_expired_lock_starts_a_new_failure_window() -> None:
    now = datetime(2026, 10, 20, tzinfo=UTC)
    unit_of_work = FakePinUnitOfWork(
        account=account(),
        candidate=candidate(failed_attempts=5, locked_until=now - timedelta(seconds=1)),
    )
    service = authentication_service(
        unit_of_work,
        RecordingSecretProcessor(matches=False),
        now,
    )

    with pytest.raises(InvalidPinCredentialsError):
        await service.establish(AuthenticateWithPinCommand(DEVICE_CREDENTIAL, "000000"))

    assert unit_of_work.candidate.failed_attempts == 1
    assert unit_of_work.candidate.locked_until is None


async def test_security_version_change_invalidates_an_enrolled_credential() -> None:
    now = datetime(2026, 10, 20, tzinfo=UTC)
    unit_of_work = FakePinUnitOfWork(
        account=account(security_version=4),
        candidate=candidate(enrolled_security_version=3),
    )
    service = authentication_service(unit_of_work, RecordingSecretProcessor(), now)

    with pytest.raises(InvalidPinCredentialsError):
        await service.establish(AuthenticateWithPinCommand(DEVICE_CREDENTIAL, "123456"))

    assert unit_of_work.added_sessions == []
    assert unit_of_work.rollbacks == 1
