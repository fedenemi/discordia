"""Verify request-id binding for HTTP, WebSocket sessions, broker messages and shared tasks."""

import asyncio
import io
import json
import logging
from collections.abc import Callable, Iterator
from contextlib import suppress
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.testclient import TestClient
from pydantic import SecretStr

from app.core.config import GatewayIngressSettings, RabbitMQSettings
from app.core.factory import create_app
from app.core.logs import JsonLogFormatter
from app.core.request_context import (
    RequestIdMiddleware,
    bound_request_id,
    current_request_id,
    request_id_headers,
    start_shared_task,
)
from app.integrations.fanout import RabbitMQFanoutAdapter
from app.integrations.live_events import RabbitMQLiveEventConsumer
from app.modules.messages.deps import get_message_service

RECEIVED = "kong-request-0001"
IDENTITY = {
    "X-Discordia-User-Id": "00000000-0000-0000-0000-000000000001",
    "X-Discordia-Session-Id": "00000000-0000-0000-0000-000000000002",
}


def _echo_app() -> FastAPI:
    """A minimal application that reports the id bound while it handles traffic."""
    application = FastAPI()
    application.add_middleware(RequestIdMiddleware)

    @application.get("/echo")
    async def echo() -> dict[str, str | None]:
        return {"request_id": current_request_id()}

    @application.websocket("/socket")
    async def socket(websocket: WebSocket) -> None:
        await websocket.accept()
        with suppress(WebSocketDisconnect):
            while True:
                await websocket.receive_text()
                await websocket.send_json({"request_id": current_request_id()})

    return application


def _broker() -> RabbitMQSettings:
    return RabbitMQSettings(host="broker.test", user="test", password=SecretStr("test-only"))


@pytest.fixture
def json_lines() -> Iterator[Callable[[], list[dict[str, object]]]]:
    """Format every record emitted during the test exactly as production does."""
    stream = io.StringIO()
    handler = logging.StreamHandler(stream)
    handler.setFormatter(JsonLogFormatter())
    root = logging.getLogger()
    level = root.level
    root.addHandler(handler)
    root.setLevel(logging.DEBUG)
    yield lambda: [json.loads(line) for line in stream.getvalue().splitlines()]
    root.removeHandler(handler)
    root.setLevel(level)


def test_received_id_is_bound_and_returned_in_the_response_header():
    response = TestClient(_echo_app()).get("/echo", headers={"X-Request-ID": RECEIVED})

    assert response.json() == {"request_id": RECEIVED}
    assert response.headers["X-Request-ID"] == RECEIVED


@pytest.mark.parametrize(
    "received",
    [None, "", "short", "has space 0001", "bad/chars-0001", "x" * 129, 'quote"0001\\'],
)
def test_missing_or_unusable_id_is_replaced_by_a_uuid4(received):
    headers = {} if received is None else {"X-Request-ID": received}

    response = TestClient(_echo_app()).get("/echo", headers=headers)

    generated = response.headers["X-Request-ID"]
    assert generated != received
    assert UUID(generated).version == 4
    assert response.json() == {"request_id": generated}


@pytest.mark.parametrize("kind", ["http", "websocket"])
@pytest.mark.parametrize("fails", [False, True])
async def test_binding_is_cleared_when_the_request_or_connection_ends(kind, fails):
    seen: list[str | None] = []

    async def inner(scope, receive, send) -> None:
        seen.append(current_request_id())
        if fails:
            raise RuntimeError("handler failed")

    scope = {"type": kind, "headers": [(b"x-request-id", RECEIVED.encode())]}
    with suppress(RuntimeError):
        await RequestIdMiddleware(inner)(scope, AsyncMock(), AsyncMock())

    assert seen == [RECEIVED]
    assert current_request_id() is None


async def test_lifespan_traffic_is_passed_through_without_an_id():
    seen: list[str | None] = []

    async def inner(scope, receive, send) -> None:
        seen.append(current_request_id())

    await RequestIdMiddleware(inner)({"type": "lifespan"}, AsyncMock(), AsyncMock())

    assert seen == [None]


def test_websocket_keeps_the_handshake_id_for_every_frame_of_each_connection():
    client = TestClient(_echo_app())

    with (
        client.websocket_connect("/socket", headers={"X-Request-ID": RECEIVED}) as first,
        client.websocket_connect("/socket", headers={"X-Request-ID": "kong-request-0002"}) as other,
    ):
        answers = []
        for _ in range(3):
            first.send_text("frame")
            answers.append(first.receive_json())
            other.send_text("frame")
            answers.append(other.receive_json())

    assert answers == [{"request_id": RECEIVED}, {"request_id": "kong-request-0002"}] * 3
    assert (b"x-request-id", RECEIVED.encode()) in first.extra_headers


