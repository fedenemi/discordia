import asyncio
import base64
import hashlib
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from sqlalchemy import delete, func, insert, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db.session import create_session_factory
from app.modules.identity.models import IdentityOutbox, PasswordResetToken, User
from app.modules.identity.recovery.repository import SqlAlchemyRecoveryUnitOfWork
from app.modules.identity.recovery.security import (
    AesGcmRecoveryEnvelopeSealer,
    RandomRecoveryCredentialIssuer,
)
from app.modules.identity.recovery.service import (
    RECOVERY_EVENT_TYPE,
    RecoveryCredential,
    RecoveryRequestCommand,
    RecoveryRequestService,
)

NOW = datetime(2026, 9, 16, 12, 0, tzinfo=UTC)
KEY = bytes(range(32))
TOKEN_BYTES = bytes([9]) * 32
TOKEN = "CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk"


class FixedCredentialIssuer:
    def __init__(self, lookup_key: bytes | None = None) -> None:
        self.lookup_key = lookup_key or hashlib.sha256(TOKEN_BYTES).digest()

    def issue(self) -> RecoveryCredential:
        return RecoveryCredential(client_value=TOKEN, lookup_key=self.lookup_key)


class MutableClock:
    def __init__(self, now: datetime) -> None:
        self.now = now

    def __call__(self) -> datetime:
        return self.now


def recovery_service(
    engine: AsyncEngine,
    clock: MutableClock,
    issuer: FixedCredentialIssuer | None = None,
) -> RecoveryRequestService:
    return RecoveryRequestService(
        unit_of_work=SqlAlchemyRecoveryUnitOfWork(create_session_factory(engine)),
        credential_issuer=issuer or RandomRecoveryCredentialIssuer(),
        envelope_sealer=AesGcmRecoveryEnvelopeSealer(
            key_id="recovery-key-v1",
            key=KEY,
        ),
        clock=clock,
    )


async def create_user(engine: AsyncEngine, email: str, status: str = "active") -> UUID:
    user_id = uuid4()
    async with engine.begin() as connection:
        await connection.execute(
            insert(User).values(
                id=user_id,
                email=email,
                password_hash="encoded-password-hash",
                status=status,
            )
        )
    return user_id


async def cleanup_user(engine: AsyncEngine, user_id: UUID) -> None:
    async with engine.begin() as connection:
        await connection.execute(delete(IdentityOutbox).where(IdentityOutbox.user_id == user_id))
        await connection.execute(
            delete(PasswordResetToken).where(PasswordResetToken.user_id == user_id)
        )
        await connection.execute(delete(User).where(User.id == user_id))


@pytest.mark.integration
async def test_recovery_request_persists_hash_and_protected_outbox_atomically(
    runtime_engine: AsyncEngine,
) -> None:
    email = f"{uuid4()}@example.com"
    user_id = await create_user(runtime_engine, email)
    try:
        await recovery_service(
            runtime_engine,
            MutableClock(NOW),
            FixedCredentialIssuer(),
        ).request(RecoveryRequestCommand(email))

        async with create_session_factory(runtime_engine)() as session:
            token = (
                await session.execute(
                    select(PasswordResetToken).where(PasswordResetToken.user_id == user_id)
                )
            ).scalar_one()
            outbox = (
                await session.execute(
                    select(IdentityOutbox).where(IdentityOutbox.user_id == user_id)
                )
            ).scalar_one()

        assert token.id == UUID(outbox.payload["reset_id"])
        assert token.token_hash == hashlib.sha256(TOKEN_BYTES).digest()
        assert token.expires_at == NOW + timedelta(hours=1)
        assert outbox.event_type == RECOVERY_EVENT_TYPE
        assert outbox.expires_at == token.expires_at
        assert outbox.encryption_key_id == "recovery-key-v1"
        assert email not in str(outbox.payload)
        assert TOKEN not in str(outbox.payload)
        assert email.encode() not in outbox.encrypted_payload
        assert TOKEN.encode() not in outbox.encrypted_payload
        nonce = _decode_base64url(outbox.payload["protected_envelope"]["nonce"])
        plaintext = AESGCM(KEY).decrypt(
            nonce,
            outbox.encrypted_payload,
            _associated_data(outbox.id, user_id, token.id, token.expires_at),
        )
        assert email.encode() in plaintext
        assert TOKEN.encode() in plaintext
    finally:
        await cleanup_user(runtime_engine, user_id)


