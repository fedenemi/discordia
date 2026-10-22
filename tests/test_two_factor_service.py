from contextlib import asynccontextmanager
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest

from app.modules.identity.sessions.login import RefreshCredential
from app.modules.identity.two_factor.security import ProtectedTotpSecret, RecoveryCode
from app.modules.identity.two_factor.service import (
    ChallengeState,
    InvalidCurrentPasswordError,
    InvalidTwoFactorChallengeError,
    InvalidTwoFactorCodeError,
    ManagementAccount,
    NewPendingConfiguration,
    NewRecoveryCode,
    TwoFactorAlreadyEnabledError,
    TwoFactorAttemptsExceededError,
    TwoFactorConfigurationState,
    TwoFactorManagementService,
    TwoFactorSetupUnavailableError,
    TwoFactorState,
    TwoFactorVerificationService,
    VerifyTwoFactorCommand,
)

NOW = datetime(2026, 10, 22, 12, 0, tzinfo=UTC)


class FakeTwoFactorUnitOfWork:
    def __init__(self) -> None:
        self.account = ManagementAccount(
            user_id=uuid4(),
            email="user@example.test",
            password_hash="encoded-password",
            status="active",
            security_version=3,
            is_staff=False,
        )
        self.configuration: TwoFactorConfigurationState | None = None
        self.challenge: ChallengeState | None = None
        self.challenge_hash = b"c" * 32
        self.recovery_codes: dict[bytes, tuple[UUID, datetime | None]] = {}
        self.sessions = []
        self.commits = 0

    async def get_state(self, _user_id: UUID) -> TwoFactorState:
        active = self.configuration is not None and self.configuration.status == "active"
        return TwoFactorState(
            enabled=active,
            confirmed_at=self.configuration.confirmed_at if active else None,
        )

    async def get_management_account(self, _user_id: UUID):
        return self.account

    @asynccontextmanager
    async def transaction(self):
        yield self
        self.commits += 1

    async def find_challenge_owner(self, challenge_hash: bytes):
        if challenge_hash == self.challenge_hash and self.challenge is not None:
            return self.challenge.user_id
        return None

    async def lock_account(self, user_id: UUID):
        return self.account if user_id == self.account.user_id else None

    async def lock_configuration(self, user_id: UUID):
        if self.configuration is not None and self.configuration.user_id == user_id:
            return self.configuration
        return None

    async def lock_challenge(self, challenge_hash: bytes, user_id: UUID):
        if (
            challenge_hash == self.challenge_hash
            and self.challenge is not None
            and self.challenge.user_id == user_id
        ):
            return self.challenge
        return None

    async def lock_recovery_code(self, _user_id: UUID, code_hash: bytes):
        stored = self.recovery_codes.get(code_hash)
        return stored[0] if stored is not None and stored[1] is None else None

    async def upsert_pending_configuration(self, pending: NewPendingConfiguration) -> None:
        self.configuration = TwoFactorConfigurationState(
            user_id=pending.user_id,
            protected_secret=pending.protected_secret,
            status="pending",
            pending_expires_at=pending.expires_at,
            confirmed_at=None,
            last_totp_counter=None,
        )

    async def activate_configuration(
        self, user_id: UUID, *, counter: int, confirmed_at: datetime
    ) -> None:
        self.configuration = replace(
            self.configuration,
            status="active",
            pending_expires_at=None,
            confirmed_at=confirmed_at,
            last_totp_counter=counter,
        )

    async def replace_recovery_codes(
        self, _user_id: UUID, codes: tuple[NewRecoveryCode, ...]
    ) -> None:
        self.recovery_codes = {code.lookup_key: (code.code_id, None) for code in codes}

    async def delete_two_factor(self, _user_id: UUID) -> None:
        self.configuration = None
        self.challenge = None
        self.recovery_codes = {}

    async def record_challenge_failure(
        self,
        _challenge_id: UUID,
        *,
        failed_attempts: int,
        consumed_at: datetime | None,
    ) -> None:
        self.challenge = replace(
            self.challenge,
            failed_attempts=failed_attempts,
            consumed_at=consumed_at,
        )

    async def consume_challenge(self, _challenge_id: UUID, consumed_at: datetime) -> None:
        self.challenge = replace(self.challenge, consumed_at=consumed_at)

    async def accept_totp_counter(
        self, _user_id: UUID, counter: int, _accepted_at: datetime
    ) -> None:
        self.configuration = replace(self.configuration, last_totp_counter=counter)

    async def consume_recovery_code(self, code_id: UUID, consumed_at: datetime) -> None:
        for lookup_key, stored in self.recovery_codes.items():
            if stored[0] == code_id:
                self.recovery_codes[lookup_key] = (code_id, consumed_at)

    def add_session(self, session) -> None:
        self.sessions.append(session)


class SecretIssuer:
    def issue(self) -> str:
        return "TOTPSECRET"


class Protector:
    def seal(self, _user_id: UUID, secret: str) -> ProtectedTotpSecret:
        return ProtectedTotpSecret(ciphertext=secret.encode(), key_id="key-v1")

    def open(self, _user_id: UUID, protected: ProtectedTotpSecret) -> str:
        return protected.ciphertext.decode()