def test_application_echoes_the_id_even_when_the_gateway_check_rejects(settings):
    protected = settings.model_copy(
        update={"gateway": GatewayIngressSettings(service_credential=SecretStr("test-only"))}
    )

    open_response = TestClient(create_app()).get("/livez", headers={"X-Request-ID": RECEIVED})
    rejected = TestClient(create_app(protected)).get(
        f"/api/v1/messages/channels/{uuid4()}", headers={"X-Request-ID": RECEIVED}
    )

    assert open_response.status_code == 200
    assert open_response.headers["X-Request-ID"] == RECEIVED
    assert rejected.status_code == 401
    assert rejected.headers["X-Request-ID"] == RECEIVED


def test_every_log_line_of_a_websocket_session_carries_the_handshake_id(json_lines):
    application = create_app()
    application.dependency_overrides[get_message_service] = lambda: object()

    with TestClient(application).websocket_connect(
        "/ws", headers={**IDENTITY, "X-Request-ID": RECEIVED}
    ) as socket:
        assert socket.receive_json() == {"type": "connected"}
        socket.send_json({"type": "not_a_command"})
        assert socket.receive_json()["code"] == "unknown_command"

    session = [line for line in json_lines() if line["logger"] == "app.modules.realtime.router"]
    assert [line["level"] for line in session] == ["INFO", "DEBUG", "INFO"]
    assert session[0]["message"] == (
        f"WebSocket opened for user {IDENTITY['X-Discordia-User-Id']}, "
        f"session {IDENTITY['X-Discordia-Session-Id']}"
    )
    assert session[1]["message"] == "WebSocket command not_a_command"
    assert session[2]["message"].startswith("WebSocket closed for user")
    assert {line["request_id"] for line in session} == {RECEIVED}


def test_outbound_header_exists_only_inside_a_request():
    assert request_id_headers() == {}
    with bound_request_id(RECEIVED):
        assert request_id_headers() == {"X-Request-ID": RECEIVED}


async def test_shared_tasks_do_not_inherit_the_creating_connections_id():
    async def observed() -> str | None:
        return current_request_id()

    with bound_request_id(RECEIVED):
        inherited = await asyncio.create_task(observed())
        shared = await start_shared_task(observed())

    assert inherited == RECEIVED
    assert shared is None


async def test_fanout_publish_carries_the_id_as_amqp_correlation_id_not_in_the_body():
    adapter = RabbitMQFanoutAdapter(_broker())
    adapter._connection = SimpleNamespace(is_closed=False)
    adapter._publish_exchange = AsyncMock()

    with bound_request_id(RECEIVED):
        await adapter.publish(uuid4(), '{"type":"message_created"}')
    await adapter.publish(uuid4(), '{"type":"message_created"}')

    inside, outside = (call.args[0] for call in adapter._publish_exchange.publish.await_args_list)
    assert inside.correlation_id == RECEIVED
    assert outside.correlation_id is None
    assert inside.body == outside.body == b'{"type":"message_created"}'


class _Deliveries:
    """Stand in for an aio-pika queue whose iterator yields scripted deliveries."""

    def __init__(self, *deliveries: SimpleNamespace) -> None:
        self._deliveries = deliveries

    def iterator(self) -> "_Deliveries":
        return self

    async def __aenter__(self) -> "_Deliveries":
        return self

    async def __aexit__(self, *_: object) -> None:
        return None

    async def __aiter__(self):
        for delivery in self._deliveries:
            yield delivery


def _delivery(correlation_id: object) -> SimpleNamespace:
    return SimpleNamespace(
        body=b"{}",
        routing_key="servers.live_dispatch.v1",
        correlation_id=correlation_id,
        ack=AsyncMock(),
    )


async def test_fanout_subscription_rebinds_the_listener_to_each_events_correlation_id():
    adapter = RabbitMQFanoutAdapter(_broker())
    channel_id = uuid4()
    queue = _Deliveries(_delivery(RECEIVED), _delivery(None), _delivery("not a sane id"))
    adapter._subscriptions[channel_id] = (SimpleNamespace(is_closed=True), queue)

    seen: list[str | None] = []
    with bound_request_id("stale-connection-id"):
        async for _body in adapter.subscribe(channel_id):
            seen.append(current_request_id())

    assert seen == [RECEIVED, None, None]


@pytest.mark.parametrize(
    ("correlation_id", "bound"),
    [(RECEIVED, RECEIVED), (None, None), ("not a sane id", None), (b"kong-request-0001", None)],
)
async def test_consumer_binds_a_usable_correlation_id_while_handling(correlation_id, bound):
    seen: list[str | None] = []

    class Sessions:
        async def deliver(self, body: bytes) -> None:
            seen.append(current_request_id())

    consumer = RabbitMQLiveEventConsumer(_broker(), Sessions())
    delivery = _delivery(correlation_id)

    await consumer._on_message(delivery)

    assert seen == [bound]
    assert current_request_id() is None
    delivery.ack.assert_awaited_once()
