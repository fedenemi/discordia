"""Own reusable transaction scopes whose guarantees span multiple data reads."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

_READ_ONLY_REPEATABLE_READ = "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY"


@asynccontextmanager
async def read_only_repeatable_read(session: AsyncSession) -> AsyncIterator[None]:
    """Run all protected reads in one PostgreSQL snapshot and always release it.

    Transaction settings are the first command after ``begin`` so PostgreSQL
    captures one snapshot for every later query. Rollback is intentional for a
    read-only operation and also releases the connection after success, domain
    failure, database failure, or request cancellation.
    """
    try:
        await session.begin()
        await session.execute(text(_READ_ONLY_REPEATABLE_READ))
        yield
    finally:
        await session.rollback()
