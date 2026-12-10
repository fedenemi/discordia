"""Persist the account-registration aggregate with SQLAlchemy and PostgreSQL.

Registration has an independent write lifecycle from login and later session
operations: one transaction must create the user, profile, and initial session while
the named email constraint selects a single winner under concurrency. Keeping this
adapter beside the registration use case makes that atomic boundary directly visible.
"""

from sqlalchemy.dialects.postgresql import insert as postgres_insert

from app.db.session import SessionFactory
from app.modules.identity.accounts.registration import EmailAlreadyRegisteredError, NewRegistration
from app.modules.identity.metrics.repository import record_signin_day
from app.modules.identity.models import Profile, User
from app.modules.identity.models import Session as LoginSession


class SqlAlchemyRegistrationRepository:
    """Atomically persist a new account, its profile, and its initial login session."""

    def __init__(self, session_factory: SessionFactory) -> None:
        """Use one operation-scoped SQLAlchemy transaction per registration attempt."""
        self._session_factory = session_factory

    async def add(self, registration: NewRegistration) -> None:
        """Let the named email constraint select one winner under concurrency."""
        async with self._session_factory.begin() as session:
            inserted_user_id = await session.scalar(
                postgres_insert(User)
                .values(
                    id=registration.user_id,
                    email=registration.email,
                    password_hash=registration.password_hash,
                    status=registration.status,
                    security_version=registration.security_version,
                    is_staff=registration.is_staff,
                )
                .on_conflict_do_nothing(constraint="uq_users_email")
                .returning(User.id)
            )
            if inserted_user_id is None:
                raise EmailAlreadyRegisteredError
            session.add(
                Profile(
                    user_id=registration.user_id,
                    display_name=registration.display_name,
                )
            )
            session.add(
                LoginSession(
                    id=registration.session.session_id,
                    user_id=registration.session.user_id,
                    refresh_token_hash=registration.session.refresh_token_hash,
                    created_at=registration.session.created_at,
                    expires_at=registration.session.expires_at,
                )
            )
            await record_signin_day(session, registration.session)
