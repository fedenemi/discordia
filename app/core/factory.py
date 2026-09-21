"""Construct the Servers application and own its process-scoped resources."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI

from app.core.config import GatewayIngressSettings, Settings
from app.core.gateway_auth import GatewayServiceAuthMiddleware
from app.core.health import router as health_router
from app.db.session import create_database_engine, create_session_factory
from app.modules.community.internal_router import router as internal_community_router
from app.modules.community.router import router as community_router


def create_app(settings: Settings | None = None) -> FastAPI:
    """Build the FastAPI application without connecting during module import.

    Database resources are created when the application lifespan starts and are
    disposed when it ends. An explicit settings object may be supplied by tests
    or alternate process entrypoints.
    """

    @asynccontextmanager
    async def lifespan(application: FastAPI) -> AsyncIterator[None]:
        resolved_settings = settings or Settings()
        engine = create_database_engine(resolved_settings)

        application.state.settings = resolved_settings
        application.state.engine = engine
        application.state.session_factory = create_session_factory(engine)

        try:
            yield
        finally:
            await engine.dispose()

    application = FastAPI(
        title="Discordia Servers",
        version="0.1.0",
        lifespan=lifespan,
    )
    application.add_middleware(
        GatewayServiceAuthMiddleware,
        settings=settings.gateway if settings is not None else GatewayIngressSettings(),
        protected_prefixes=("/api/v1/servers",),
    )
    application.include_router(health_router)
    application.include_router(
        community_router,
        prefix="/api/v1/servers",
        tags=["servers"],
    )
    application.include_router(internal_community_router, tags=["internal"])

    return application
