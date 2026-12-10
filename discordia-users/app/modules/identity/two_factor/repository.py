"""Persist two-factor state through short account-first SQLAlchemy transactions.

Snapshot reads release pooled connections before password hashing. Mutations first
resolve a candidate owner without locking, then lock the account before challenges,
configuration, or recovery codes. This stable order serializes activation, disable,
verification, one-time recovery consumption, and session creation without exposing
SQLAlchemy lifecycle to application services.
"""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import datetime
from uuid import UUID

from sqlalchemy import delete, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import SessionFactory
from app.modules.identity.metrics.repository import record_signin_day
from app.modules.identity.models import Session as LoginSession
from app.modules.identity.models import (
    TwoFactorChallenge,
    TwoFactorConfiguration,
    TwoFactorRecoveryCode,
    User,
)
from app.modules.identity.sessions.login import NewSession
from app.modules.identity.two_factor.security import ProtectedTotpSecret
from app.modules.identity.two_factor.service import (
    ChallengeState,
    ManagementAccount,
    NewPendingConfiguration,
    NewRecoveryCode,
    TwoFactorConfigurationState,
    TwoFactorState,
)


class SqlAlchemyTwoFactorTransaction:
    """Apply one 2FA security transition inside its caller-owned transaction."""

    def __init__(self, session: AsyncSession) -> None:
        self._session = session
        self.new_session: NewSession | None = None

    async def find_challenge_owner(self, challenge_hash: bytes) -> UUID | None:
        """Resolve an owner without locking a challenge before its account."""
        return await self._session.scalar(
            select(TwoFactorChallenge.user_id).where(
                TwoFactorChallenge.challenge_hash == challenge_hash
            )
        )

    async def lock_account(self, user_id: UUID) -> ManagementAccount | None:
        """Take the common account security lock before subordinate 2FA rows."""
        row = (
            await self._session.execute(
                _management_account_query().where(User.id == user_id).with_for_update(of=User)
            )
        ).one_or_none()
        return _to_management_account(row)

    async def lock_configuration(self, user_id: UUID) -> TwoFactorConfigurationState | None:
        """Lock the account's pending or active authenticator configuration."""
        row = (
            await self._session.execute(
                select(TwoFactorConfiguration)
                .where(TwoFactorConfiguration.user_id == user_id)
                .with_for_update()
            )
        ).scalar_one_or_none()
        return _to_configuration(row)

    async def lock_challenge(
        self,
        challenge_hash: bytes,
        user_id: UUID,
    ) -> ChallengeState | None:
        """Lock one digest-matched challenge after its owning account."""
        row = (
            await self._session.execute(
                select(TwoFactorChallenge)
                .where(
                    TwoFactorChallenge.challenge_hash == challenge_hash,
                    TwoFactorChallenge.user_id == user_id,
                )
                .with_for_update()
            )
        ).scalar_one_or_none()
        return _to_challenge(row)

    async def lock_recovery_code(self, user_id: UUID, code_hash: bytes) -> UUID | None:
        """Return only an unconsumed matching code while holding its row lock."""
        return await self._session.scalar(
            select(TwoFactorRecoveryCode.id)
            .where(
                TwoFactorRecoveryCode.user_id == user_id,
                TwoFactorRecoveryCode.code_hash == code_hash,
                TwoFactorRecoveryCode.consumed_at.is_(None),
            )
            .with_for_update()
        )

    async def upsert_pending_configuration(
        self,
        configuration: NewPendingConfiguration,
    ) -> None:
        """Insert or replace only the already-checked pending configuration."""
        await self._session.execute(
            insert(TwoFactorConfiguration)
            .values(
                user_id=configuration.user_id,
                totp_secret_ciphertext=configuration.protected_secret.ciphertext,
                encryption_key_id=configuration.protected_secret.key_id,
                status="pending",
                pending_expires_at=configuration.expires_at,
                confirmed_at=None,
                last_totp_counter=None,
                created_at=configuration.created_at,
                updated_at=configuration.created_at,
            )
            .on_conflict_do_update(
                index_elements=[TwoFactorConfiguration.user_id],
                set_={
                    "totp_secret_ciphertext": configuration.protected_secret.ciphertext,
                    "encryption_key_id": configuration.protected_secret.key_id,
                    "status": "pending",
                    "pending_expires_at": configuration.expires_at,
                    "confirmed_at": None,
                    "last_totp_counter": None,
                    "created_at": configuration.created_at,
                    "updated_at": configuration.created_at,
                },
            )
        )

    async def activate_configuration(
        self,
        user_id: UUID,
        *,
        counter: int,
        confirmed_at: datetime,
    ) -> None:
        """Promote the locked pending seed and initialize its replay boundary."""
        await self._session.execute(
            update(TwoFactorConfiguration)
            .where(TwoFactorConfiguration.user_id == user_id)
            .values(
                status="active",
                pending_expires_at=None,
                confirmed_at=confirmed_at,
                last_totp_counter=counter,
                updated_at=confirmed_at,
            )
        )

    async def replace_recovery_codes(
        self,
        user_id: UUID,
        codes: tuple[NewRecoveryCode, ...],
    ) -> None:
        """Replace previous digests in the same activation transaction."""
        await self._session.execute(
            delete(TwoFactorRecoveryCode).where(TwoFactorRecoveryCode.user_id == user_id)
        )
        self._session.add_all(
            [
                TwoFactorRecoveryCode(
                    id=code.code_id,
                    user_id=code.user_id,
                    code_hash=code.lookup_key,
                    created_at=code.created_at,
                )
                for code in codes
            ]
        )

    async def delete_two_factor(self, user_id: UUID) -> None:
        """Remove configuration, recovery codes, and outstanding login challenges."""
        await self._session.execute(
            delete(TwoFactorChallenge).where(TwoFactorChallenge.user_id == user_id)
        )
        await self._session.execute(
            delete(TwoFactorRecoveryCode).where(TwoFactorRecoveryCode.user_id == user_id)
        )
        await self._session.execute(
            delete(TwoFactorConfiguration).where(TwoFactorConfiguration.user_id == user_id)
        )

    async def record_challenge_failure(
        self,
        challenge_id: UUID,
        *,
        failed_attempts: int,
        consumed_at: datetime | None,
    ) -> None:
        """Persist every failed attempt and terminally consume an exhausted challenge."""
        await self._session.execute(
            update(TwoFactorChallenge)
            .where(TwoFactorChallenge.id == challenge_id)
            .values(failed_attempts=failed_attempts, consumed_at=consumed_at)
        )

    async def consume_challenge(self, challenge_id: UUID, consumed_at: datetime) -> None:
        """Mark the locked first-factor proof as consumed by the winning transaction."""
        await self._session.execute(
            update(TwoFactorChallenge)
            .where(TwoFactorChallenge.id == challenge_id)
            .values(consumed_at=consumed_at)
        )

    async def accept_totp_counter(
        self,
        user_id: UUID,
        counter: int,
        accepted_at: datetime,
    ) -> None:
        """Advance the locked replay boundary for a successful authenticator code."""
        await self._session.execute(
            update(TwoFactorConfiguration)
            .where(TwoFactorConfiguration.user_id == user_id)
            .values(last_totp_counter=counter, updated_at=accepted_at)
        )

    async def consume_recovery_code(self, code_id: UUID, consumed_at: datetime) -> None:
        """Consume the locked recovery code in the session-creation transaction."""
        await self._session.execute(
            update(TwoFactorRecoveryCode)
            .where(TwoFactorRecoveryCode.id == code_id)
            .values(consumed_at=consumed_at)
        )

    def add_session(self, session: NewSession) -> None:
        """Stage the normal login session created only after second-factor success."""
        self.new_session = session
        self._session.add(
            LoginSession(
                id=session.session_id,
                user_id=session.user_id,
                refresh_token_hash=session.refresh_token_hash,
                created_at=session.created_at,
                expires_at=session.expires_at,
            )
        )