class Verifier:
    def matching_counter(self, *, secret: str, code: str, verified_at: datetime):
        assert secret == "TOTPSECRET"
        assert verified_at == NOW
        return 100 if code == "123456" else None


class RecoveryIssuer:
    def __init__(self) -> None:
        self.count = 0

    def issue(self) -> RecoveryCode:
        self.count += 1
        return RecoveryCode(
            client_value=f"RECOVERY-{self.count:02d}",
            lookup_key=self.count.to_bytes(32),
        )


class PasswordVerifier:
    async def verify(self, password: str, encoded_hash: str | None) -> bool:
        return password == "correct-password" and encoded_hash == "encoded-password"


class ChallengeDeriver:
    def derive(self, presented: str):
        return b"c" * 32 if presented == "challenge" else None


class RecoveryDeriver:
    def derive(self, presented: str):
        return b"r" * 32 if presented == "recovery" else None


class RefreshIssuer:
    def issue(self) -> RefreshCredential:
        return RefreshCredential(client_value="refresh", lookup_key=b"s" * 32)


class AccessIssuer:
    def issue(self, **_kwargs):
        return "access", NOW + timedelta(minutes=15)


def management_service(unit_of_work: FakeTwoFactorUnitOfWork) -> TwoFactorManagementService:
    return TwoFactorManagementService(
        unit_of_work=unit_of_work,
        secret_issuer=SecretIssuer(),
        secret_protector=Protector(),
        totp_verifier=Verifier(),
        recovery_code_issuer=RecoveryIssuer(),
        password_verifier=PasswordVerifier(),
        clock=lambda: NOW,
    )


def verification_service(unit_of_work: FakeTwoFactorUnitOfWork) -> TwoFactorVerificationService:
    return TwoFactorVerificationService(
        unit_of_work=unit_of_work,
        challenge_deriver=ChallengeDeriver(),
        recovery_code_deriver=RecoveryDeriver(),
        secret_protector=Protector(),
        totp_verifier=Verifier(),
        refresh_credential_issuer=RefreshIssuer(),
        access_token_issuer=AccessIssuer(),
        session_ttl_seconds=604800,
        clock=lambda: NOW,
    )


def active_configuration(user_id: UUID, *, counter: int = 99) -> TwoFactorConfigurationState:
    return TwoFactorConfigurationState(
        user_id=user_id,
        protected_secret=ProtectedTotpSecret(ciphertext=b"TOTPSECRET", key_id="key-v1"),
        status="active",
        pending_expires_at=None,
        confirmed_at=NOW - timedelta(days=1),
        last_totp_counter=counter,
    )


def usable_challenge(user_id: UUID, *, failed_attempts: int = 0) -> ChallengeState:
    return ChallengeState(
        challenge_id=uuid4(),
        user_id=user_id,
        authenticated_security_version=3,
        refresh_token_delivery="body",
        failed_attempts=failed_attempts,
        expires_at=NOW + timedelta(minutes=5),
        consumed_at=None,
    )


async def test_pending_setup_does_not_enable_login_until_confirmation() -> None:
    unit_of_work = FakeTwoFactorUnitOfWork()
    service = management_service(unit_of_work)

    started = await service.start(unit_of_work.account.user_id)

    assert started.provisioning_uri.startswith("otpauth://totp/")
    assert unit_of_work.configuration.status == "pending"
    assert (await service.state(unit_of_work.account.user_id)).enabled is False

    confirmed = await service.confirm(unit_of_work.account.user_id, "123456")

    assert unit_of_work.configuration.status == "active"
    assert unit_of_work.configuration.last_totp_counter == 100
    assert len(confirmed.recovery_codes) == 10
    assert len(unit_of_work.recovery_codes) == 10


async def test_active_configuration_cannot_be_silently_replaced() -> None:
    unit_of_work = FakeTwoFactorUnitOfWork()
    unit_of_work.configuration = active_configuration(unit_of_work.account.user_id)

    with pytest.raises(TwoFactorAlreadyEnabledError):
        await management_service(unit_of_work).start(unit_of_work.account.user_id)


async def test_confirmation_rejects_wrong_code_and_expired_pending_setup() -> None:
    unit_of_work = FakeTwoFactorUnitOfWork()
    service = management_service(unit_of_work)
    await service.start(unit_of_work.account.user_id)

    with pytest.raises(InvalidTwoFactorCodeError):
        await service.confirm(unit_of_work.account.user_id, "000000")

    unit_of_work.configuration = replace(
        unit_of_work.configuration,
        pending_expires_at=NOW - timedelta(seconds=1),
    )
    with pytest.raises(TwoFactorSetupUnavailableError):
        await service.confirm(unit_of_work.account.user_id, "123456")


