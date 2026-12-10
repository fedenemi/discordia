"""Expose health endpoints used by containers and deployment infrastructure.

The liveness endpoint answers whether the Python process can serve HTTP. The
readiness endpoint additionally checks, within a short deadline, that PostgreSQL is
reachable and has the schema revision and tables required by this service. This
separation prevents a temporary database failure from causing endless process
restarts while still keeping an unready instance out of traffic.
"""

import asyncio

import asyncpg
from fastapi import APIRouter, Request, status
from fastapi.responses import JSONResponse

from app.core.config import Settings

router = APIRouter(tags=["health"])

EXPECTED_DATABASE_REVISION = "0012_password_login_lockout"

SCHEMA_READINESS_QUERY = """
    SELECT
        (SELECT count(*) = 1 AND min(version_num) = $1
         FROM alembic_version) AS revision_ready,
        to_regclass('public.users') IS NOT NULL
        AND to_regclass('public.profiles') IS NOT NULL
        AND to_regclass('public.sessions') IS NOT NULL
        AND to_regclass('public.password_reset_tokens') IS NOT NULL
        AND to_regclass('public.platform_incidents') IS NOT NULL
        AND to_regclass('public.ix_platform_incidents_active') IS NOT NULL
        AND to_regclass('public.device_pin_credentials') IS NOT NULL
        AND to_regclass('public.account_actions') IS NOT NULL
        AND to_regclass('public.identity_outbox') IS NOT NULL
        AND to_regclass('public.user_blocks') IS NOT NULL
        AND to_regclass('public.federated_identities') IS NOT NULL
        AND to_regclass('public.federated_login_attempts') IS NOT NULL
        AND to_regclass('public.two_factor_configurations') IS NOT NULL
        AND to_regclass('public.two_factor_recovery_codes') IS NOT NULL
        AND to_regclass('public.two_factor_challenges') IS NOT NULL
        AND to_regclass('public.user_activity_days') IS NOT NULL
        AND to_regclass('public.user_activity_coverage') IS NOT NULL
        AND to_regclass('public.ix_sessions_created_at_user') IS NOT NULL
        AND to_regclass('public.pk_user_activity_days') IS NOT NULL
        AND (SELECT count(*) = 2 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'profiles'
             AND column_name IN ('activity_preference', 'activity_preference_version'))
        AND (SELECT count(*) = 2 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'users'
             AND column_name IN ('password_failed_attempts', 'password_locked_until'))
        AND EXISTS (SELECT 1 FROM pg_trigger
             WHERE tgrelid = to_regclass('public.identity_outbox')
             AND tgname = 'identity_outbox_notify' AND NOT tgisinternal AND tgenabled = 'O')
        AND (SELECT count(*) = 1 FROM public.user_activity_coverage WHERE id = 1) AS schema_ready
    """


async def _database_is_ready(request: Request) -> bool:
    """Fail readiness safely when connection, deadline, revision, or required tables fail."""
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
    revision_ready, schema_ready = result
    return bool(revision_ready and schema_ready)


@router.get("/livez")
async def livez() -> dict[str, str]:
    """Let orchestration distinguish a running process from dependency readiness."""
    return {"status": "ok"}


@router.get("/readyz")
async def readyz(request: Request) -> JSONResponse:
    """Admit traffic only when PostgreSQL has the schema this process expects."""
    if await _database_is_ready(request):
        return JSONResponse(content={"status": "ok"})

    return JSONResponse(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        content={"status": "unavailable"},
    )
