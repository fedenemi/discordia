"""Create process-scoped SQLAlchemy infrastructure and operation-scoped sessions.

Engine construction is lazy and does not open a PostgreSQL connection. Sessions
are never shared between requests, and callers remain responsible for committing
successful transactions.
"""

from collections.abc import AsyncIterator

from fastapi import Request
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from app.core.config import Settings

SessionFactory = async_sessionmaker[AsyncSession]


def create_database_engine(settings: Settings) -> AsyncEngine:
    """Configure the shared bounded pool while keeping construction network-lazy."""
    return create_async_engine(
        settings.database.url,
        pool_pre_ping=True,
        pool_size=settings.database.pool_size,
        max_overflow=settings.database.max_overflow,
        pool_timeout=settings.database.pool_timeout_seconds,
        connect_args={"timeout": settings.database.connect_timeout_seconds},
        hide_parameters=True,
    )


def create_session_factory(engine: AsyncEngine) -> SessionFactory:
    """Ensure each operation can obtain a distinct session with explicit commit ownership."""
    return async_sessionmaker(
        bind=engine,
        class_=AsyncSession,
        expire_on_commit=False,
    )


async def get_session(request: Request) -> AsyncIterator[AsyncSession]:
    """Yield and close a distinct session for the current request operation.

    The dependency does not commit automatically. Closing the session releases
    its connection and rolls back any transaction left unfinished by the caller.
    """
    session_factory: SessionFactory = request.app.state.session_factory

    async with session_factory() as session:
        yield session
