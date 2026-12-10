from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest

from app.modules.identity.recovery.service import (
    InvalidRecoveryEmailError,
    ProtectedRecoveryEnvelope,
    RecoveryAccount,
    RecoveryCredential,
    RecoveryRequestCommand,
    RecoveryRequestService,
)

NOW = datetime(2026, 9, 16, 12, 0, tzinfo=UTC)
USER_ID = UUID("00000000-0000-4000-8000-000000000101")


class RecordingTransaction:
    def __init__(self, account=None, latest_request_at=None) -> None:
        self.account = account
        self.latest = latest_request_at
        self.locked_emails = []
        self.revocations = []
        self.added = []

    async def lock_account(self, email):
        self.locked_emails.append(email)
        return self.account

    async def latest_request_at(self, user_id):
        assert user_id == USER_ID
        return self.latest

    async def revoke_outstanding(self, user_id, revoked_at):
        self.revocations.append((user_id, revoked_at))

    def add(self, recovery_request):
        self.added.append(recovery_request)


class RecordingUnitOfWork:
    def __init__(self, transaction) -> None:
        self.current = transaction

    @asynccontextmanager
    async def transaction(self):
        yield self.current


class FixedCredentialIssuer:
    def __init__(self) -> None:
        self.calls = 0

    def issue(self):
        self.calls += 1
        return RecoveryCredential(client_value="t" * 43, lookup_key=b"h" * 32)


class RecordingSealer:
    def __init__(self) -> None:
        self.commands = []

    def seal(self, command):
        self.commands.append(command)
        return ProtectedRecoveryEnvelope(
            version=1,
            key_id="recovery-key-v1",
            nonce="n" * 16,
            ciphertext=b"protected",
        )


def service(transaction):
    credential_issuer = FixedCredentialIssuer()
    sealer = RecordingSealer()
    return (
        RecoveryRequestService(
            unit_of_work=RecordingUnitOfWork(transaction),
            credential_issuer=credential_issuer,
            envelope_sealer=sealer,
            clock=lambda: NOW,
        ),
        credential_issuer,
        sealer,
    )


@pytest.mark.asyncio
async def test_active_account_creates_one_hour_protected_recovery_work() -> None:
    transaction = RecordingTransaction(RecoveryAccount(USER_ID, "learner@example.com", "active"))
    recovery, issuer, sealer = service(transaction)

    assert await recovery.request(RecoveryRequestCommand(" Learner@Example.com ")) is None

    assert transaction.locked_emails == ["learner@example.com"]
    assert transaction.revocations == [(USER_ID, NOW)]
    assert issuer.calls == 1
    created = transaction.added[0]
    assert created.user_id == USER_ID
    assert created.token_hash == b"h" * 32
    assert created.created_at == NOW
    assert created.expires_at == NOW + timedelta(hours=1)
    assert sealer.commands[0].event_id == created.event_id
    assert sealer.commands[0].reset_id == created.reset_id
    assert sealer.commands[0].recipient_email == "learner@example.com"
    assert sealer.commands[0].reset_token == "t" * 43


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("account", "latest_request_at"),
    [
        (None, None),
        (RecoveryAccount(USER_ID, "learner@example.com", "suspended"), None),
        (
            RecoveryAccount(USER_ID, "learner@example.com", "active"),
            NOW - timedelta(seconds=59),
        ),
    ],
)
async def test_ineligible_valid_requests_create_no_credential_or_work(
    account,
    latest_request_at,
) -> None:
    transaction = RecordingTransaction(account, latest_request_at)
    recovery, issuer, sealer = service(transaction)

    assert await recovery.request(RecoveryRequestCommand("learner@example.com")) is None

    assert transaction.revocations == []
    assert transaction.added == []
    assert issuer.calls == 0
    assert sealer.commands == []


@pytest.mark.asyncio
async def test_request_at_exact_throttle_boundary_replaces_predecessor() -> None:
    transaction = RecordingTransaction(
        RecoveryAccount(USER_ID, "learner@example.com", "active"),
        NOW - timedelta(seconds=60),
    )
    recovery, _, _ = service(transaction)

    await recovery.request(RecoveryRequestCommand("learner@example.com"))

    assert transaction.revocations == [(USER_ID, NOW)]
    assert len(transaction.added) == 1


@pytest.mark.asyncio
async def test_malformed_email_is_rejected_before_database_lookup() -> None:
    transaction = RecordingTransaction(None)
    recovery, _, _ = service(transaction)

    with pytest.raises(InvalidRecoveryEmailError):
        await recovery.request(RecoveryRequestCommand("not-an-email"))

    assert transaction.locked_emails == []
