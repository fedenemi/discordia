"""Construct the FastAPI application and connect its concrete dependencies.

This is the composition root: it chooses the concrete database and cryptographic
implementations, assembles the application services, and owns process-wide startup
and shutdown resources.
"""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError

from app.core.config import Settings
from app.core.errors import InvalidRequestError, invalid_request_handler
from app.core.health import router as health_router
from app.db.session import create_database_engine, create_session_factory
from app.integrations.object_storage.cloudinary_storage import CloudinaryAvatarStorage
from app.integrations.object_storage.ports import AvatarUploadError
from app.modules.identity.authentication import InvalidCredentialsError, LoginService
from app.modules.identity.registration import (
    EmailAlreadyRegisteredError,
    InvalidDisplayNameError,
    InvalidRegistrationEmailError,
    RegistrationService,
    WeakPasswordError,
)
from app.modules.identity.registration_repository import SqlAlchemyRegistrationRepository
from app.modules.identity.registration_router import (
    email_already_registered_handler,
    invalid_display_name_handler,
    invalid_registration_email_handler,
    weak_password_handler,
)
from app.modules.identity.registration_router import router as identity_registration_router
from app.modules.identity.repository import (
    SqlAlchemyLoginUnitOfWork,
    SqlAlchemySessionLifecycleRepository,
)
from app.modules.identity.router import (
    DisallowedRefreshCookieOriginError,
    disallowed_refresh_cookie_origin_handler,
    invalid_credentials_handler,
    invalid_session_handler,
)
from app.modules.identity.router import internal_router as identity_internal_router
from app.modules.identity.router import router as identity_router
from app.modules.identity.security import (
    Argon2PasswordProcessor,
    RandomRefreshCredentialIssuer,
    RsaAccessTokenIssuer,
    Sha256RefreshTokenLookupKeyDeriver,
)
from app.modules.identity.sessions import InvalidSessionError, SessionLifecycleService
from app.modules.profile.repository import ProfileRepository
from app.modules.profile.router import (
    avatar_upload_error_handler,
    profile_not_found_handler,
    profile_validation_error_handler,
)
from app.modules.profile.router import router as profile_router
from app.modules.profile.service import ProfileNotFoundError, ProfileService, ProfileValidationError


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
        application.state.profile_service = ProfileService(
            ProfileRepository(session_factory),
            CloudinaryAvatarStorage(resolved_settings.cloudinary),
        )
        refresh_credential_issuer = RandomRefreshCredentialIssuer()
        password_processor = Argon2PasswordProcessor(
            resolved_settings.auth.password_verify_concurrency
        )
        application.state.login_service = LoginService(
            unit_of_work=SqlAlchemyLoginUnitOfWork(session_factory),
            password_verifier=password_processor,
            refresh_credential_issuer=refresh_credential_issuer,
            access_token_issuer=access_token_issuer,
            session_ttl_seconds=resolved_settings.auth.session_ttl_seconds,
        )
        application.state.registration_service = RegistrationService(
            repository=SqlAlchemyRegistrationRepository(session_factory),
            password_hasher=password_processor,
            refresh_credential_issuer=refresh_credential_issuer,
            access_token_issuer=access_token_issuer,
            session_ttl_seconds=resolved_settings.auth.session_ttl_seconds,
        )
        application.state.session_lifecycle_service = SessionLifecycleService(
            session_repository=SqlAlchemySessionLifecycleRepository(session_factory),
            refresh_token_lookup_key_deriver=Sha256RefreshTokenLookupKeyDeriver(),
            refresh_credential_issuer=refresh_credential_issuer,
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
    application.include_router(identity_registration_router)
    application.include_router(identity_router)
    application.include_router(profile_router)
    application.include_router(identity_internal_router)
    application.add_exception_handler(InvalidCredentialsError, invalid_credentials_handler)
    application.add_exception_handler(
        EmailAlreadyRegisteredError,
        email_already_registered_handler,
    )
    application.add_exception_handler(
        InvalidRegistrationEmailError,
        invalid_registration_email_handler,
    )
    application.add_exception_handler(WeakPasswordError, weak_password_handler)
    application.add_exception_handler(InvalidDisplayNameError, invalid_display_name_handler)
    application.add_exception_handler(InvalidSessionError, invalid_session_handler)
    application.add_exception_handler(
        DisallowedRefreshCookieOriginError,
        disallowed_refresh_cookie_origin_handler,
    )
    application.add_exception_handler(RequestValidationError, invalid_request_handler)
    application.add_exception_handler(InvalidRequestError, invalid_request_handler)
    application.add_exception_handler(ProfileNotFoundError, profile_not_found_handler)
    application.add_exception_handler(ProfileValidationError, profile_validation_error_handler)
    application.add_exception_handler(AvatarUploadError, avatar_upload_error_handler)

    return application
