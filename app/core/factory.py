from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI

from app.core.config import Settings
from app.core.health import router as health_router
from app.db.session import create_database_engine, create_session_factory


def create_app(settings: Settings | None = None) -> FastAPI:
    """Build an application whose database resources live only during its lifespan."""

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
    application.include_router(health_router)

    return application
