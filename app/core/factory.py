"""Construct the Servers application and own its process-scoped resources."""

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

import httpx
from fastapi import FastAPI

from app.core.config import GatewayIngressSettings, Settings
from app.core.errors import register_exception_handlers
from app.core.gateway_auth import GatewayServiceAuthMiddleware
from app.core.health import router as health_router
from app.core.log_config import LogSettings, configure_logging
from app.core.request_context import RequestIdMiddleware
from app.core.tracing import Tracing, TracingSettings
from app.db.outbox_wake import OutboxWake, OutboxWakeListener
from app.db.session import create_database_engine, create_session_factory
from app.integrations.communications import HttpMessageReportTargetReader
from app.integrations.datadog import datadog_exporter
from app.integrations.object_storage import build_server_icon_storage
from app.integrations.rabbitmq import RabbitMqCommunityTransport
from app.modules.community.bans_router import router as bans_router
from app.modules.community.channel_permissions_router import router as channel_permissions_router
from app.modules.community.community_events import (
    CommunityOutboxPublisherWorker,
    InboundCommunityEventHandler,
)
from app.modules.community.custom_emojis_router import (
    internal_router as internal_custom_emojis_router,
)
from app.modules.community.custom_emojis_router import router as custom_emojis_router
from app.modules.community.forbidden_words_router import router as forbidden_words_router
from app.modules.community.internal_router import router as internal_community_router
from app.modules.community.investigation_router import router as investigation_router
from app.modules.community.kicks_router import router as kicks_router
from app.modules.community.member_reads_router import router as member_reads_router
from app.modules.community.membership_router import router as membership_router
from app.modules.community.mention_options_router import router as mention_options_router
from app.modules.community.metrics import ServerMetricRepository
from app.modules.community.metrics_router import router as metrics_router
from app.modules.community.moderation_audit_router import router as moderation_audit_router
from app.modules.community.mutual_servers_router import router as mutual_servers_router
from app.modules.community.ordering_router import router as ordering_router
from app.modules.community.ownership_transfers_router import (
    router as ownership_transfers_router,
)
from app.modules.community.reports_router import router as reports_router
from app.modules.community.router import router as community_router
from app.modules.community.schemas import DeleteRoleRequest
from app.modules.community.server_deletion_router import router as server_deletion_router
from app.modules.community.server_metrics_router import router as server_metrics_router
from app.modules.community.settings_router import router as settings_router


def _install_exact_role_revision_openapi_bound(application: FastAPI) -> None:
    """Keep the signed-bigint role maximum exact in this app's OpenAPI output.

    Pydantic retains the field's JSON Schema maximum as an integer, but FastAPI's
    OpenAPI model represents ``Schema.maximum`` as a float and rounds the largest
    signed 64-bit value. Wrap only this application's generator and restore the
    field-specific value after FastAPI finishes generation. Runtime strict-integer
    validation remains on ``DeleteRoleRequest``; other schemas are unchanged.
    """
    fastapi_openapi = application.openapi
    exact_maximum = DeleteRoleRequest.model_json_schema()["properties"]["version"]["maximum"]

    def openapi_with_exact_role_revision_bound() -> dict[str, Any]:
        """Restore only the role revision bound in the generated document."""
        document = fastapi_openapi()
        role_request_schema = document["components"]["schemas"]["DeleteRoleRequest"]
        role_request_schema["properties"]["version"]["maximum"] = exact_maximum
        return document

    application.openapi = openapi_with_exact_role_revision_bound


def _preserve_exact_role_version_openapi_limit(application: FastAPI) -> FastAPI:
    """Keep the signed-bigint maximum exact in the final application OpenAPI.

    Pydantic emits the exact integer bound, but FastAPI normalizes the whole
    document through an OpenAPI model whose ``maximum`` field is a float; the
    largest signed 64-bit integer therefore rounds up in the published schema.
    Wrap FastAPI's existing cached composer and correct only this request field
    after normalization. Runtime validation and all other OpenAPI contracts stay
    under their existing owners.
    """
    original_openapi = application.openapi

    def openapi_with_exact_role_version_limit() -> dict[str, Any]:
        """Patch the normalized cached document before it is returned or served."""
        document = original_openapi()
        request_schema = document["components"]["schemas"]["ReplaceRolePermissionsRequest"]
        request_schema["properties"]["version"]["maximum"] = 2**63 - 1
        return document

    application.openapi = openapi_with_exact_role_version_limit
    return application


