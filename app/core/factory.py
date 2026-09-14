"""Construct the FastAPI application and connect its concrete dependencies.

This is the one place that chooses which database stores, password verifier, token
generator, digester, and signer implement the authentication/session application
interfaces. It creates process-wide resources during startup, exposes assembled
services to request handlers through ``application.state``, and releases the database
engine during shutdown.
"""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError

from app.core.config import Settings
from app.core.errors import InvalidRequestError, invalid_request_handler
from app.core.health import router as health_router
from app.db.session import create_database_engine, create_session_factory
from app.modules.identity.authentication import InvalidCredentialsError, LoginService
from app.modules.identity.repository import SqlAlchemyLoginUnitOfWork
from app.modules.identity.router import (
    DisallowedRefreshCookieOriginError,
    disallowed_refresh_cookie_origin_handler,
    invalid_credentials_handler,
    invalid_session_handler,
)
from app.modules.identity.router import internal_router as identity_internal_router
from app.modules.identity.router import router as identity_router
from app.modules.identity.security import (
    Argon2PasswordVerifier,
    RsaAccessTokenIssuer,
    SecureRefreshCredentialFactory,
    Sha256RefreshTokenLookupKeyDeriver,
)
from app.modules.identity.session_repository import SqlAlchemySessionLifecycleRepository
from app.modules.identity.sessions import InvalidSessionError, SessionLifecycleService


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
        access_token_issuer = _create_access_token_issuer(resolved_settings)
        engine = create_database_engine(resolved_settings)

        application.state.settings = resolved_settings
        application.state.engine = engine
        session_factory = create_session_factory(engine)
        application.state.session_factory = session_factory
        refresh_credential_factory = SecureRefreshCredentialFactory()
        application.state.login_service = LoginService(
            unit_of_work=SqlAlchemyLoginUnitOfWork(session_factory),
            password_verifier=Argon2PasswordVerifier(
                resolved_settings.auth.password_verify_concurrency
            ),
            refresh_credential_factory=refresh_credential_factory,
            access_token_issuer=access_token_issuer,
            session_ttl_seconds=resolved_settings.auth.session_ttl_seconds,
        )
        application.state.session_lifecycle_service = SessionLifecycleService(
            session_repository=SqlAlchemySessionLifecycleRepository(session_factory),
            refresh_token_lookup_key_deriver=Sha256RefreshTokenLookupKeyDeriver(),
            refresh_credential_factory=refresh_credential_factory,
            access_token_issuer=access_token_issuer,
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
    application.include_router(identity_internal_router)
    application.add_exception_handler(InvalidCredentialsError, invalid_credentials_handler)
    application.add_exception_handler(InvalidSessionError, invalid_session_handler)
    application.add_exception_handler(
        DisallowedRefreshCookieOriginError,
        disallowed_refresh_cookie_origin_handler,
    )
    application.add_exception_handler(RequestValidationError, invalid_request_handler)
    application.add_exception_handler(InvalidRequestError, invalid_request_handler)

    return application
