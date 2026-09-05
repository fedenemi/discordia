"""Expose process liveness and bounded MongoDB readiness checks."""

import asyncio

from fastapi import APIRouter, Request, status
from fastapi.responses import JSONResponse

from app.core.config import Settings

router = APIRouter(tags=["health"])


async def _mongodb_is_ready(request: Request) -> bool:
    """Return whether MongoDB responds before the configured deadline."""
    settings: Settings = request.app.state.settings
    client = request.app.state.mongo_client

    try:
        async with asyncio.timeout(settings.health.readiness_timeout_seconds):
            await client.admin.command("ping")
    except Exception:
        return False

    return True


@router.get("/livez")
async def livez() -> dict[str, str]:
    """Report process liveness without consulting external dependencies."""
    return {"status": "ok"}


@router.get("/readyz")
async def readyz(request: Request) -> JSONResponse:
    """Report whether the service can reach MongoDB within its timeout."""
    if await _mongodb_is_ready(request):
        return JSONResponse(content={"status": "ok"})

    return JSONResponse(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        content={"status": "unavailable"},
    )