@pytest.mark.integration
async def test_throttle_and_replacement_leave_one_pending_recovery(
    runtime_engine: AsyncEngine,
) -> None:
    email = f"{uuid4()}@example.com"
    user_id = await create_user(runtime_engine, email)
    clock = MutableClock(NOW)
    recovery = recovery_service(runtime_engine, clock)
    try:
        await recovery.request(RecoveryRequestCommand(email))
        clock.now = NOW + timedelta(seconds=59)
        await recovery.request(RecoveryRequestCommand(email))
        clock.now = NOW + timedelta(seconds=60)
        await recovery.request(RecoveryRequestCommand(email))

        async with create_session_factory(runtime_engine)() as session:
            tokens = (
                (
                    await session.execute(
                        select(PasswordResetToken)
                        .where(PasswordResetToken.user_id == user_id)
                        .order_by(PasswordResetToken.created_at)
                    )
                )
                .scalars()
                .all()
            )
            outbox_rows = (
                (
                    await session.execute(
                        select(IdentityOutbox)
                        .where(IdentityOutbox.user_id == user_id)
                        .order_by(IdentityOutbox.created_at)
                    )
                )
                .scalars()
                .all()
            )

        assert len(tokens) == 2
        assert tokens[0].revoked_at == clock.now
        assert tokens[1].revoked_at is None
        assert len(outbox_rows) == 2
        assert outbox_rows[0].failed_at == clock.now
        assert outbox_rows[0].last_error_code == "recovery_superseded"
        assert outbox_rows[0].encrypted_payload is None
        assert outbox_rows[1].failed_at is None
        assert outbox_rows[1].encrypted_payload is not None
    finally:
        await cleanup_user(runtime_engine, user_id)


@pytest.mark.integration
async def test_concurrent_recovery_requests_accept_only_one_in_throttle_window(
    runtime_engine: AsyncEngine,
) -> None:
    email = f"{uuid4()}@example.com"
    user_id = await create_user(runtime_engine, email)
    try:
        await asyncio.gather(
            recovery_service(runtime_engine, MutableClock(NOW)).request(
                RecoveryRequestCommand(email)
            ),
            recovery_service(runtime_engine, MutableClock(NOW)).request(
                RecoveryRequestCommand(email)
            ),
        )

        async with create_session_factory(runtime_engine)() as session:
            token_count = await session.scalar(
                select(func.count())
                .select_from(PasswordResetToken)
                .where(PasswordResetToken.user_id == user_id)
            )
            outbox_count = await session.scalar(
                select(func.count())
                .select_from(IdentityOutbox)
                .where(IdentityOutbox.user_id == user_id)
            )
        assert token_count == 1
        assert outbox_count == 1
    finally:
        await cleanup_user(runtime_engine, user_id)


@pytest.mark.integration
async def test_failed_replacement_rolls_back_predecessor_revocation(
    runtime_engine: AsyncEngine,
) -> None:
    email = f"{uuid4()}@example.com"
    user_id = await create_user(runtime_engine, email)
    clock = MutableClock(NOW)
    try:
        await recovery_service(runtime_engine, clock).request(RecoveryRequestCommand(email))
        clock.now = NOW + timedelta(seconds=60)
        invalid_issuer = FixedCredentialIssuer(lookup_key=b"too-short")
        with pytest.raises(IntegrityError):
            await recovery_service(runtime_engine, clock, invalid_issuer).request(
                RecoveryRequestCommand(email)
            )

        async with create_session_factory(runtime_engine)() as session:
            tokens = (
                (
                    await session.execute(
                        select(PasswordResetToken).where(PasswordResetToken.user_id == user_id)
                    )
                )
                .scalars()
                .all()
            )
            outbox = (
                await session.execute(
                    select(IdentityOutbox).where(IdentityOutbox.user_id == user_id)
                )
            ).scalar_one()
        assert len(tokens) == 1
        assert tokens[0].revoked_at is None
        assert outbox.failed_at is None
        assert outbox.encrypted_payload is not None
    finally:
        await cleanup_user(runtime_engine, user_id)


def _decode_base64url(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=")


def _associated_data(
    event_id: UUID,
    user_id: UUID,
    reset_id: UUID,
    expires_at: datetime,
) -> bytes:
    return "\n".join(
        (
            RECOVERY_EVENT_TYPE,
            str(event_id),
            str(user_id),
            str(reset_id),
            str(int(expires_at.timestamp())),
            str(expires_at.microsecond * 1_000),
        )
    ).encode()