class SqlAlchemyTwoFactorUnitOfWork:
    """Separate detached reads from atomic two-factor security transitions."""

    def __init__(self, session_factory: SessionFactory) -> None:
        self._session_factory = session_factory

    async def get_state(self, user_id: UUID) -> TwoFactorState:
        async with self._session_factory() as session:
            row = (
                await session.execute(
                    select(
                        TwoFactorConfiguration.status,
                        TwoFactorConfiguration.confirmed_at,
                    ).where(TwoFactorConfiguration.user_id == user_id)
                )
            ).one_or_none()
        return TwoFactorState(
            enabled=row is not None and row.status == "active",
            confirmed_at=row.confirmed_at if row is not None and row.status == "active" else None,
        )

    async def get_management_account(self, user_id: UUID) -> ManagementAccount | None:
        """Release the snapshot connection before memory-hard password verification."""
        async with self._session_factory() as session:
            row = (
                await session.execute(_management_account_query().where(User.id == user_id))
            ).one_or_none()
        return _to_management_account(row)

    @asynccontextmanager
    async def transaction(self) -> AsyncIterator[SqlAlchemyTwoFactorTransaction]:
        """Commit complete transitions and roll back code consumption on any failure."""
        async with self._session_factory.begin() as session:
            transaction = SqlAlchemyTwoFactorTransaction(session)
            yield transaction
            await record_signin_day(session, transaction.new_session)


def _management_account_query():
    return select(
        User.id,
        User.email,
        User.password_hash,
        User.status,
        User.security_version,
        User.is_staff,
    )


def _to_management_account(row) -> ManagementAccount | None:
    if row is None:
        return None
    return ManagementAccount(
        user_id=row.id,
        email=row.email,
        password_hash=row.password_hash,
        status=row.status,
        security_version=row.security_version,
        is_staff=row.is_staff,
    )


def _to_configuration(
    row: TwoFactorConfiguration | None,
) -> TwoFactorConfigurationState | None:
    if row is None:
        return None
    return TwoFactorConfigurationState(
        user_id=row.user_id,
        protected_secret=ProtectedTotpSecret(
            ciphertext=row.totp_secret_ciphertext,
            key_id=row.encryption_key_id,
        ),
        status=row.status,
        pending_expires_at=row.pending_expires_at,
        confirmed_at=row.confirmed_at,
        last_totp_counter=row.last_totp_counter,
    )


def _to_challenge(row: TwoFactorChallenge | None) -> ChallengeState | None:
    if row is None:
        return None
    return ChallengeState(
        challenge_id=row.id,
        user_id=row.user_id,
        authenticated_security_version=row.authenticated_security_version,
        refresh_token_delivery=row.refresh_token_delivery,
        failed_attempts=row.failed_attempts,
        expires_at=row.expires_at,
        consumed_at=row.consumed_at,
    )
