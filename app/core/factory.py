"""Construct the FastAPI application and connect its concrete dependencies.

This is the one place that chooses which database repository, password verifier,
token generator, and token signer implement the interfaces used by ``LoginService``.
It creates process-wide resources during application startup, exposes the assembled
service to request handlers through ``application.state``, and releases the database
engine during shutdown. Keeping that wiring here lets the login workflow remain
independent of FastAPI and SQLAlchemy.
"""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError

from app.core.config import Settings
from app.core.errors import invalid_request_handler
from app.core.health import router as health_router
from app.db.session import create_database_engine, create_session_factory
from app.modules.identity.authentication import InvalidCredentialsError, LoginService
from app.modules.identity.repository import SqlAlchemyLoginUnitOfWork
from app.modules.identity.router import invalid_credentials_handler
from app.modules.identity.router import router as identity_router
from app.modules.identity.security import (
    Argon2PasswordVerifier,
    RsaAccessTokenIssuer,
    SecureRefreshTokenFactory,
)
from app.modules.profile.repository import ProfileRepository
from app.modules.profile.router import router as profile_router
from app.modules.profile.service import ProfileService


def _create_access_token_issuer(settings: Settings) -> RsaAccessTokenIssuer:
    """Load signing capability early so invalid key material fails before database setup."""
    return RsaAccessTokenIssuer.from_private_key_path(
        settings.auth.private_key_path,
        key_id=settings.auth.key_id,
        issuer=settings.auth.issuer,
        audience=settings.auth.audience,
        ttl_seconds=settings.auth.access_token_ttl_seconds,
    )


def create_app(settings: Settings | None = None) -> FastAPI:
    """Build the FastAPI application without connecting during module import.

    Database resources are created when the application lifespan starts and are
    disposed when it ends. An explicit settings object may be supplied by tests
    or alternate process entrypoints.
    """

    @asynccontextmanager
    async def lifespan(application: FastAPI) -> AsyncIterator[None]:
        """Fail closed on key loading, wire shared adapters, and dispose the engine."""
        resolved_settings = settings or Settings()
        access_tokens = _create_access_token_issuer(resolved_settings)
        engine = create_database_engine(resolved_settings)

        application.state.settings = resolved_settings
        application.state.engine = engine
        session_factory = create_session_factory(engine)
        application.state.session_factory = session_factory
        application.state.profile_service = ProfileService(
            ProfileRepository(session_factory)
        )
        application.state.login_service = LoginService(
            unit_of_work=SqlAlchemyLoginUnitOfWork(session_factory),
            password_verifier=Argon2PasswordVerifier(
                resolved_settings.auth.password_verify_concurrency
            ),
            refresh_tokens=SecureRefreshTokenFactory(),
            access_tokens=access_tokens,
            session_ttl_seconds=resolved_settings.auth.session_ttl_seconds,
        )

        try:
            yield
        finally:
            await engine.dispose()

    application = FastAPI(
        title="Discordia Users",
        version="0.1.0",
        lifespan=lifespan,
    )
    application.include_router(health_router)
    application.include_router(identity_router)
    application.include_router(profile_router)
    application.add_exception_handler(InvalidCredentialsError, invalid_credentials_handler)
    application.add_exception_handler(RequestValidationError, invalid_request_handler)

    return application
