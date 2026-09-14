"""Construct the Communications application and own its process resources."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from pymongo import ReadPreference
from pymongo.read_concern import ReadConcern
from pymongo.write_concern import WriteConcern

from app.core.config import Settings
from app.core.health import router as health_router
from app.db.client import create_mongo_client
from app.modules.messages.router import router as messages_router
from app.modules.realtime.router import router as realtime_router


def create_app(settings: Settings | None = None) -> FastAPI:
    """Build the FastAPI application without connecting during module import.

    The lazy MongoDB client is created when the application lifespan starts and
    closed when it ends. An explicit settings object may be supplied by tests or
    alternate process entrypoints.
    """

    @asynccontextmanager
    async def lifespan(application: FastAPI) -> AsyncIterator[None]:
        resolved_settings = settings or Settings()
        client = create_mongo_client(resolved_settings.mongodb)

        application.state.settings = resolved_settings
        application.state.mongo_client = client
        application.state.mongo_database = client.get_database(
            resolved_settings.mongodb.name,
            read_preference=ReadPreference.PRIMARY,
            read_concern=ReadConcern("majority"),
            write_concern=WriteConcern("majority"),
        )

        try:
            yield
        finally:
            await client.close()

    application = FastAPI(
        title="Discordia Communications",
        version="0.1.0",
        lifespan=lifespan,
    )
    application.include_router(health_router)
    application.include_router(messages_router)
    application.include_router(realtime_router)

    return application
