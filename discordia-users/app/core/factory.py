"""Construct the FastAPI application and connect its concrete dependencies.

This is the composition root: it chooses the concrete database and cryptographic
implementations, assembles the application services, and owns process-wide startup
and shutdown resources.
"""

import asyncio
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError

from app.core.config import (
    GatewayIngressSettings,
    InternalServiceSettings,
    Settings,
    TelemetrySettings,
)
from app.core.errors import InvalidRequestError, invalid_request_handler
from app.core.gateway_auth import GatewayServiceAuthMiddleware, InternalServiceAuthMiddleware
from app.core.health import router as health_router
from app.core.request_context import RequestIdMiddleware
from app.core.tracing import Tracing
from app.db.outbox_wake import OutboxWake, OutboxWakeListener
from app.db.session import SessionFactory, create_database_engine, create_session_factory
from app.integrations.datadog import datadog_exporter
from app.integrations.object_storage.cloudinary_storage import CloudinaryAvatarStorage
from app.integrations.object_storage.local_cdn_storage import LocalCdnAvatarStorage
from app.integrations.object_storage.ports import AvatarUploadError
from app.integrations.rabbitmq import RabbitMqIdentityEventPublisher
from app.modules.identity.accounts.directory import router as account_directory_router
from app.modules.identity.accounts.registration import (
    EmailAlreadyRegisteredError,
    InvalidDisplayNameError,
    InvalidRegistrationEmailError,
    RegistrationService,
)
from app.modules.identity.accounts.repository import SqlAlchemyRegistrationRepository
from app.modules.identity.accounts.router import (
    email_already_registered_handler,
    invalid_display_name_handler,
    invalid_registration_email_handler,
    weak_password_handler,
)
from app.modules.identity.accounts.router import router as identity_registration_router
from app.modules.identity.administration.router import (
    administrative_account_not_found_handler,
    invalid_user_list_cursor_handler,
    staff_required_handler,
)
from app.modules.identity.administration.router import router as identity_administration_router
from app.modules.identity.administration.service import (
    AdministrativeAccountNotFoundError,
    InvalidUserListCursorError,
    StaffRequiredError,
)
from app.modules.identity.blocks.router import (
    block_target_not_found_handler,
    invalid_user_block_cursor_handler,
    self_block_handler,
)
from app.modules.identity.blocks.router import internal_router as user_blocks_internal_router
from app.modules.identity.blocks.router import router as user_blocks_router
from app.modules.identity.blocks.service import (
    BlockTargetNotFoundError,
    InvalidUserBlockCursorError,
    SelfBlockError,
)
from app.modules.identity.federation.google import GoogleIdentityVerifier
from app.modules.identity.federation.repository import SqlAlchemyFederationUnitOfWork
from app.modules.identity.federation.router import federation_error_handler
from app.modules.identity.federation.router import router as federation_router
from app.modules.identity.federation.service import (
    FederatedLinkRequiredError,
    FederatedRegistrationRequiredError,
    FederationConflictError,
    FederationUnavailableError,
    GoogleChallengeService,
    GoogleLoginService,
    InvalidFederatedProofError,
)
from app.modules.identity.metrics.repository import ActivityMetricRepository
from app.modules.identity.metrics.router import router as metrics_router
from app.modules.identity.passwords import WeakPasswordError
from app.modules.identity.pin.repository import SqlAlchemyPinUnitOfWork
from app.modules.identity.pin.router import (
    invalid_pin_credentials_handler,
    pin_enrollment_unavailable_handler,
    pin_temporarily_locked_handler,
)
from app.modules.identity.pin.router import router as identity_pin_router
from app.modules.identity.pin.security import (
    LengthPrefixedPinSecretBinder,
    RandomDeviceCredentialIssuer,
    Sha256DeviceCredentialLookupKeyDeriver,
)
from app.modules.identity.pin.service import (
    InvalidPinCredentialsError,
    PinAuthenticationService,
    PinEnrollmentService,
    PinEnrollmentUnavailableError,
    PinTemporarilyLockedError,
)
from app.modules.identity.recovery.publisher import RecoveryPublisherWorker
from app.modules.identity.recovery.publisher_repository import (
    SqlAlchemyRecoveryPublicationRepository,
)
from app.modules.identity.recovery.repository import (
    SqlAlchemyPasswordResetUnitOfWork,
    SqlAlchemyRecoveryUnitOfWork,
)
from app.modules.identity.recovery.reset import (
    InvalidRecoveryLinkError,
    PasswordConfirmationMismatchError,
    PasswordResetService,
)
from app.modules.identity.recovery.router import (
    RecoveryUnavailableError,
    invalid_recovery_email_handler,
    invalid_recovery_link_handler,
    password_confirmation_mismatch_handler,
    recovery_unavailable_handler,
)
from app.modules.identity.recovery.router import router as identity_recovery_router
from app.modules.identity.recovery.security import (
    AesGcmRecoveryEnvelopeSealer,
    RandomRecoveryCredentialIssuer,
    Sha256RecoveryTokenLookupKeyDeriver,
)
from app.modules.identity.recovery.service import InvalidRecoveryEmailError, RecoveryRequestService
from app.modules.identity.security import (
    Argon2PasswordProcessor,
    RandomRefreshCredentialIssuer,
    RsaAccessTokenIssuer,
    Sha256RefreshTokenLookupKeyDeriver,
)
from app.modules.identity.sessions.lifecycle import InvalidSessionError, SessionLifecycleService
from app.modules.identity.sessions.login import InvalidCredentialsError, LoginService
from app.modules.identity.sessions.publisher import SessionRevocationPublisherWorker
from app.modules.identity.sessions.publisher_repository import (
    SqlAlchemySessionRevocationPublicationRepository,
)
from app.modules.identity.sessions.repository import (
    SqlAlchemyLoginUnitOfWork,
    SqlAlchemySessionLifecycleRepository,
)
from app.modules.identity.sessions.router import (
    DisallowedRefreshCookieOriginError,
    disallowed_refresh_cookie_origin_handler,
    invalid_credentials_handler,
    invalid_session_handler,
)
from app.modules.identity.sessions.router import internal_router as identity_internal_router
from app.modules.identity.sessions.router import router as identity_router
from app.modules.identity.two_factor.repository import SqlAlchemyTwoFactorUnitOfWork
from app.modules.identity.two_factor.router import (
    invalid_current_password_handler,
    invalid_two_factor_challenge_handler,
    invalid_two_factor_code_handler,
    two_factor_already_enabled_handler,
    two_factor_attempts_exceeded_handler,
    two_factor_not_enabled_handler,
    two_factor_setup_unavailable_handler,
    two_factor_unavailable_handler,
)
from app.modules.identity.two_factor.router import router as identity_two_factor_router
from app.modules.identity.two_factor.security import (
    AesGcmTotpSecretProtector,
    RandomOpaqueCredentialIssuer,
    RandomRecoveryCodeIssuer,
    RandomTotpSecretIssuer,
    Sha256OpaqueCredentialLookupKeyDeriver,
    Sha256RecoveryCodeLookupKeyDeriver,
    TotpVerifier,
)
from app.modules.identity.two_factor.service import (
    InvalidCurrentPasswordError,
    InvalidTwoFactorChallengeError,
    InvalidTwoFactorCodeError,
    TwoFactorAlreadyEnabledError,
    TwoFactorAttemptsExceededError,
    TwoFactorManagementService,
    TwoFactorNotEnabledError,
    TwoFactorSetupUnavailableError,
    TwoFactorUnavailableError,
    TwoFactorVerificationService,
)
from app.modules.live.publisher import LiveDispatchPublisherWorker, LivePublicationRepository
from app.modules.platform_status.router import router as platform_status_router
from app.modules.profile.internal_router import router as activity_preferences_router
from app.modules.profile.publisher import (
    ActivityPreferencePublicationRepository,
    ActivityPreferencePublisherWorker,
)
from app.modules.profile.repository import ProfileRepository
from app.modules.profile.router import (
    avatar_upload_error_handler,
    profile_not_found_handler,
    profile_validation_error_handler,
)
from app.modules.profile.router import router as profile_router
from app.modules.profile.service import ProfileNotFoundError, ProfileService, ProfileValidationError

