"""Expose process liveness and bounded PostgreSQL readiness checks."""

import asyncio

from fastapi import APIRouter, Request, status
from fastapi.responses import JSONResponse
from sqlalchemy import text

from app.core.config import Settings

router = APIRouter(tags=["health"])


async def _database_is_ready(request: Request) -> bool:
    """Return whether PostgreSQL responds before the configured deadline."""
    settings: Settings = request.app.state.settings
    session_factory = request.app.state.session_factory

    try:
        async with asyncio.timeout(settings.health.readiness_timeout_seconds):
            async with session_factory() as session:
                await session.execute(text("SELECT 1"))
    except Exception:
        # Readiness intentionally turns dependency failures into a bounded 503.
        return False

    return True


@router.get("/livez")
async def livez() -> dict[str, str]:
    """Report process liveness without consulting external dependencies."""
    return {"status": "ok"}


@router.get("/readyz")
async def readyz(request: Request) -> JSONResponse:
    """Report whether the service can reach PostgreSQL within its timeout."""
    if await _database_is_ready(request):
        return JSONResponse(content={"status": "ok"})

    return JSONResponse(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        content={"status": "unavailable"},
    )
