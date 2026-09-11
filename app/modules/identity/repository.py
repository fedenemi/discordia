"""Implement the login workflow's database operations with SQLAlchemy.

The application workflow asks for candidates and transactions through protocols
defined in ``authentication.py``. This module supplies those operations and owns the
actual SQLAlchemy sessions. Candidate lookup uses a short-lived session that closes
before expensive password hashing begins; successful authentication then uses a new
transaction to lock the user, recheck mutable security state, and insert the login
session atomically.
"""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import SessionFactory
from app.modules.identity.authentication import AuthenticationCandidate, NewSession
from app.modules.identity.models import Session as LoginSession
from app.modules.identity.models import User


class SqlAlchemyLoginTransaction:
    """Expose only login operations that are valid inside an active transaction.

    The enclosing unit of work owns commit, rollback, and session closure. Restricting
    this adapter to locking and insertion prevents application code from controlling
    SQLAlchemy lifecycle directly.
    """

    def __init__(self, session: AsyncSession) -> None:
        """Retain the active session without taking ownership of its lifecycle."""
        self._session = session

    async def lock_authentication_candidate(self, user_id: UUID) -> AuthenticationCandidate | None:
        """Prevent account security changes until the login transaction finishes.

        The returned state is compared with the pre-Argon2 snapshot. A missing or
        changed account makes the application service abort before insertion.
        """
        statement = _candidate_query().where(User.id == user_id).with_for_update()
        row = (await self._session.execute(statement)).one_or_none()
        return _to_candidate(row)

    def add_session(self, new_session: NewSession) -> None:
        """Stage a session that commits atomically with the locked security recheck."""
        self._session.add(
            LoginSession(
                id=new_session.session_id,
                user_id=new_session.user_id,
                refresh_token_hash=new_session.refresh_token_hash,
                created_at=new_session.created_at,
                expires_at=new_session.expires_at,
            )
        )


class SqlAlchemyLoginUnitOfWork:
    """Separate the short snapshot read from the atomic login write.

    Password hashing must hold neither a row lock nor a pooled connection. Snapshot
    reads therefore use and close one session, while ``transaction`` creates a fresh
    session whose context manager owns commit, rollback, and closure.
    """

    def __init__(self, session_factory: SessionFactory) -> None:
        """Use the process factory to create a distinct session for each scope."""
        self._session_factory = session_factory

    async def find_authentication_candidate(self, email: str) -> AuthenticationCandidate | None:
        """Return detached security fields after releasing the pooled connection.

        Returning from inside the context still runs its exit logic first, so the
        caller cannot begin Argon2 verification while this session remains open.
        """
        async with self._session_factory() as session:
            statement = _candidate_query().where(User.email == email)
            row = (await session.execute(statement)).one_or_none()
            return _to_candidate(row)

    @asynccontextmanager
    async def transaction(self) -> AsyncIterator[SqlAlchemyLoginTransaction]:
        """Yield a restricted adapter with automatic commit, rollback, and closure.

        A normal exit commits the locked recheck and session insert together. Any
        exception rolls both back, and the database session closes in either case.
        """
        async with self._session_factory.begin() as session:
            yield SqlAlchemyLoginTransaction(session)


def _candidate_query():
    """Share one narrow projection between the snapshot and locked recheck."""
    return select(
        User.id,
        User.password_hash,
        User.status,
        User.security_version,
        User.is_staff,
    )


def _to_candidate(row) -> AuthenticationCandidate | None:
    """Detach database results from SQLAlchemy before entering application code.

    ``None`` preserves the generic unknown-account path; otherwise only security fields
    required by login are copied into the application-owned dataclass.
    """
    if row is None:
        return None
    return AuthenticationCandidate(
        user_id=row.id,
        password_hash=row.password_hash,
        status=row.status,
        security_version=row.security_version,
        is_staff=row.is_staff,
    )