logger = logging.getLogger(__name__)


def _create_access_token_issuer(settings: Settings) -> RsaAccessTokenIssuer:
    """Load signing capability early so invalid key material fails before database setup."""
    return RsaAccessTokenIssuer.from_private_key_path(
        settings.auth.private_key_path,
        key_id=settings.auth.key_id,
        issuer=settings.auth.issuer,
        audience=settings.auth.audience,
        ttl_seconds=settings.auth.access_token_ttl_seconds,
    )


def _configure_two_factor(
    application: FastAPI,
    *,
    session_factory: SessionFactory,
    encryption_material: tuple[str, bytes] | None,
    password_processor: Argon2PasswordProcessor,
    refresh_credential_issuer: RandomRefreshCredentialIssuer,
    access_token_issuer: RsaAccessTokenIssuer,
    session_ttl_seconds: int,
) -> None:
    """Wire 2FA only when dedicated seed-encryption material is available."""
    application.state.two_factor_management_service = None
    application.state.two_factor_verification_service = None
    if encryption_material is None:
        return

    key_id, key = encryption_material
    unit_of_work = SqlAlchemyTwoFactorUnitOfWork(session_factory)
    protector = AesGcmTotpSecretProtector(key_id=key_id, key=key)
    verifier = TotpVerifier()
    application.state.two_factor_management_service = TwoFactorManagementService(
        unit_of_work=unit_of_work,
        secret_issuer=RandomTotpSecretIssuer(),
        secret_protector=protector,
        totp_verifier=verifier,
        recovery_code_issuer=RandomRecoveryCodeIssuer(),
        password_verifier=password_processor,
    )
    application.state.two_factor_verification_service = TwoFactorVerificationService(
        unit_of_work=unit_of_work,
        challenge_deriver=Sha256OpaqueCredentialLookupKeyDeriver(),
        recovery_code_deriver=Sha256RecoveryCodeLookupKeyDeriver(),
        secret_protector=protector,
        totp_verifier=verifier,
        refresh_credential_issuer=refresh_credential_issuer,
        access_token_issuer=access_token_issuer,
        session_ttl_seconds=session_ttl_seconds,
    )


