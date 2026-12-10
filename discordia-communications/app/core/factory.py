"""Construct the Communications application and own its process resources."""

import asyncio
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from pymongo import ReadPreference
from pymongo.read_concern import ReadConcern
from pymongo.write_concern import WriteConcern

from app.core.config import GatewayIngressSettings, Settings
from app.core.errors import channel_stream_fenced_handler, message_validation_handler
from app.core.gateway_auth import GatewayServiceAuthMiddleware
from app.core.health import router as health_router
from app.core.internal_service_auth import InternalServiceAuthMiddleware
from app.core.request_context import RequestIdMiddleware
from app.core.tracing import configure_tracing
from app.db.client import create_mongo_client
from app.db.outbox_wake import OutboxCommitListener
from app.integrations.activity_preferences import HttpActivityPreferences
from app.integrations.channel_access import (
    ChannelAccessVerifier,
    DefaultChannelAccessVerifier,
    HttpServersChannelAccessVerifier,
    set_channel_access_verifier,
)
from app.integrations.datadog import datadog_exporter
from app.integrations.fanout import RabbitMQFanoutAdapter
from app.integrations.live_audience import HttpLiveAudience
from app.integrations.live_events import MemoryLiveEventConsumer, RabbitMQLiveEventConsumer
from app.integrations.rabbitmq import (
    EventPublisher,
    MemoryEventConsumer,
    MemoryEventPublisher,
    MemoryRevocationConsumer,
    RabbitMQEventConsumer,
    RabbitMQEventPublisher,
    RabbitMQRevocationConsumer,
)
from app.integrations.resilience import DependencyReads
from app.integrations.unread import MemoryUnreadConsumer, RabbitMQUnreadConsumer
from app.integrations.user_directory import HttpRecipientDirectory
from app.modules.attachments.cleanup import AttachmentCleanup
from app.modules.attachments.repository import AttachmentRepository
from app.modules.attachments.router import router as attachments_router
from app.modules.attachments.service import AttachmentService
from app.modules.attachments.storage import configured_storage
from app.modules.calls.repository import CallRepository
from app.modules.calls.service import PrivateCalls
from app.modules.messages.deletion import DeletionEventHandler
from app.modules.messages.direct_repository import DirectRepository
from app.modules.messages.direct_router import router as direct_router
from app.modules.messages.direct_service import DirectService
from app.modules.messages.exceptions import (
    ChannelStreamFencedError,
    MessageValidationError,
)
from app.modules.messages.internal_router import (
    router as internal_messages_router,
)
from app.modules.messages.internal_router import (
    validation_error_handler,
)
from app.modules.messages.metrics import MessageMetricRepository
from app.modules.messages.metrics_router import router as metrics_router
from app.modules.messages.outbox import OutboxProcessor
from app.modules.messages.repository import MessageRepository
from app.modules.messages.router import router as messages_router
from app.modules.messages.server_metrics import ServerMetricRepository
from app.modules.messages.server_metrics_router import admin_router as staff_server_metrics_router
from app.modules.messages.server_metrics_router import router as server_metrics_router
from app.modules.presence.repository import PresenceRepository
from app.modules.realtime.adapter import FanoutAdapter, MemoryFanoutAdapter
from app.modules.realtime.direct import DirectMessaging
from app.modules.realtime.gateway_session import GatewaySessions
from app.modules.realtime.manager import ConnectionManager
from app.modules.realtime.navigation import NavigationWatches
from app.modules.realtime.notification_feed import NotificationFeed
from app.modules.realtime.presence import PresenceCoordinator
from app.modules.realtime.private_calls import PrivateCallSockets
from app.modules.realtime.router import router as realtime_router
from app.modules.realtime.settings import SettingsSubscriptions
from app.modules.realtime.voice import VoiceRooms

logger = logging.getLogger(__name__)


def _configure_mongodb(application: FastAPI, settings: Settings) -> None:
    """Create the shared lazy client and majority-read/write database handle."""
    # The processor sleeps until a transaction that wrote an outbox row commits.
    application.state.outbox_wake = asyncio.Event()
    client = create_mongo_client(
        settings.mongodb,
        event_listeners=[OutboxCommitListener("message_outbox", application.state.outbox_wake.set)],
    )
    database = client.get_database(
        settings.mongodb.name,
        read_preference=ReadPreference.PRIMARY,
        read_concern=ReadConcern("majority"),
        write_concern=WriteConcern("majority"),
    )
    application.state.settings = settings
    application.state.mongo_client = client
    application.state.mongo_database = database


