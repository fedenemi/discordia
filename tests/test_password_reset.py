from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest

from app.modules.identity.passwords import WeakPasswordError
from app.modules.identity.recovery.reset import (
    InvalidRecoveryLinkError,
    LockedResetToken,
    PasswordConfirmationMismatchError,
    PasswordResetCommand,
    PasswordResetService,
)

NOW = datetime(2026, 9, 17, 12, 0, tzinfo=UTC)
RESET_ID = UUID("00000000-0000-4000-8000-000000000301")


class FixedLookupKeyDeriver:
    def __init__(self, lookup_key: bytes | None = b"t" * 32) -> None:
        self.lookup_key = lookup_key
        self.tokens = []

    def derive(self, token):
        self.tokens.append(token)
        return self.lookup_key


class RecordingPasswordHasher:
    def __init__(self) -> None:
        self.passwords = []

    async def hash(self, password):
        self.passwords.append(password)
        return "encoded-new-password"


USER_ID = UUID("00000000-0000-4000-8000-000000000302")
SESSION_IDS = [
    UUID("00000000-0000-4000-8000-000000000303"),
    UUID("00000000-0000-4000-8000-000000000304"),
]


class RecordingResetTransaction:
    def __init__(self, token=None) -> None:
        self.token = token or LockedResetToken(
            lookup_key=b"t" * 32,
            expires_at=NOW + timedelta(minutes=1),
            consumed_at=None,
            revoked_at=None,
        )
        self.calls = []

    async def find_account_id(self, **query):
        self.calls.append(("find_account_id", query))
        return USER_ID

    async def lock_account(self, user_id):
        self.calls.append(("lock_account", user_id))
        return True

    async def lock_token(self, **query):
        self.calls.append(("lock_token", query))
        return self.token

    async def mark_token_consumed(self, reset_id, consumed_at):
        self.calls.append(("mark_token_consumed", reset_id, consumed_at))

    async def update_password(self, user_id, password_hash, updated_at):
        self.calls.append(("update_password", user_id, password_hash, updated_at))

    async def increment_security_version(self, user_id):
        self.calls.append(("increment_security_version", user_id))

    async def revoke_unrevoked_sessions(self, **command):
        self.calls.append(("revoke_unrevoked_sessions", command))
        return SESSION_IDS

    def add_session_revocation_event(self, **command):
        self.calls.append(("add_session_revocation_event", command))


class RecordingResetUnitOfWork:
    def __init__(self, token=None) -> None:
        self.transactions = []
        self.token = token

    @asynccontextmanager
    async def transaction(self):
        transaction = RecordingResetTransaction(self.token)
        self.transactions.append(transaction)
        yield transaction


def build_service(*, lookup_key=b"t" * 32, token=None):
    deriver = FixedLookupKeyDeriver(lookup_key)
    hasher = RecordingPasswordHasher()
    unit_of_work = RecordingResetUnitOfWork(token)
    service = PasswordResetService(
        unit_of_work=unit_of_work,
        token_lookup_key_deriver=deriver,
        password_hasher=hasher,
        clock=lambda: NOW,
    )
    return service, deriver, hasher, unit_of_work


def command(**changes):
    values = {
        "reset_id": str(RESET_ID),
        "token": "r" * 43,
        "new_password": "CorrectPassword1",
        "new_password_confirmation": "CorrectPassword1",
    }
    values.update(changes)
    return PasswordResetCommand(**values)


@pytest.mark.asyncio
async def test_valid_reset_makes_every_security_decision_in_the_service() -> None:
    service, deriver, hasher, unit_of_work = build_service()

    assert await service.reset(command()) is None

    assert deriver.tokens == ["r" * 43]
    assert hasher.passwords == ["CorrectPassword1"]
    assert unit_of_work.transactions[0].calls == [
        (
            "find_account_id",
            {"reset_id": RESET_ID, "token_lookup_key": b"t" * 32},
        ),
        ("lock_account", USER_ID),
        ("lock_token", {"reset_id": RESET_ID, "user_id": USER_ID}),
        ("mark_token_consumed", RESET_ID, NOW),
        ("update_password", USER_ID, "encoded-new-password", NOW),
        ("increment_security_version", USER_ID),
        (
            "revoke_unrevoked_sessions",
            {"user_id": USER_ID, "revoked_at": NOW, "reason": "password_reset"},
        ),
        (
            "add_session_revocation_event",
            {"user_id": USER_ID, "session_id": SESSION_IDS[0], "revoked_at": NOW},
        ),
        (
            "add_session_revocation_event",
            {"user_id": USER_ID, "session_id": SESSION_IDS[1], "revoked_at": NOW},
        ),
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("changes", "lookup_key"),
    [
        ({"reset_id": "not-a-uuid"}, b"t" * 32),
        ({}, None),
    ],
)
async def test_malformed_link_stops_before_password_hashing(changes, lookup_key) -> None:
    service, _, hasher, unit_of_work = build_service(lookup_key=lookup_key)

    with pytest.raises(InvalidRecoveryLinkError):
        await service.reset(command(**changes))

    assert hasher.passwords == []
    assert unit_of_work.transactions == []


@pytest.mark.asyncio
async def test_password_confirmation_mismatch_stops_before_hashing() -> None:
    service, _, hasher, unit_of_work = build_service()

    with pytest.raises(PasswordConfirmationMismatchError):
        await service.reset(command(new_password_confirmation="DifferentPassword1"))

    assert hasher.passwords == []
    assert unit_of_work.transactions == []


@pytest.mark.asyncio
async def test_shared_weak_password_policy_stops_before_hashing() -> None:
    service, _, hasher, unit_of_work = build_service()

    with pytest.raises(WeakPasswordError):
        await service.reset(command(new_password="weak", new_password_confirmation="weak"))

    assert hasher.passwords == []
    assert unit_of_work.transactions == []


@pytest.mark.asyncio
async def test_unusable_persisted_token_returns_generic_link_failure() -> None:
    token = LockedResetToken(
        lookup_key=b"t" * 32,
        expires_at=NOW + timedelta(minutes=1),
        consumed_at=NOW - timedelta(minutes=1),
        revoked_at=None,
    )
    service, _, hasher, unit_of_work = build_service(token=token)

    with pytest.raises(InvalidRecoveryLinkError):
        await service.reset(command())

    assert hasher.passwords == ["CorrectPassword1"]
    assert unit_of_work.transactions[0].calls == [
        (
            "find_account_id",
            {"reset_id": RESET_ID, "token_lookup_key": b"t" * 32},
        ),
        ("lock_account", USER_ID),
        ("lock_token", {"reset_id": RESET_ID, "user_id": USER_ID}),
    ]
