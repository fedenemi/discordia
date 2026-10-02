"""Test-only sockets and HTTP authority for the DIS-270 API handoff.

API handoff for Implementation (no production declarations or behavior added):

* notification_schemas.parse_notification_control(raw: bytes, *, direction: str)
  -> dict and parse_unread_event(raw: bytes, *, routing_key: str) -> dict preserve
  wire strings and raise ValueError for malformed or over-limit input. Direction
  is 'client' or 'server'; the latter validates Communications' outbound controls.
* channel_access.HttpServersChannelAccessVerifier.get_channel_decision(user_id,
  channel_id, server_id=None) -> ChannelAccessDecisionResponse | None and
  get_server_visibility(user_id, server_id) -> ChannelVisibilityResponse | None
  return None only for confirmed denial; provider failures raise
  ChannelAccessUnavailable. Visibility aggregates complete consistent pages into
  text_channel_ids: list[UUID], retaining server_id: UUID, membership_id: UUID,
  access_version: int and next_cursor: str | None (None after aggregation).
  ChannelVisibilityResponse is the corresponding integrations.schemas DTO;
  ChannelAccessDecisionResponse retains text_channel: bool and the same identity
  fields. Successful allowed values are True; denied results use None.
  Existing boolean messaging methods keep their existing signatures.
* notification_feed.NotificationFeed(manager, access_verifier) owns start(),
  close(), disconnect(socket), handle_control(socket, raw: bytes) -> bool,
  handle_event(event: dict),
  handle_checkpoint(event: dict), recover(event: dict | None, *, reason: str),
  queue_reset(), all async. consumer.is_ready() gates admission. The real unread
  consumer registers itself as feed.consumer; factory attaches the feed as
  manager.notification_feed so existing disconnect/revocation/shutdown own it.
  Identity comes from manager.connect, never notification frame fields.
  handle_control returns True to continue receiving frames, False when the
  socket must stop; transport test doubles must preserve that return contract.
* notification_delivery.NotificationDelivery(socket, subscription_id: UUID,
  server_ids: set[UUID], *, write_lock: asyncio.Lock) owns async start(), close(),
  invalidate(server_id: UUID), revoke(server_id: UUID), recover(server_ids:
  set[UUID] | None, *, reason: str), checkpoint(event: dict), ack(control: dict).
  subscription_id retains the UUID passed to the constructor.
  None selects all active scopes. Invalid ahead-counter ACKs raise ValueError.
  The write_lock is the existing socket ordering boundary shared with chat.
* integrations.unread.RabbitMQUnreadConsumer(settings: RabbitMQSettings, feed)
  owns async start(), stop(), is_ready() -> bool; queue_name: str identifies its
  process-specific exclusive queue. Its existing-adapter-style _on_message
  callback and _channel/_consumer_tag follow the existing adapters' broker
  boundary, not a new production testing hook.
  DLQ name: discordia.communications.unread.v1.failed (durable, 7-day TTL).
* Factory publishes application.state.notification_feed and unread_consumer;
  /readyz checks consumer.is_ready without requiring a source checkpoint.

All asynchronous calls return None unless a result is specified. Tests control
httpx.MockTransport, socket I/O and the asyncio loop clock, never a production
UUID factory or a clock injected solely for tests. Wire fields follow the pinned
DIS-272 manifest. These helpers implement no unread or authorization algorithm.
"""

import asyncio
import json
from copy import deepcopy
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import httpx

from app.core.config import ServersSettings
from app.integrations.channel_access import HttpServersChannelAccessVerifier
from app.modules.realtime.adapter import MemoryFanoutAdapter
from app.modules.realtime.manager import ConnectionManager

FIXTURES = Path(__file__).parent / "fixtures" / "unread-v1"
SERVER = UUID("10000000-0000-4000-8000-000000000001")
CHANNEL = UUID("11000000-0000-4000-8000-000000000001")
USER = UUID("12000000-0000-4000-8000-000000000001")
OTHER_USER = UUID("12000000-0000-4000-8000-000000000002")
MEMBERSHIP = UUID("13000000-0000-4000-8000-000000000001")


def fixture_json(name):
    return json.loads((FIXTURES / name).read_bytes())