def _configure_channel_access(application: FastAPI, settings: Settings) -> None:
    """Create one bounded HTTP client, the read policies and the decision adapters.

    One ``DependencyReads`` exists per dependency for the whole process, so every
    adapter calling Servers shares one circuit breaker and every adapter calling
    Users shares another. A Users outage therefore cannot reject Servers reads.
    The adapters built later, and per request in ``get_message_service``, borrow
    the same two policies from application state.
    """
    client = httpx.AsyncClient()
    servers_reads = DependencyReads(
        "servers", settings.resilience, settings.servers.timeout_seconds
    )
    users_reads = DependencyReads("users", settings.resilience, settings.users.timeout_seconds)
    verifier: ChannelAccessVerifier
    if settings.servers.base_url:
        verifier = HttpServersChannelAccessVerifier(settings.servers, client, servers_reads)
    else:
        verifier = DefaultChannelAccessVerifier()
    set_channel_access_verifier(verifier)
    application.state.channel_access_verifier = verifier
    application.state.http_client = client
    application.state.servers_reads = servers_reads
    application.state.users_reads = users_reads
    application.state.live_audience = HttpLiveAudience(settings.servers, client, servers_reads)
    application.state.activity_preferences = HttpActivityPreferences(
        settings.users, settings.internal_service, client, users_reads
    )


def _configure_message_runtime(application: FastAPI, settings: Settings) -> None:
    """Build durable message, outbox, deletion, and external-event resources."""
    publisher: EventPublisher
    if settings.rabbitmq is not None:
        publisher = RabbitMQEventPublisher(settings.rabbitmq)
    else:
        publisher = MemoryEventPublisher()
    outbox = OutboxProcessor(
        database=application.state.mongo_database,
        publisher=publisher,
        events_exchange=(
            settings.rabbitmq.events_exchange
            if settings.rabbitmq is not None
            else "discordia.events"
        ),
        poll_interval_seconds=settings.outbox.poll_interval_seconds,
        lease_duration_seconds=settings.outbox.lease_duration_seconds,
        batch_size=settings.outbox.batch_size,
        max_attempts=settings.outbox.max_attempts,
        wake=application.state.outbox_wake,
    )
    repository = MessageRepository(
        database=application.state.mongo_database,
        client=application.state.mongo_client,
    )
    deletion_handler = DeletionEventHandler(repository)
    if settings.rabbitmq is not None:
        event_consumer = RabbitMQEventConsumer(settings.rabbitmq, handler=deletion_handler)
    else:
        event_consumer = MemoryEventConsumer(handler=deletion_handler)
    application.state.event_publisher = publisher
    application.state.outbox_processor = outbox
    application.state.message_repository = repository
    application.state.channel_deletion_handler = deletion_handler.channel
    application.state.server_deletion_handler = deletion_handler.server
    application.state.event_consumer = event_consumer


def _configure_realtime_runtime(application: FastAPI, settings: Settings) -> None:
    """Wire process fan-out, authenticated socket ownership, and unread consumers."""
    if settings.rabbitmq is not None:
        adapter: FanoutAdapter = RabbitMQFanoutAdapter(settings.rabbitmq)
    else:
        adapter = MemoryFanoutAdapter()
    manager = ConnectionManager(
        adapter,
        repository=application.state.message_repository,
        access_verifier=application.state.channel_access_verifier,
    )
    manager.server_activity = ServerMetricRepository(
        application.state.mongo_database, application.state.mongo_client
    )
    presence_adapter = (
        RabbitMQFanoutAdapter(settings.rabbitmq, topic_prefix="presence.user")
        if settings.rabbitmq is not None
        else MemoryFanoutAdapter()
    )
    manager.presence = PresenceCoordinator(
        manager,
        PresenceRepository(application.state.mongo_database),
        application.state.activity_preferences,
        presence_adapter,
        settings.presence_idle_timeout_seconds,
    )
    manager.navigation = NavigationWatches(manager, application.state.channel_access_verifier)
    manager.settings = SettingsSubscriptions(manager, application.state.channel_access_verifier)
    voice_adapter = (
        RabbitMQFanoutAdapter(settings.rabbitmq, topic_prefix="voice")
        if settings.rabbitmq is not None
        else MemoryFanoutAdapter()
    )
    manager.voice = VoiceRooms(voice_adapter, application.state.channel_access_verifier, manager)
    application.state.voice_adapter = voice_adapter
    feed = NotificationFeed(manager, application.state.channel_access_verifier)
    manager.gateway = GatewaySessions(manager, application.state.live_audience)
    if settings.rabbitmq is not None:
        unread_consumer = RabbitMQUnreadConsumer(settings.rabbitmq, feed=feed)
        revocation_consumer = RabbitMQRevocationConsumer(settings.rabbitmq, handler=manager)
        live_consumer = RabbitMQLiveEventConsumer(settings.rabbitmq, manager.gateway)
    else:
        unread_consumer = MemoryUnreadConsumer(feed=feed)
        revocation_consumer = MemoryRevocationConsumer(handler=manager)
        live_consumer = MemoryLiveEventConsumer(manager.gateway)
    application.state.live_consumer = live_consumer
    application.state.fanout_adapter = adapter
    _configure_direct_runtime(application, settings, manager)
    application.state.connection_manager = manager
    application.state.notification_feed = feed
    application.state.unread_consumer = unread_consumer
    application.state.revocation_consumer = revocation_consumer


