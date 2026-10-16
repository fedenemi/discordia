"""Expose process liveness and bounded PostgreSQL readiness checks."""

import asyncio

import asyncpg
from fastapi import APIRouter, Request, status
from fastapi.responses import JSONResponse

from app.core.config import Settings

router = APIRouter(tags=["health"])

EXPECTED_DATABASE_REVISION = "0009_channel_ordering"

SCHEMA_READINESS_QUERY = """
    SELECT
        (SELECT count(*) = 1 AND min(version_num) = $1
         FROM alembic_version) AS revision_ready,
        to_regclass('public.servers') IS NOT NULL
        AND to_regclass('public.memberships') IS NOT NULL
        AND to_regclass('public.invitations') IS NOT NULL
        AND to_regclass('public.categories') IS NOT NULL
        AND to_regclass('public.channels') IS NOT NULL
        AND to_regclass('public.roles') IS NOT NULL
        AND to_regclass('public.role_permissions') IS NOT NULL
        AND to_regclass('public.membership_roles') IS NOT NULL
        AND to_regclass('public.server_bans') IS NOT NULL
        AND to_regclass('public.member_mutes') IS NOT NULL
        AND to_regclass('public.ownership_transfers') IS NOT NULL
        AND to_regclass('public.channel_deletions') IS NOT NULL
        AND to_regclass('public.server_deletions') IS NOT NULL
        AND to_regclass('public.community_outbox') IS NOT NULL AS schema_ready,
        EXISTS (
            SELECT 1
            FROM pg_class
            WHERE oid = to_regclass('public.ix_channels_server_text_created_at_id')
              AND relkind = 'i'
        ) AS visibility_index_ready,
        EXISTS (
            SELECT 1
            FROM pg_constraint
            WHERE conname = 'uq_categories_server_id_name'
        ) AS category_name_unique_ready,
        EXISTS (
            SELECT 1
            FROM pg_class
            WHERE oid = to_regclass(
                'public.ix_member_mutes_server_membership_expires_at'
            )
              AND relkind = 'i'
        ) AS member_mutes_index_ready,
        (SELECT count(*) = 2
         FROM pg_constraint
         WHERE conname IN (
             'uq_categories_server_id_position',
             'uq_channels_server_id_category_id_position'
         )) AS ordering_constraints_ready
    """


async def _database_is_ready(request: Request) -> bool:
    """Check the expected schema on a disposable, deadline-bound connection."""
    settings: Settings = request.app.state.settings
    timeout = settings.health.readiness_timeout_seconds
    database = settings.database
    connection: asyncpg.Connection | None = None

    try:
        async with asyncio.timeout(timeout):
            connection = await asyncpg.connect(
                host=database.host,
                port=database.port,
                database=database.name,
                user=database.user,
                password=database.password.get_secret_value(),
                timeout=min(database.connect_timeout_seconds, timeout),
                command_timeout=timeout,
                server_settings={"statement_timeout": str(max(1, int(timeout * 1000)))},
            )
            result = await connection.fetchrow(
                SCHEMA_READINESS_QUERY,
                EXPECTED_DATABASE_REVISION,
            )
    except Exception:
        # Readiness intentionally turns dependency failures into a bounded 503.
        return False
    finally:
        if connection is not None:
            # A synchronous abort cannot wait on an unresponsive server and
            # cancels asyncpg's pending command-cancellation task, if present.
            connection.terminate()

    if result is None:
        return False
    (
        revision_ready,
        schema_ready,
        visibility_index_ready,
        category_name_unique_ready,
        member_mutes_index_ready,
        ordering_constraints_ready,
    ) = result
    return bool(
        revision_ready
        and schema_ready
        and visibility_index_ready
        and category_name_unique_ready
        and member_mutes_index_ready
        and ordering_constraints_ready
    )


@router.get("/livez")
async def livez() -> dict[str, str]:
    """Report process liveness without consulting external dependencies."""
    return {"status": "ok"}


@router.get("/readyz")
async def readyz(request: Request) -> JSONResponse:
    """Report whether PostgreSQL has the exact schema expected by this process."""
    if await _database_is_ready(request):
        return JSONResponse(content={"status": "ok"})

    return JSONResponse(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        content={"status": "unavailable"},
    )
