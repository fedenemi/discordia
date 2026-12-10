"""Persist device-bound PIN state using account-first PostgreSQL transactions."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import datetime
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import SessionFactory
from app.modules.identity.metrics.repository import record_signin_day
from app.modules.identity.models import DevicePinCredential, User
from app.modules.identity.models import Session as LoginSession
from app.modules.identity.pin.service import (
    NewPinCredential,
    PinAccountState,
    PinCredentialCandidate,
)
from app.modules.identity.sessions.login import NewSession


class SqlAlchemyPinTransaction:
    """Expose PIN writes only while the unit of work owns the transaction."""

    def __init__(self, session: AsyncSession) -> None:
        self._session = session
        self.new_session: NewSession | None = None
        self._locked_credentials: dict[UUID, DevicePinCredential] = {}

    async def lock_active_account(self, user_id: UUID) -> PinAccountState | None:
        row = (
            await self._session.execute(
                _account_query().where(User.id == user_id).with_for_update()
            )
        ).one_or_none()
        account = _to_account_state(row)
        if account is None or account.status != "active":
            return None
        return account

    async def lock_credential(
        self,
        credential_id: UUID,
        user_id: UUID,
    ) -> PinCredentialCandidate | None:
        credential = (
            await self._session.execute(
                select(DevicePinCredential)
                .where(
                    DevicePinCredential.id == credential_id,
                    DevicePinCredential.user_id == user_id,
                )
                .with_for_update()
            )
        ).scalar_one_or_none()
        if credential is None:
            return None
        self._locked_credentials[credential.id] = credential
        return _model_to_credential_candidate(credential)

    def add_credential(self, credential: NewPinCredential) -> None:
        self._session.add(
            DevicePinCredential(
                id=credential.credential_id,
                user_id=credential.user_id,
                credential_hash=credential.credential_hash,
                pin_hash=credential.pin_hash,
                enrolled_security_version=credential.enrolled_security_version,
                created_at=credential.created_at,
                updated_at=credential.created_at,
            )
        )

    def record_failed_attempt(
        self,
        credential_id: UUID,
        failed_attempts: int,
        locked_until: datetime | None,
        changed_at: datetime,
    ) -> None:
        credential = self._locked_credentials[credential_id]
        credential.failed_attempts = failed_attempts
        credential.locked_until = locked_until
        credential.updated_at = changed_at

    def reset_failed_attempts(self, credential_id: UUID, changed_at: datetime) -> None:
        credential = self._locked_credentials[credential_id]
        credential.failed_attempts = 0
        credential.locked_until = None
        credential.updated_at = changed_at

    def add_session(self, new_session: NewSession) -> None:
        self.new_session = new_session
        self._session.add(
            LoginSession(
                id=new_session.session_id,
                user_id=new_session.user_id,
                refresh_token_hash=new_session.refresh_token_hash,
                created_at=new_session.created_at,
                expires_at=new_session.expires_at,
            )
        )


class SqlAlchemyPinUnitOfWork:
    """Release snapshot reads before Argon2 and own later atomic writes."""

    def __init__(self, session_factory: SessionFactory) -> None:
        self._session_factory = session_factory

    async def find_credential(self, lookup_key: bytes) -> PinCredentialCandidate | None:
        async with self._session_factory() as session:
            row = (
                await session.execute(
                    _credential_query().where(DevicePinCredential.credential_hash == lookup_key)
                )
            ).one_or_none()
            return _to_credential_candidate(row)

    @asynccontextmanager
    async def transaction(self) -> AsyncIterator[SqlAlchemyPinTransaction]:
        async with self._session_factory.begin() as session:
            transaction = SqlAlchemyPinTransaction(session)
            yield transaction
            await record_signin_day(session, transaction.new_session)


def _account_query():
    return select(User.id, User.status, User.security_version, User.is_staff)


def _credential_query():
    return select(
        DevicePinCredential.id,
        DevicePinCredential.user_id,
        DevicePinCredential.credential_hash,
        DevicePinCredential.pin_hash,
        DevicePinCredential.enrolled_security_version,
        DevicePinCredential.failed_attempts,
        DevicePinCredential.locked_until,
    )


def _to_account_state(row) -> PinAccountState | None:
    if row is None:
        return None
    return PinAccountState(
        user_id=row.id,
        status=row.status,
        security_version=row.security_version,
        is_staff=row.is_staff,
    )


def _to_credential_candidate(row) -> PinCredentialCandidate | None:
    if row is None:
        return None
    return PinCredentialCandidate(
        credential_id=row.id,
        user_id=row.user_id,
        credential_hash=row.credential_hash,
        pin_hash=row.pin_hash,
        enrolled_security_version=row.enrolled_security_version,
        failed_attempts=row.failed_attempts,
        locked_until=row.locked_until,
    )


def _model_to_credential_candidate(
    credential: DevicePinCredential,
) -> PinCredentialCandidate:
    return PinCredentialCandidate(
        credential_id=credential.id,
        user_id=credential.user_id,
        credential_hash=credential.credential_hash,
        pin_hash=credential.pin_hash,
        enrolled_security_version=credential.enrolled_security_version,
        failed_attempts=credential.failed_attempts,
        locked_until=credential.locked_until,
    )
