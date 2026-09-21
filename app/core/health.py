"""Expose liveness and bounded checks of required runtime dependencies."""

import asyncio
from typing import Any

from fastapi import APIRouter, Request, status
from fastapi.responses import JSONResponse
from pymongo.asynchronous.database import AsyncDatabase

from app.core.config import MongoSettings, Settings
from app.db.client import create_mongo_client
from app.db.migrations.constants import (
    EXPECTED_SCHEMA_VERSION,
    REQUIRED_COLLECTIONS,
    SCHEMA_MIGRATIONS_COLLECTION,
)

router = APIRouter(tags=["health"])


def _is_writable_replica_primary(
    hello: dict[str, Any],
    settings: MongoSettings,
) -> bool:
    if hello.get("isWritablePrimary") is not True or not hello.get("setName"):
        return False
    return settings.replica_set is None or hello["setName"] == settings.replica_set


async def _has_required_schema(database: AsyncDatabase[dict[str, Any]]) -> bool:
    response = await database.command(
        {
            "listCollections": 1,
            "filter": {"name": {"$in": sorted(REQUIRED_COLLECTIONS)}},
            "nameOnly": True,
            "authorizedCollections": True,
        }
    )
    collection_names = {item["name"] for item in response["cursor"]["firstBatch"]}
    if collection_names != REQUIRED_COLLECTIONS:
        return False

    migrations = await (
        database[SCHEMA_MIGRATIONS_COLLECTION]
        .find({}, {"version": 1, "_id": 0})
        .limit(2)
        .to_list(length=2)
    )
    return migrations == [{"version": EXPECTED_SCHEMA_VERSION}]


async def _probe_mongodb(settings: Settings) -> bool:
    timeout = settings.health.readiness_timeout_seconds
    client = create_mongo_client(settings.mongodb, timeout_cap_seconds=timeout)

    try:
        hello = await client.admin.command({"hello": 1})
        if not _is_writable_replica_primary(hello, settings.mongodb):
            return False
        return await _has_required_schema(client[settings.mongodb.name])
    finally:
        await client.close()


async def _mongodb_is_ready(request: Request) -> bool:
    """Return whether MongoDB and its expected schema pass a bounded probe."""
    settings: Settings = request.app.state.settings

    try:
        async with asyncio.timeout(settings.health.readiness_timeout_seconds):
            return await _probe_mongodb(settings)
    except Exception:
        return False


async def _fanout_is_ready(request: Request) -> bool:
    """Bound the broker readiness probe and translate dependency failure to false.

    Realtime fan-out is required before admitting new live subscriptions, but its
    outage does not make the process dead or invalidate persisted MongoDB history.
    The timeout also covers reconnect attempts performed by the adapter.
    """
    settings: Settings = request.app.state.settings
    try:
        async with asyncio.timeout(settings.health.readiness_timeout_seconds):
            return await request.app.state.fanout_adapter.is_ready()
    except Exception:
        return False


@router.get("/livez")
async def livez() -> dict[str, str]:
    """Report process liveness without consulting external dependencies."""
    return {"status": "ok"}


@router.get("/readyz")
async def readyz(request: Request) -> JSONResponse:
    """Require both durable storage and live fan-out before advertising readiness.

    The checks run concurrently under their own bounds. This endpoint is a deployment
    signal only: the local static Kong configuration does not automatically remove an
    unready target, and liveness remains independent so an orchestrator can distinguish
    dependency failure from a dead process.
    """
    mongodb_ready, fanout_ready = await asyncio.gather(
        _mongodb_is_ready(request),
        _fanout_is_ready(request),
    )
    if mongodb_ready and fanout_ready:
        return JSONResponse(content={"status": "ok"})

    return JSONResponse(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        content={"status": "unavailable"},
    )