def _configure_direct_runtime(application: FastAPI, settings: Settings, manager) -> None:
    """Reuse the process HTTP client and broker adapter with a separate personal namespace."""
    service = DirectService(
        DirectRepository(application.state.mongo_database, application.state.mongo_client),
        HttpRecipientDirectory(
            settings.users,
            settings.internal_service,
            application.state.http_client,
            application.state.users_reads,
        ),
    )
    application.state.direct_service = service
    if settings.users.base_url:
        adapter = (
            RabbitMQFanoutAdapter(settings.rabbitmq, topic_prefix="dm.user")
            if settings.rabbitmq is not None
            else MemoryFanoutAdapter()
        )
        manager.direct = DirectMessaging(manager, adapter, service)
        call_adapter = (
            RabbitMQFanoutAdapter(settings.rabbitmq, topic_prefix="call.user")
            if settings.rabbitmq is not None
            else MemoryFanoutAdapter()
        )
        manager.calls = PrivateCallSockets(
            manager,
            PrivateCalls(CallRepository(application.state.mongo_database), service),
            call_adapter,
        )


def _configure_runtime(application: FastAPI, settings: Settings) -> None:
    """Construct every process resource before startup begins."""
    _configure_mongodb(application, settings)
    _configure_channel_access(application, settings)
    _configure_message_runtime(application, settings)
    _configure_realtime_runtime(application, settings)
    repository = AttachmentRepository(application.state.mongo_database)
    storage = configured_storage(settings.attachment_storage, application.state.http_client)
    application.state.attachment_service = AttachmentService(
        repository,
        storage,
        application.state.channel_access_verifier,
        application.state.direct_service,
    )
    application.state.attachment_cleanup = AttachmentCleanup(repository, storage)


async def _start_runtime(application: FastAPI) -> None:
    """Start publishers and consumers before the app begins accepting traffic."""
    application.state.attachment_cleanup.start()
    application.state.outbox_processor.start()
    await application.state.fanout_adapter.start()
    await application.state.connection_manager.presence.start()
    await application.state.connection_manager.voice.start()
    if application.state.connection_manager.direct is not None:
        await application.state.connection_manager.direct.adapter.start()
    if application.state.connection_manager.calls is not None:
        await application.state.connection_manager.calls.start()
    await application.state.revocation_consumer.start()
    await application.state.event_consumer.start()
    await application.state.unread_consumer.start()
    await application.state.notification_feed.start()
    await application.state.live_consumer.start()


async def _stop_runtime(application: FastAPI) -> None:
    """Stop callbacks before their shared sockets, brokers, HTTP client, and database."""
    stops = (
        application.state.attachment_cleanup.stop,
        application.state.live_consumer.stop,
        application.state.unread_consumer.stop,
        application.state.event_consumer.stop,
        application.state.revocation_consumer.stop,
        application.state.connection_manager.close,
        application.state.fanout_adapter.close,
        application.state.outbox_processor.stop,
        application.state.event_publisher.close,
        application.state.http_client.aclose,
        application.state.mongo_client.close,
    )
    first_error: Exception | None = None
    for stop in stops:
        try:
            await stop()
        except Exception as exc:
            first_error = first_error or exc
    if first_error is not None:
        raise first_error