def create_app(settings: Settings | None = None) -> FastAPI:
    """Build the FastAPI application without connecting during module import.

    Database resources are created when the application lifespan starts and are
    disposed when it ends. An explicit settings object may be supplied by tests
    or alternate process entrypoints. Tracing is decided here from the process
    environment alone, because the request instrumentation must wrap the
    application before it serves anything.
    """
    telemetry = TelemetrySettings()
    tracing = Tracing(telemetry) if telemetry.enabled else None

    @asynccontextmanager
    async def lifespan(application: FastAPI) -> AsyncIterator[None]:
        """Fail closed on secrets, start independent outbox workers, and own teardown.

        Access-token key loading and recovery-key validation happen before serving.
        Recovery and session-revocation workers share only the concurrency-safe AMQP
        transport; each keeps its own repository, polling policy, and durable state.
        Shutdown signals both workers, awaits them before closing RabbitMQ, and disposes
        PostgreSQL last so an in-flight row can record its final outcome.
        The optional Datadog context cancels its isolated exporter before these
        resources close; provider failures never participate in authentication.
        Optional tracing starts just before the workers can run and stops last, so
        its library patches never outlive the resources they observe.
        """
        resolved_settings = settings or Settings()
        access_token_issuer = _create_access_token_issuer(resolved_settings)
        recovery_material = (
            resolved_settings.recovery.envelope_material
            if resolved_settings.recovery.enabled
            else None
        )
        two_factor_material = (
            resolved_settings.two_factor.encryption_material
            if resolved_settings.two_factor.enabled
            else None
        )
        identity_event_publisher = (
            RabbitMqIdentityEventPublisher(resolved_settings.rabbitmq)
            if (
                resolved_settings.recovery_publisher.enabled
                or resolved_settings.session_revocation_publisher.enabled
                or (
                    resolved_settings.rabbitmq.user
                    and resolved_settings.rabbitmq.password.get_secret_value()
                )
            )
            else None
        )
        if resolved_settings.cloudinary.configured:
            avatar_storage = CloudinaryAvatarStorage(resolved_settings.cloudinary)
        elif resolved_settings.cdn.configured:
            avatar_storage = LocalCdnAvatarStorage(
                resolved_settings.cdn, resolved_settings.cloudinary
            )
        else:
            avatar_storage = CloudinaryAvatarStorage(resolved_settings.cloudinary)
        engine = create_database_engine(resolved_settings)

        application.state.settings = resolved_settings
        application.state.engine = engine
        session_factory = create_session_factory(engine)
        application.state.session_factory = session_factory
        application.state.profile_service = ProfileService(
            ProfileRepository(session_factory),
            avatar_storage,
        )
        refresh_credential_issuer = RandomRefreshCredentialIssuer()
        password_processor = Argon2PasswordProcessor(
            resolved_settings.auth.password_verify_concurrency
        )
        federation_repository = SqlAlchemyFederationUnitOfWork(session_factory)
        application.state.google_challenge_service = GoogleChallengeService(federation_repository)
        application.state.google_login_service = GoogleLoginService(
            unit_of_work=federation_repository,
            verifier=GoogleIdentityVerifier(resolved_settings.google.client_id),
            password_verifier=password_processor,
            refresh_credential_issuer=refresh_credential_issuer,
            access_token_issuer=access_token_issuer,
            session_ttl_seconds=resolved_settings.auth.session_ttl_seconds,
        )
        application.state.login_service = LoginService(
            unit_of_work=SqlAlchemyLoginUnitOfWork(session_factory),
            password_verifier=password_processor,
            refresh_credential_issuer=refresh_credential_issuer,
            access_token_issuer=access_token_issuer,
            session_ttl_seconds=resolved_settings.auth.session_ttl_seconds,
            challenge_issuer=RandomOpaqueCredentialIssuer(),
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
        pin_unit_of_work = SqlAlchemyPinUnitOfWork(session_factory)
        pin_secret_binder = LengthPrefixedPinSecretBinder()
        application.state.pin_enrollment_service = PinEnrollmentService(
            unit_of_work=pin_unit_of_work,
            secret_processor=password_processor,
            device_credential_issuer=RandomDeviceCredentialIssuer(),
            secret_binder=pin_secret_binder,
        )
        application.state.pin_authentication_service = PinAuthenticationService(
            unit_of_work=pin_unit_of_work,
            secret_processor=password_processor,
            lookup_key_deriver=Sha256DeviceCredentialLookupKeyDeriver(),
            secret_binder=pin_secret_binder,
            refresh_credential_issuer=refresh_credential_issuer,
            access_token_issuer=access_token_issuer,
            session_ttl_seconds=resolved_settings.auth.session_ttl_seconds,
        )
        _configure_two_factor(
            application,
            session_factory=session_factory,
            encryption_material=two_factor_material,
            password_processor=password_processor,
            refresh_credential_issuer=refresh_credential_issuer,
            access_token_issuer=access_token_issuer,
            session_ttl_seconds=resolved_settings.auth.session_ttl_seconds,
        )
        application.state.password_reset_service = PasswordResetService(
            unit_of_work=SqlAlchemyPasswordResetUnitOfWork(session_factory),
            token_lookup_key_deriver=Sha256RecoveryTokenLookupKeyDeriver(),
            password_hasher=password_processor,
        )
        application.state.recovery_service = None
        if recovery_material is not None:
            envelope_key_id, envelope_key = recovery_material
            application.state.recovery_service = RecoveryRequestService(
                unit_of_work=SqlAlchemyRecoveryUnitOfWork(session_factory),
                credential_issuer=RandomRecoveryCredentialIssuer(),
                envelope_sealer=AesGcmRecoveryEnvelopeSealer(
                    key_id=envelope_key_id,
                    key=envelope_key,
                ),
            )

        # One listening connection wakes every publisher when an outbox row commits.
        outbox_wake = OutboxWake()
        outbox_listener = None
        outbox_listener_task = None
        if identity_event_publisher is not None:
            outbox_listener = OutboxWakeListener(resolved_settings.database, outbox_wake)
            outbox_listener_task = asyncio.create_task(
                outbox_listener.run(), name="identity-outbox-wake-listener"
            )

        recovery_publisher_worker = None
        recovery_publisher_task = None
        if resolved_settings.recovery_publisher.enabled and identity_event_publisher is not None:
            recovery_publisher_worker = RecoveryPublisherWorker(
                repository=SqlAlchemyRecoveryPublicationRepository(session_factory),
                event_publisher=identity_event_publisher,
                batch_size=resolved_settings.recovery_publisher.batch_size,
                poll_interval_seconds=(resolved_settings.recovery_publisher.poll_interval_seconds),
                wake=outbox_wake.subscribe(),
            )
            recovery_publisher_task = asyncio.create_task(
                recovery_publisher_worker.run(),
                name="recovery-outbox-publisher",
            )
        application.state.recovery_publisher_worker = recovery_publisher_worker

        revocation_publisher_worker = None
        revocation_publisher_task = None
        if (
            resolved_settings.session_revocation_publisher.enabled
            and identity_event_publisher is not None
        ):
            revocation_publisher_worker = SessionRevocationPublisherWorker(
                repository=SqlAlchemySessionRevocationPublicationRepository(session_factory),
                event_publisher=identity_event_publisher,
                batch_size=resolved_settings.session_revocation_publisher.batch_size,
                poll_interval_seconds=(
                    resolved_settings.session_revocation_publisher.poll_interval_seconds
                ),
                wake=outbox_wake.subscribe(),
            )
            revocation_publisher_task = asyncio.create_task(
                revocation_publisher_worker.run(),
                name="session-revocation-outbox-publisher",
            )
        application.state.revocation_publisher_worker = revocation_publisher_worker

        activity_worker = None
        activity_task = None
        if identity_event_publisher is not None:
            activity_worker = ActivityPreferencePublisherWorker(
                repository=ActivityPreferencePublicationRepository(session_factory),
                event_publisher=identity_event_publisher,
                batch_size=10,
                poll_interval_seconds=30,
                wake=outbox_wake.subscribe(),
            )
            activity_task = asyncio.create_task(
                activity_worker.run(), name="activity-preference-outbox-publisher"
            )

        live_worker = None
        live_task = None
        if identity_event_publisher is not None:
            live_worker = LiveDispatchPublisherWorker(
                repository=LivePublicationRepository(session_factory),
                event_publisher=identity_event_publisher,
                batch_size=10,
                poll_interval_seconds=30,
                wake=outbox_wake.subscribe(),
            )
            live_task = asyncio.create_task(live_worker.run(), name="live-outbox-publisher")

        if tracing is not None:
            tracing.start(engine)
        logger.info(
            "Users application started",
            extra={
                "environment": resolved_settings.environment,
                "tracing_enabled": tracing is not None,
                "event_publication_enabled": identity_event_publisher is not None,
                "recovery_enabled": recovery_material is not None,
                "two_factor_enabled": two_factor_material is not None,
            },
        )
        try:
            async with datadog_exporter(
                resolved_settings.datadog,
                ActivityMetricRepository(session_factory).daily_counts,
                "discordia.usage.active_users_daily",
                "discordia-users",
                resolved_settings.environment,
            ):
                yield
        finally:
            if outbox_listener is not None:
                outbox_listener.stop()
            if outbox_listener_task is not None:
                await outbox_listener_task
            if activity_worker is not None:
                activity_worker.stop()
            if activity_task is not None:
                await activity_task
            if live_worker is not None:
                live_worker.stop()
            if live_task is not None:
                await live_task
            if revocation_publisher_worker is not None:
                revocation_publisher_worker.stop()
            if recovery_publisher_worker is not None:
                recovery_publisher_worker.stop()
            if revocation_publisher_task is not None:
                await revocation_publisher_task
            if recovery_publisher_task is not None:
                await recovery_publisher_task
            if identity_event_publisher is not None:
                await identity_event_publisher.close()
            await engine.dispose()
            if tracing is not None:
                tracing.stop()

    application = FastAPI(
        title="Discordia Users",
        version="0.1.0",
        lifespan=lifespan,
    )
    application.add_middleware(
        GatewayServiceAuthMiddleware,
        settings=settings.gateway if settings is not None else GatewayIngressSettings(),
        protected_prefixes=("/api/v1/", "/internal/v1/session-validations"),
    )
    application.add_middleware(
        InternalServiceAuthMiddleware,
        settings=(settings.internal_service if settings is not None else InternalServiceSettings()),
        protected_prefixes=(
            "/internal/v1/contact-decisions",
            "/internal/v1/account-existence",
            "/internal/v1/activity-preferences",
        ),
    )
    # Added last so it wraps the credential checks: their rejections are correlated too.
    application.add_middleware(RequestIdMiddleware)
    if tracing is not None:
        tracing.instrument_application(application)
    application.include_router(health_router)
    application.include_router(platform_status_router)
    application.include_router(identity_registration_router)
    application.include_router(identity_recovery_router)
    application.include_router(identity_router)
    application.include_router(federation_router)
    application.include_router(identity_pin_router)
    application.include_router(identity_two_factor_router)
    application.include_router(profile_router)
    application.include_router(activity_preferences_router)
    application.include_router(metrics_router)
    application.include_router(identity_administration_router)
    application.include_router(identity_internal_router)
    application.include_router(user_blocks_router)
    application.include_router(user_blocks_internal_router)
    application.include_router(account_directory_router)
    for error_type in (
        InvalidFederatedProofError,
        FederationUnavailableError,
        FederatedLinkRequiredError,
        FederatedRegistrationRequiredError,
        FederationConflictError,
    ):
        application.add_exception_handler(error_type, federation_error_handler)
    application.add_exception_handler(StaffRequiredError, staff_required_handler)
    application.add_exception_handler(
        AdministrativeAccountNotFoundError, administrative_account_not_found_handler
    )
    application.add_exception_handler(InvalidUserListCursorError, invalid_user_list_cursor_handler)
    application.add_exception_handler(SelfBlockError, self_block_handler)
    application.add_exception_handler(BlockTargetNotFoundError, block_target_not_found_handler)
    application.add_exception_handler(
        InvalidUserBlockCursorError, invalid_user_block_cursor_handler
    )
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
    application.add_exception_handler(InvalidRecoveryEmailError, invalid_recovery_email_handler)
    application.add_exception_handler(InvalidRecoveryLinkError, invalid_recovery_link_handler)
    application.add_exception_handler(
        PasswordConfirmationMismatchError,
        password_confirmation_mismatch_handler,
    )
    application.add_exception_handler(RecoveryUnavailableError, recovery_unavailable_handler)
    application.add_exception_handler(InvalidSessionError, invalid_session_handler)
    application.add_exception_handler(
        InvalidPinCredentialsError,
        invalid_pin_credentials_handler,
    )
    application.add_exception_handler(
        PinTemporarilyLockedError,
        pin_temporarily_locked_handler,
    )
    application.add_exception_handler(
        PinEnrollmentUnavailableError,
        pin_enrollment_unavailable_handler,
    )
    application.add_exception_handler(
        TwoFactorAlreadyEnabledError,
        two_factor_already_enabled_handler,
    )
    application.add_exception_handler(
        TwoFactorSetupUnavailableError,
        two_factor_setup_unavailable_handler,
    )
    application.add_exception_handler(
        InvalidTwoFactorCodeError,
        invalid_two_factor_code_handler,
    )
    application.add_exception_handler(
        InvalidTwoFactorChallengeError,
        invalid_two_factor_challenge_handler,
    )
    application.add_exception_handler(
        TwoFactorAttemptsExceededError,
        two_factor_attempts_exceeded_handler,
    )
    application.add_exception_handler(
        InvalidCurrentPasswordError,
        invalid_current_password_handler,
    )
    application.add_exception_handler(
        TwoFactorNotEnabledError,
        two_factor_not_enabled_handler,
    )
    application.add_exception_handler(
        TwoFactorUnavailableError,
        two_factor_unavailable_handler,
    )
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