async def test_disable_requires_current_password_and_preserves_existing_sessions() -> None:
    unit_of_work = FakeTwoFactorUnitOfWork()
    unit_of_work.configuration = active_configuration(unit_of_work.account.user_id)
    unit_of_work.sessions.append("existing-session")

    with pytest.raises(InvalidCurrentPasswordError):
        await management_service(unit_of_work).disable(
            unit_of_work.account.user_id, "wrong-password"
        )

    await management_service(unit_of_work).disable(unit_of_work.account.user_id, "correct-password")

    assert unit_of_work.configuration is None
    assert unit_of_work.sessions == ["existing-session"]


async def test_valid_totp_consumes_challenge_and_creates_one_session() -> None:
    unit_of_work = FakeTwoFactorUnitOfWork()
    unit_of_work.configuration = active_configuration(unit_of_work.account.user_id)
    unit_of_work.challenge = usable_challenge(unit_of_work.account.user_id)

    result = await verification_service(unit_of_work).establish(
        VerifyTwoFactorCommand(
            challenge="challenge",
            totp_code="123456",
            recovery_code=None,
        )
    )

    assert result.session.access_token == "access"
    assert result.session.refresh_token == "refresh"
    assert unit_of_work.challenge.consumed_at == NOW
    assert unit_of_work.configuration.last_totp_counter == 100
    assert len(unit_of_work.sessions) == 1

    with pytest.raises(InvalidTwoFactorChallengeError):
        await verification_service(unit_of_work).establish(
            VerifyTwoFactorCommand(
                challenge="challenge",
                totp_code="123456",
                recovery_code=None,
            )
        )


async def test_failed_codes_are_persisted_and_fifth_attempt_consumes_challenge() -> None:
    unit_of_work = FakeTwoFactorUnitOfWork()
    unit_of_work.configuration = active_configuration(unit_of_work.account.user_id)
    unit_of_work.challenge = usable_challenge(unit_of_work.account.user_id, failed_attempts=3)
    service = verification_service(unit_of_work)

    with pytest.raises(InvalidTwoFactorCodeError):
        await service.establish(
            VerifyTwoFactorCommand(
                challenge="challenge",
                totp_code="000000",
                recovery_code=None,
            )
        )
    assert unit_of_work.challenge.failed_attempts == 4
    assert unit_of_work.challenge.consumed_at is None

    with pytest.raises(TwoFactorAttemptsExceededError):
        await service.establish(
            VerifyTwoFactorCommand(
                challenge="challenge",
                totp_code="000000",
                recovery_code=None,
            )
        )
    assert unit_of_work.challenge.failed_attempts == 5
    assert unit_of_work.challenge.consumed_at == NOW
    assert unit_of_work.sessions == []


async def test_expired_challenge_and_replayed_totp_never_create_sessions() -> None:
    unit_of_work = FakeTwoFactorUnitOfWork()
    unit_of_work.configuration = active_configuration(
        unit_of_work.account.user_id,
        counter=100,
    )
    unit_of_work.challenge = replace(
        usable_challenge(unit_of_work.account.user_id),
        expires_at=NOW - timedelta(seconds=1),
    )
    service = verification_service(unit_of_work)

    with pytest.raises(InvalidTwoFactorChallengeError):
        await service.establish(
            VerifyTwoFactorCommand(
                challenge="challenge",
                totp_code="123456",
                recovery_code=None,
            )
        )

    unit_of_work.challenge = usable_challenge(unit_of_work.account.user_id)
    with pytest.raises(InvalidTwoFactorCodeError):
        await service.establish(
            VerifyTwoFactorCommand(
                challenge="challenge",
                totp_code="123456",
                recovery_code=None,
            )
        )
    assert unit_of_work.sessions == []


@pytest.mark.parametrize(
    "changed_account",
    [
        {"security_version": 4},
        {"status": "suspended"},
    ],
)
async def test_account_security_change_invalidates_password_challenge(
    changed_account: dict[str, object],
) -> None:
    unit_of_work = FakeTwoFactorUnitOfWork()
    unit_of_work.configuration = active_configuration(unit_of_work.account.user_id)
    unit_of_work.challenge = usable_challenge(unit_of_work.account.user_id)
    unit_of_work.account = replace(unit_of_work.account, **changed_account)

    with pytest.raises(InvalidTwoFactorChallengeError):
        await verification_service(unit_of_work).establish(
            VerifyTwoFactorCommand(
                challenge="challenge",
                totp_code="123456",
                recovery_code=None,
            )
        )

    assert unit_of_work.sessions == []


async def test_recovery_code_consumption_and_session_are_one_service_transition() -> None:
    unit_of_work = FakeTwoFactorUnitOfWork()
    unit_of_work.configuration = active_configuration(unit_of_work.account.user_id)
    unit_of_work.challenge = usable_challenge(unit_of_work.account.user_id)
    code_id = uuid4()
    unit_of_work.recovery_codes[b"r" * 32] = (code_id, None)

    result = await verification_service(unit_of_work).establish(
        VerifyTwoFactorCommand(
            challenge="challenge",
            totp_code=None,
            recovery_code="recovery",
        )
    )

    assert result.session.user_id == unit_of_work.account.user_id
    assert unit_of_work.recovery_codes[b"r" * 32] == (code_id, NOW)
    assert len(unit_of_work.sessions) == 1