def create_app(settings: Settings | None = None) -> FastAPI:
    """Build the FastAPI application without connecting during module import.

    Database resources are created when the application lifespan starts and are
    disposed when it ends. An explicit settings object may be supplied by tests
    or alternate process entrypoints.

    Logging and tracing are set up here rather than in the lifespan: the server
    writes its first lines before startup runs, and request tracing has to wrap
    the middleware stack before it is built. Like the Gateway credential, both
    read the process environment when no settings object is supplied, because
    the complete settings cannot be loaded at import time. The lifespan applies
    the log level again once they are, so a level set only in ``.env`` takes
    effect from startup onwards.
    """
    configure_logging((settings.log if settings is not None else LogSettings()).level)
    tracing = Tracing(settings.tracing if settings is not None else TracingSettings())

    @asynccontextmanager
    async def lifespan(application: FastAPI) -> AsyncIterator[None]:
        resolved_settings = settings or Settings()
        configure_logging(resolved_settings.log.level)
        application.state.settings = resolved_settings
        application.state.server_icon_storage = build_server_icon_storage(resolved_settings)
        engine = create_database_engine(resolved_settings)
        tracing.instrument_engine(engine)
        application.state.engine = engine
        session_factory = create_session_factory(engine)
        application.state.session_factory = session_factory
        transport = None
        worker = None
        task = None
        outbox_listener = None
        outbox_listener_task = None
        communications_client = None
        application.state.message_report_target_reader = None

        if resolved_settings.communications is not None:
            assert resolved_settings.internal is not None
            communications_client = httpx.AsyncClient(
                base_url=str(resolved_settings.communications.base_url).rstrip("/"),
                timeout=resolved_settings.communications.timeout_seconds,
                follow_redirects=False,
                trust_env=False,
            )
            tracing.instrument_http_client(communications_client)
            application.state.message_report_target_reader = HttpMessageReportTargetReader(
                communications_client,
                resolved_settings.internal.service_auth_header,
                resolved_settings.internal.service_credential.get_secret_value(),
            )

        try:
            if resolved_settings.rabbitmq is not None:
                tracing.instrument_broker()
                handler = InboundCommunityEventHandler(session_factory)
                transport = RabbitMqCommunityTransport(resolved_settings.rabbitmq, handler)
                await transport.start()
                # One listening connection wakes the publisher when a row commits.
                outbox_wake = OutboxWake()
                outbox_listener = OutboxWakeListener(resolved_settings.database, outbox_wake)
                outbox_listener_task = asyncio.create_task(outbox_listener.run())
                worker = CommunityOutboxPublisherWorker(
                    session_factory,
                    transport,
                    resolved_settings.rabbitmq.poll_interval_seconds,
                    wake=outbox_wake.subscribe(),
                )
                task = asyncio.create_task(worker.run())
                application.state.community_event_transport = transport
                application.state.community_event_worker = worker
            async with datadog_exporter(
                resolved_settings.datadog,
                ServerMetricRepository(session_factory).daily_counts,
                "discordia.usage.servers_created_daily",
                "discordia-servers",
                resolved_settings.environment,
            ):
                yield
        finally:
            if outbox_listener is not None and outbox_listener_task is not None:
                outbox_listener.stop()
                await outbox_listener_task
            if worker is not None and task is not None:
                worker.stop()
                await task
            if transport is not None:
                await transport.close()
            if communications_client is not None:
                await communications_client.aclose()
            await engine.dispose()
            await tracing.shutdown()

    application = FastAPI(
        title="Discordia Servers",
        version="0.1.0",
        lifespan=lifespan,
    )
    application.state.tracing = tracing
    tracing.instrument_app(application)

    @application.middleware("http")
    async def private_metric_responses(request, call_next):
        """Keep scoped metrics and public-profile intersection responses non-cacheable."""
        response = await call_next(request)
        if request.url.path.startswith("/api/v1/servers/mutual/") or request.url.path.endswith(
            ("/metrics", "/activity", "/server-metrics-access-decisions")
        ):
            response.headers["Cache-Control"] = "no-store"
        return response

    register_exception_handlers(application)
    application.add_middleware(
        GatewayServiceAuthMiddleware,
        settings=settings.gateway if settings is not None else GatewayIngressSettings(),
        protected_prefixes=("/api/v1/servers",),
    )

    @application.middleware("http")
    async def private_forbidden_words(request, call_next):
        response = await call_next(request)
        if request.url.path.endswith("/forbidden-words"):
            response.headers["Cache-Control"] = "no-store"
        return response

    # Added last so it is outermost: rejections made by the middleware above are
    # logged and answered with the request identifier too.
    application.add_middleware(RequestIdMiddleware)

    application.include_router(forbidden_words_router)
    application.include_router(health_router)
    application.include_router(metrics_router)
    application.include_router(server_metrics_router)
    application.include_router(mutual_servers_router)
    application.include_router(investigation_router)
    application.include_router(
        channel_permissions_router, prefix="/api/v1/servers", tags=["servers"]
    )
    application.include_router(mention_options_router, prefix="/api/v1/servers", tags=["servers"])
    application.include_router(settings_router, prefix="/api/v1/servers", tags=["servers"])
    application.include_router(custom_emojis_router, prefix="/api/v1/servers", tags=["servers"])
    application.include_router(internal_custom_emojis_router, tags=["internal"])
    application.include_router(
        server_deletion_router,
        prefix="/api/v1/servers",
        tags=["servers"],
    )
    application.include_router(
        community_router,
        prefix="/api/v1/servers",
        tags=["servers"],
    )
    application.include_router(
        member_reads_router,
        prefix="/api/v1/servers",
        tags=["servers"],
    )
    application.include_router(
        ordering_router,
        prefix="/api/v1/servers",
        tags=["servers"],
    )
    application.include_router(internal_community_router, tags=["internal"])
    application.include_router(bans_router, prefix="/api/v1/servers", tags=["servers"])
    application.include_router(reports_router, prefix="/api/v1/servers", tags=["servers"])
    application.include_router(kicks_router, prefix="/api/v1/servers", tags=["servers"])
    application.include_router(
        moderation_audit_router,
        prefix="/api/v1/servers",
        tags=["servers"],
    )
    application.include_router(membership_router, prefix="/api/v1/servers", tags=["servers"])
    application.include_router(
        ownership_transfers_router,
        prefix="/api/v1/servers",
        tags=["servers"],
    )
    _install_exact_role_revision_openapi_bound(application)

    return _preserve_exact_role_version_openapi_limit(application)