@asynccontextmanager
async def _application_lifespan(
    application: FastAPI, settings: Settings | None
) -> AsyncIterator[None]:
    """Own the process and optional aggregate exporter through ordered teardown.

    Datadog runs independently of domain acceptance/readiness and is cancelled
    before runtime resources close. Its database reads end before provider I/O.
    """
    resolved_settings = settings or Settings()
    _configure_runtime(application, resolved_settings)
    try:
        await _start_runtime(application)
        logger.info("Communications started in the %s environment", resolved_settings.environment)
        async with datadog_exporter(
            resolved_settings.datadog,
            MessageMetricRepository(application.state.mongo_database).daily_counts,
            "discordia.usage.messages_sent_daily",
            "discordia-communications",
            resolved_settings.environment,
        ):
            yield
    finally:
        try:
            await _stop_runtime(application)
            logger.info("Communications stopped")
        finally:
            tracing = getattr(application.state, "tracing", None)
            if tracing is not None:
                # Last, so spans of the teardown itself are still exported.
                await asyncio.to_thread(tracing.shutdown)


class _DummyDeletionHandler:
    """Supply an inert channel-deletion boundary to clients that skip lifespan."""

    async def handle_channel_deletion(self, envelope: object) -> None:
        """Accept no external events in the pre-lifespan in-memory adapter."""

    async def handle_server_deletion(self, envelope: object) -> None:
        """Accept no external events in the pre-lifespan in-memory adapter."""


def _configure_default_adapters(application: FastAPI) -> None:
    """Install in-memory adapters for isolated clients before process startup."""
    manager = ConnectionManager(MemoryFanoutAdapter())
    manager.navigation = NavigationWatches(manager, DefaultChannelAccessVerifier())
    manager.settings = SettingsSubscriptions(manager, DefaultChannelAccessVerifier())
    manager.settings.bound = True
    application.state.connection_manager = manager
    application.state.fanout_adapter = manager.adapter
    application.state.revocation_consumer = MemoryRevocationConsumer(manager)
    feed = NotificationFeed(manager, DefaultChannelAccessVerifier())
    application.state.notification_feed = feed
    application.state.unread_consumer = MemoryUnreadConsumer(feed)
    application.state.event_consumer = MemoryEventConsumer(_DummyDeletionHandler())


async def private_responses(request, call_next):
    """Prevent caching of private history, internal decisions, and metric responses."""
    response = await call_next(request)
    if (
        request.url.path.startswith("/api/v1/messages/direct-conversations")
        or request.url.path.startswith("/api/v1/messages/attachments")
        or request.url.path.startswith("/internal/v1/")
        or request.url.path.endswith(("/metrics", "/activity", "/server-metrics-access-decisions"))
    ):
        response.headers["Cache-Control"] = "no-store"
    return response


def create_app(settings: Settings | None = None) -> FastAPI:
    """Build the FastAPI application without connecting during module import.

    The lazy MongoDB client and RabbitMQ publisher are created when the application
    lifespan starts and closed when it ends. An explicit settings object may be
    supplied by tests or alternate process entrypoints.
    """

    @asynccontextmanager
    async def lifespan(application: FastAPI) -> AsyncIterator[None]:
        """Tie HTTP acceptance to the complete process resource lifecycle."""
        async with _application_lifespan(application, settings):
            yield

    application = FastAPI(
        title="Discordia Communications",
        version="0.1.0",
        lifespan=lifespan,
    )

    application.middleware("http")(private_responses)

    _configure_default_adapters(application)
    application.add_middleware(
        GatewayServiceAuthMiddleware,
        settings=settings.gateway if settings is not None else GatewayIngressSettings(),
        protected_prefixes=("/api/v1/", "/ws"),
    )
    application.add_middleware(
        InternalServiceAuthMiddleware,
        settings=settings.internal_service if settings is not None else None,
    )
    # Added last so it wraps the authentication middlewares: a rejected request
    # is logged with its request id and still receives the response header.
    application.add_middleware(RequestIdMiddleware)
    application.add_exception_handler(RequestValidationError, validation_error_handler)
    application.add_exception_handler(ChannelStreamFencedError, channel_stream_fenced_handler)
    application.add_exception_handler(MessageValidationError, message_validation_handler)
    application.include_router(health_router)
    application.include_router(metrics_router)
    application.include_router(server_metrics_router)
    application.include_router(staff_server_metrics_router)
    application.include_router(direct_router)
    application.include_router(attachments_router)
    application.include_router(messages_router)
    application.include_router(internal_messages_router)
    application.include_router(realtime_router)
    application.state.tracing = configure_tracing(application)

    return application
