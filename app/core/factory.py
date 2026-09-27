"""Construct the Communications application and own its process resources."""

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
from app.db.client import create_mongo_client
from app.integrations.channel_access import (
    ChannelAccessVerifier,
    DefaultChannelAccessVerifier,
    HttpServersChannelAccessVerifier,
    set_channel_access_verifier,
)
from app.integrations.fanout import RabbitMQFanoutAdapter
from app.integrations.rabbitmq import (
    EventPublisher,
    MemoryEventConsumer,
    MemoryEventPublisher,
    MemoryRevocationConsumer,
    RabbitMQEventConsumer,
    RabbitMQEventPublisher,
    RabbitMQRevocationConsumer,
)
from app.modules.messages.deletion import ChannelDeletionHandler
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
from app.modules.messages.outbox import OutboxProcessor
from app.modules.messages.repository import MessageRepository
from app.modules.messages.router import router as messages_router
from app.modules.realtime.adapter import FanoutAdapter, MemoryFanoutAdapter
from app.modules.realtime.manager import ConnectionManager
from app.modules.realtime.router import router as realtime_router
from app.modules.realtime.voice import VoiceRooms


def create_app(settings: Settings | None = None) -> FastAPI:
    """Build the FastAPI application without connecting during module import.

    The lazy MongoDB client and RabbitMQ publisher are created when the application
    lifespan starts and closed when it ends. An explicit settings object may be
    supplied by tests or alternate process entrypoints.
    """

    @asynccontextmanager
    async def lifespan(application: FastAPI) -> AsyncIterator[None]:
        """Own startup ordering and teardown for every external boundary.

        MongoDB, HTTP authorization, durable event publication, realtime fan-out, and
        revocation consumption have separate resources even when they share a provider.
        Startup occurs inside ``try`` so partial initialization still reaches cleanup.
        Shutdown reverses active work before closing adapters: revocation callbacks and
        socket listeners stop before broker connections, and database resources close
        last after background publication has ended.
        """
        resolved_settings = settings or Settings()
        client = create_mongo_client(resolved_settings.mongodb)

        database = client.get_database(
            resolved_settings.mongodb.name,
            read_preference=ReadPreference.PRIMARY,
            read_concern=ReadConcern("majority"),
            write_concern=WriteConcern("majority"),
        )
        application.state.settings = resolved_settings
        application.state.mongo_client = client
        application.state.mongo_database = database

        verifier: ChannelAccessVerifier
        http_client = httpx.AsyncClient()
        if resolved_settings.servers.base_url:
            verifier = HttpServersChannelAccessVerifier(
                resolved_settings.servers,
                client=http_client,
            )
        else:
            verifier = DefaultChannelAccessVerifier()
        set_channel_access_verifier(verifier)
        application.state.channel_access_verifier = verifier
        application.state.http_client = http_client

        publisher: EventPublisher
        if resolved_settings.rabbitmq is not None:
            publisher = RabbitMQEventPublisher(resolved_settings.rabbitmq)
        else:
            publisher = MemoryEventPublisher()

        outbox_processor = OutboxProcessor(
            database=database,
            publisher=publisher,
            events_exchange=(
                resolved_settings.rabbitmq.events_exchange
                if resolved_settings.rabbitmq is not None
                else "discordia.events"
            ),
            poll_interval_seconds=resolved_settings.outbox.poll_interval_seconds,
            lease_duration_seconds=resolved_settings.outbox.lease_duration_seconds,
            batch_size=resolved_settings.outbox.batch_size,
            max_attempts=resolved_settings.outbox.max_attempts,
        )
        application.state.event_publisher = publisher
        application.state.outbox_processor = outbox_processor

        repository = MessageRepository(database=database, client=client)
        application.state.message_repository = repository

        fanout_adapter: FanoutAdapter
        if resolved_settings.rabbitmq is not None:
            fanout_adapter = RabbitMQFanoutAdapter(resolved_settings.rabbitmq)
        else:
            fanout_adapter = MemoryFanoutAdapter()
        connection_manager = ConnectionManager(fanout_adapter, repository=repository)
        voice_adapter = (
            RabbitMQFanoutAdapter(resolved_settings.rabbitmq, topic_prefix="voice")
            if resolved_settings.rabbitmq is not None
            else MemoryFanoutAdapter()
        )
        connection_manager.voice = VoiceRooms(voice_adapter, verifier, connection_manager)
        application.state.voice_adapter = voice_adapter
        application.state.fanout_adapter = fanout_adapter
        application.state.connection_manager = connection_manager
        revocation_consumer: RabbitMQRevocationConsumer | MemoryRevocationConsumer
        if resolved_settings.rabbitmq is not None:
            revocation_consumer = RabbitMQRevocationConsumer(
                resolved_settings.rabbitmq,
                handler=connection_manager,
            )
        else:
            revocation_consumer = MemoryRevocationConsumer(
                handler=connection_manager,
            )
        application.state.revocation_consumer = revocation_consumer

        channel_deletion_handler = ChannelDeletionHandler(repository)
        application.state.channel_deletion_handler = channel_deletion_handler

        event_consumer: RabbitMQEventConsumer | MemoryEventConsumer
        if resolved_settings.rabbitmq is not None:
            event_consumer = RabbitMQEventConsumer(
                resolved_settings.rabbitmq,
                handler=channel_deletion_handler,
            )
        else:
            event_consumer = MemoryEventConsumer(
                handler=channel_deletion_handler,
            )
        application.state.event_consumer = event_consumer

        try:
            outbox_processor.start()
            await fanout_adapter.start()
            await connection_manager.voice.start()
            await revocation_consumer.start()
            await event_consumer.start()
            yield
        finally:
            await event_consumer.stop()
            await revocation_consumer.stop()
            await connection_manager.close()
            await fanout_adapter.close()
            await outbox_processor.stop()
            await publisher.close()
            await http_client.aclose()
            await client.close()

    application = FastAPI(
        title="Discordia Communications",
        version="0.1.0",
        lifespan=lifespan,
    )
    # Starlette permits test clients that do not enter the lifespan context. Keep
    # those isolated transport tests process-local; a running application replaces
    # this manager with its configured adapter before it accepts real traffic.
    dummy_manager = ConnectionManager(MemoryFanoutAdapter())
    application.state.connection_manager = dummy_manager
    application.state.fanout_adapter = dummy_manager.adapter
    application.state.revocation_consumer = MemoryRevocationConsumer(dummy_manager)

    class _DummyDeletionHandler:
        async def handle_channel_deletion(self, envelope: object) -> None:
            pass

    application.state.event_consumer = MemoryEventConsumer(_DummyDeletionHandler())
    application.add_middleware(
        GatewayServiceAuthMiddleware,
        settings=settings.gateway if settings is not None else GatewayIngressSettings(),
        protected_prefixes=("/api/v1/", "/ws"),
    )
    application.add_middleware(
        InternalServiceAuthMiddleware,
        settings=settings.internal_service if settings is not None else None,
    )
    application.add_exception_handler(RequestValidationError, validation_error_handler)
    application.add_exception_handler(ChannelStreamFencedError, channel_stream_fenced_handler)
    application.add_exception_handler(MessageValidationError, message_validation_handler)
    application.include_router(health_router)
    application.include_router(messages_router)
    application.include_router(internal_messages_router)
    application.include_router(realtime_router)

    return application