def wire(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()


def command(server_ids=None, *, generation="1", request_id=None, kind="subscribe"):
    return {
        "type": f"notification.{kind}.v1",
        "request_id": str(request_id or uuid4()),
        "generation": generation,
        "server_ids": [str(value) for value in (server_ids or [SERVER])],
    }


def changed(name="channel-activity", *, revision="1", **updates):
    event = deepcopy(fixture_json(f"valid/internal-{name}.json"))
    event["payload"]["scope_revision"] = revision
    event["payload"].update({key: str(value) for key, value in updates.items()})
    return event


def checkpoint(*, sequence="18", caught_up=True, epoch=None):
    event = fixture_json("valid/internal-checkpoint.json")
    event["payload"].update(heartbeat_seq=sequence, caught_up=caught_up)
    if epoch is not None:
        event["payload"]["publisher_epoch"] = str(epoch)
    return event


async def settle():
    for _ in range(20):
        await asyncio.sleep(0)


class Socket:
    """Record frames and block/fail I/O without simulating feed behavior."""

    def __init__(self):
        self.frames = []
        self.incoming = asyncio.Queue()
        self.closed = []
        self.write_gate = asyncio.Event()
        self.write_gate.set()
        self.write_error = None
        self.writing = False
        self.write_started = asyncio.Event()

    async def send_json(self, value):
        assert not self.writing, "chat and notification writes must share one socket lock"
        self.writing = True
        self.write_started.set()
        try:
            await self.write_gate.wait()
            if self.write_error:
                raise self.write_error
            frame = deepcopy(value)
            self.frames.append(frame)
            self.incoming.put_nowait(frame)
        finally:
            self.writing = False

    async def send_text(self, value):
        await self.send_json(json.loads(value))

    async def close(self, code=1000, reason=None):
        self.closed.append(code)
        self.write_gate.set()

    async def receive(self, kind=None):
        async with asyncio.timeout(5):
            while True:
                value = await self.incoming.get()
                if kind is None or value["type"] == f"notification.{kind}.v1":
                    return value

    def of_type(self, kind):
        return [f for f in self.frames if f["type"] == f"notification.{kind}.v1"]


class ServersHTTP:
    """Speak the existing Servers HTTP contract, with explicit denial and failure."""

    def __init__(self):
        self.denied = set()
        self.unavailable = set()
        self.hidden_channels = set()
        self.memberships = {}
        self.channels = {}
        self.calls = []
        self.gate = asyncio.Event()
        self.gate.set()
        self.visibility_gate = asyncio.Event()
        self.visibility_gate.set()
        self.called = asyncio.Event()
        self.responses = []
        self.active = 0
        self.max_active = 0
        self.client = httpx.AsyncClient(transport=httpx.MockTransport(self.respond))
        self.verifier = HttpServersChannelAccessVerifier(
            ServersSettings(
                base_url="http://servers.test",
                service_credential="isolated-test-credential",
            ),
            client=self.client,
        )

    async def respond(self, request):
        assert request.url.path == "/internal/v1/channel-access-decisions"
        assert request.headers["X-Service-Authorization"] == "isolated-test-credential"
        body = json.loads(request.content)
        self.calls.append(body)
        self.called.set()
        self.active += 1
        self.max_active = max(self.max_active, self.active)
        try:
            await self.gate.wait()
            if "limit" in body:
                await self.visibility_gate.wait()
            user = body["user_id"]
            server = body.get("server_id", str(SERVER))
            if (user, server) in self.unavailable:
                raise httpx.ReadTimeout("private provider detail", request=request)
            if (user, server) in self.denied or body.get("channel_id") in self.hidden_channels:
                return httpx.Response(404, json={"allowed": False})
            if self.responses:
                return self.responses.pop(0)
            common = {
                "allowed": True,
                "server_id": server,
                "membership_id": str(self.memberships.get((user, server), MEMBERSHIP)),
                "access_version": 1,
            }
            if "channel_id" in body:
                return httpx.Response(200, json={**common, "text_channel": True})
            assert body["limit"] == 100
            assert "permission" not in body and "channel_id" not in body
            return httpx.Response(
                200,
                json={
                    **common,
                    "text_channel_ids": [
                        str(c) for c in self.channels.get((user, server), [CHANNEL])
                    ],
                    "next_cursor": None,
                },
            )
        finally:
            self.active -= 1


class Harness:
    def __init__(self, feed_class):
        self.authority = ServersHTTP()
        self.manager = ConnectionManager(MemoryFanoutAdapter())
        self.feed = feed_class(self.manager, self.authority.verifier)
        self.feed.consumer = SimpleNamespace(is_ready=AsyncMock(return_value=True))
        self.manager.notification_feed = self.feed

    def socket(self, user=USER, session=None):
        socket = Socket()
        self.manager.connect(socket, user, session or uuid4())
        return socket

    async def subscribe(self, socket, server_ids=None, **kwargs):
        await self.feed.handle_control(socket, wire(command(server_ids, **kwargs)))
        return await socket.receive("ready")

    async def close(self):
        await self.feed.close()
        await self.manager.close()
        await self.authority.client.aclose()


class LoopClock:
    """Advance standard asyncio deadlines without adding production clock APIs."""

    def __init__(self, monkeypatch):
        loop = asyncio.get_running_loop()
        self.original = loop.time
        self.offset = 0
        monkeypatch.setattr(loop, "time", lambda: self.original() + self.offset)

    async def advance(self, seconds):
        self.offset += seconds
        await settle()
