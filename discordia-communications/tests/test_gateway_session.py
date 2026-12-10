"""Session-socket relay: audiences are resolved at delivery and no change is lost silently."""

import asyncio
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import httpx
import pytest

from app.core.config import ServersSettings
from app.integrations.live_audience import HttpLiveAudience, LiveAudienceUnavailable, ServerScope
from app.integrations.live_events import MEMBERSHIP_EVENT, RabbitMQLiveEventConsumer
from app.modules.realtime.adapter import MemoryFanoutAdapter
from app.modules.realtime.gateway_session import MAX_EVENT_BYTES, GatewaySessions
from app.modules.realtime.manager import ConnectionManager

IDENTIFY = {"type": "gateway.identify.v1"}
RESYNC_ALL = {"type": "gateway.resync.v1", "all": True}
ROLE = {"role": {"name": "Mods"}}


class Harness:
    def __init__(self):
        self.server = uuid4()
        self.audience = SimpleNamespace(scopes=AsyncMock(), allowed=AsyncMock())
        self.manager = ConnectionManager(MemoryFanoutAdapter())
        self.gateway = GatewaySessions(self.manager, self.audience)
        self.gateway.bound = True
        self.manager.gateway = self.gateway

    def socket(self, *, staff=False):
        socket = AsyncMock()
        socket.headers = {"x-discordia-is-staff": "true" if staff else "false"}
        user = uuid4()
        self.manager.connect(socket, user, uuid4())
        return socket, user

    async def member(self, *, staff=False, servers=None):
        socket, user = self.socket(staff=staff)
        scopes = [
            ServerScope(s, uuid4(), "7") for s in ([self.server] if servers is None else servers)
        ]
        self.audience.scopes.return_value = scopes
        await self.gateway.command(socket, IDENTIFY)
        return socket, user

    def event(self, audience, data=ROLE, *, server=True, seq="8"):
        payload = {"audience": audience, "event": "server.role.created", "data": data}
        if server:
            payload |= {"server_id": str(self.server), "seq": seq}
        return json.dumps(
            {"id": str(uuid4()), "type": "servers.live_dispatch.v1", "payload": payload}
        ).encode()


def frames(socket):
    return [call.args[0] for call in socket.send_json.await_args_list]


async def test_identify_announces_scopes_and_members_receive_the_owner_payload_unchanged():
    h = Harness()
    member, _ = await h.member(staff=True)
    membership = h.audience.scopes.return_value[0].membership_id
    outsider, _ = await h.member(servers=[])
    assert frames(member) == [
        {
            "type": "gateway.ready.v1",
            "servers": [
                {"server_id": str(h.server), "membership_id": str(membership), "live_seq": "7"}
            ],
            "staff": True,
            "heartbeat_seconds": 30,
        }
    ]
    assert frames(outsider) == [
        {"type": "gateway.ready.v1", "servers": [], "staff": False, "heartbeat_seconds": 30}
    ]
    await h.gateway.deliver(h.event({"kind": "server_members"}))
    assert frames(member)[-1] == {
        "type": "gateway.dispatch.v1",
        "event": "server.role.created",
        "data": {"role": {"name": "Mods"}},
        "server_id": str(h.server),
        "seq": "8",
    }
    assert len(frames(outsider)) == 1
    h.audience.allowed.assert_not_awaited()


async def test_restricted_payload_reaches_only_members_servers_allows_now():
    h = Harness()
    moderator, moderator_id = await h.member()
    plain, plain_id = await h.member()
    h.audience.allowed.return_value = {moderator_id}
    await h.gateway.deliver(h.event({"kind": "server_permission", "permission": "ban_members"}))
    assert frames(moderator)[-1]["type"] == "gateway.dispatch.v1"
    assert len(frames(plain)) == 1
    h.audience.allowed.assert_awaited_once_with(
        h.server, {moderator_id, plain_id}, permission="ban_members"
    )
    channel = uuid4()
    h.audience.allowed.return_value = {plain_id}
    await h.gateway.deliver(h.event({"kind": "channel_viewers", "channel_id": str(channel)}))
    assert frames(plain)[-1]["type"] == "gateway.dispatch.v1" and len(frames(moderator)) == 2
    assert h.audience.allowed.await_args.kwargs == {"channel_id": channel}


async def test_unanswered_authorization_sends_a_resync_and_never_the_payload():
    h = Harness()
    member, _ = await h.member()
    h.audience.allowed.side_effect = LiveAudienceUnavailable("test-only")
    await h.gateway.deliver(h.event({"kind": "server_permission", "permission": "ban_members"}))
    assert frames(member)[-1] == {"type": "gateway.resync.v1", "server_id": str(h.server)}


async def test_user_staff_and_everyone_audiences_select_without_asking_servers():
    h = Harness()
    staff, _ = await h.member(staff=True, servers=[])
    user, user_id = await h.member(servers=[])
    other, _ = await h.member(servers=[])
    await h.gateway.deliver(h.event({"kind": "users", "user_ids": [str(user_id)]}, server=False))
    await h.gateway.deliver(h.event({"kind": "staff"}, server=False))
    await h.gateway.deliver(h.event({"kind": "everyone"}, server=False))
    assert [len(frames(s)) for s in (staff, user, other)] == [3, 3, 2]
    assert "server_id" not in frames(other)[-1] and "seq" not in frames(other)[-1]
    h.audience.allowed.assert_not_awaited()


async def test_event_during_identify_is_recovered_by_a_resync_after_ready():
    h = Harness()
    socket, _ = h.socket()
    entered, release = asyncio.Event(), asyncio.Event()

    async def slow(_user):
        entered.set()
        await release.wait()
        return [ServerScope(h.server, uuid4(), "7")]

    h.audience.scopes.side_effect = slow
    identify = asyncio.create_task(h.gateway.command(socket, IDENTIFY))
    await entered.wait()
    await h.gateway.deliver(h.event({"kind": "server_members"}))
    assert frames(socket) == []
    release.set()
    await identify
    assert [frame["type"] for frame in frames(socket)] == ["gateway.ready.v1", "gateway.resync.v1"]
    assert frames(socket)[-1] == RESYNC_ALL


@pytest.mark.parametrize(
    "body",
    [
        b"not json",
        b"x" * (MAX_EVENT_BYTES + 1),
        json.dumps(
            {"payload": {"audience": {"kind": "user_observers"}, "event": "a.b", "data": {}}}
        ).encode(),
        json.dumps(
            {"payload": {"audience": {"kind": "server_members"}, "event": "a.b", "data": {}}}
        ).encode(),
    ],
)
async def test_unusable_events_become_a_resync_instead_of_being_dropped(body):
    h = Harness()
    member, _ = await h.member()
    await h.gateway.deliver(body)
    assert frames(member)[-1] == RESYNC_ALL


async def test_owner_null_data_is_delivered_as_a_scoped_resync():
    h = Harness()
    member, _ = await h.member()
    await h.gateway.deliver(h.event({"kind": "server_members"}, data=None))
    assert frames(member)[-1] == {"type": "gateway.resync.v1", "server_id": str(h.server)}


async def test_membership_events_add_and_retire_only_the_matching_incarnation():
    h = Harness()
    member, user = await h.member(servers=[])
    membership = uuid4()

    def change(present, membership_id=membership):
        return json.dumps(
            {
                "payload": {
                    "server_id": str(h.server),
                    "user_id": str(user),
                    "membership_id": str(membership_id),
                    "present": present,
                }
            }
        ).encode()

    h.gateway.membership_changed(change(True))
    await h.gateway.deliver(h.event({"kind": "server_members"}))
    assert len(frames(member)) == 2
    h.gateway.membership_changed(change(False, uuid4()))
    await h.gateway.deliver(h.event({"kind": "server_members"}))
    assert len(frames(member)) == 3
    h.gateway.membership_changed(change(False))
    h.gateway.membership_changed(b"malformed")
    await h.gateway.deliver(h.event({"kind": "server_members"}))
    assert len(frames(member)) == 3


async def test_heartbeat_is_acknowledged_and_identity_claims_are_rejected():
    h = Harness()
    member, _ = await h.member()
    await h.gateway.command(member, {"type": "gateway.heartbeat.v1"})
    await h.gateway.command(member, IDENTIFY)
    await h.gateway.command(member, {"type": "gateway.identify.v1", "user_id": str(uuid4())})
    assert [frame.get("code", frame["type"]) for frame in frames(member)[1:]] == [
        "gateway.heartbeat_ack.v1",
        "validation_error",
        "validation_error",
    ]
    h.audience.scopes.assert_awaited_once()


async def test_unbound_or_unanswered_identify_fails_closed_and_closes_the_socket():
    h = Harness()
    h.gateway.bound = False
    refused, _ = h.socket()
    await h.gateway.command(refused, IDENTIFY)
    refused.close.assert_awaited_once_with(code=1013)
    h.gateway.bound = True
    h.audience.scopes.side_effect = LiveAudienceUnavailable("test-only")
    unanswered, _ = h.socket()
    await h.gateway.command(unanswered, IDENTIFY)
    assert frames(unanswered)[-1]["code"] == "delivery_unavailable"
    unanswered.close.assert_awaited_once_with(code=1013)
    assert h.gateway.sessions == {}


async def test_failed_write_and_queue_loss_close_sockets_so_clients_reconnect():
    h = Harness()
    broken, _ = await h.member()
    healthy, _ = await h.member()
    broken.send_json.side_effect = RuntimeError("test-only closed transport")
    await h.gateway.deliver(h.event({"kind": "server_members"}))
    broken.close.assert_awaited_once_with(code=1011)
    assert list(h.gateway.sessions) == [healthy]
    await h.gateway.queue_reset()
    healthy.close.assert_awaited_once_with(code=1012)
    assert h.gateway.sessions == {} and h.gateway.bound is False
    assert h.manager.connected_sockets() == []


async def test_disconnect_removes_the_session_through_the_manager():
    h = Harness()
    member, _ = await h.member()
    await h.manager.disconnect(member)
    await h.gateway.deliver(h.event({"kind": "server_members"}))
    assert len(frames(member)) == 1 and h.gateway.sessions == {}


async def test_consumer_routes_membership_and_always_acknowledges():
    sessions = Mock(
        deliver=AsyncMock(side_effect=RuntimeError("test-only")), resync_all=AsyncMock()
    )
    consumer = RabbitMQLiveEventConsumer(Mock(), sessions)
    membership = Mock(routing_key=MEMBERSHIP_EVENT, body=b"{}", ack=AsyncMock())
    live = Mock(routing_key="servers.live_dispatch.v1", body=b"{}", ack=AsyncMock())
    await consumer._on_message(membership)
    await consumer._on_message(live)
    sessions.membership_changed.assert_called_once_with(b"{}")
    sessions.resync_all.assert_awaited_once()
    membership.ack.assert_awaited_once()
    live.ack.assert_awaited_once()


def _client(handler):
    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


async def test_http_audience_sends_only_the_service_credential_and_identifiers():
    server, user, stranger, membership = uuid4(), uuid4(), uuid4(), uuid4()
    seen = []

    def handler(request):
        seen.append((request.url.path, request.headers["X-Test-Auth"], json.loads(request.content)))
        if request.url.path.endswith("user-server-scopes"):
            return httpx.Response(
                200,
                json={
                    "servers": [
                        {
                            "server_id": str(server),
                            "membership_id": str(membership),
                            "live_seq": "3",
                        }
                    ]
                },
            )
        return httpx.Response(200, json={"allowed_user_ids": [str(user), str(stranger)]})

    settings = ServersSettings(
        base_url="http://servers.test/",
        service_auth_header="X-Test-Auth",
        service_credential="test-only",
    )
    async with _client(handler) as client:
        audience = HttpLiveAudience(settings, client)
        assert await audience.scopes(user) == [ServerScope(server, membership, "3")]
        # A user Servers names but who was not a candidate is never admitted.
        assert await audience.allowed(server, {user}, permission="ban_members") == {user}
    assert seen == [
        ("/internal/v1/user-server-scopes", "test-only", {"user_id": str(user)}),
        (
            "/internal/v1/server-audience-decisions",
            "test-only",
            {"server_id": str(server), "user_ids": [str(user)], "permission": "ban_members"},
        ),
    ]


@pytest.mark.parametrize(
    "response",
    [
        httpx.Response(503),
        httpx.Response(200, content=b"{"),
        httpx.Response(200, json={"servers": [{}]}),
    ],
)
async def test_http_audience_reports_every_failure_as_unavailable(response):
    settings = ServersSettings(base_url="http://servers.test", service_credential="test-only")
    async with _client(lambda _request: response) as client:
        with pytest.raises(LiveAudienceUnavailable):
            await HttpLiveAudience(settings, client).scopes(uuid4())
    async with _client(lambda _request: response) as client:
        with pytest.raises(LiveAudienceUnavailable):
            await HttpLiveAudience(ServersSettings(), client).scopes(uuid4())


def _mute(h, user):
    return h.event(
        {"kind": "server_members"},
        data={"user_id": str(user), "restricted": False},
    ).replace(b"server.role.created", b"server.member.mute_updated")


async def test_mute_event_rechecks_that_members_voice_authority_and_nothing_else():
    h = Harness()
    member, user = await h.member()
    h.manager.voice = SimpleNamespace(revalidate_user=AsyncMock())
    await h.gateway.deliver(h.event({"kind": "server_members"}))
    h.manager.voice.revalidate_user.assert_not_awaited()
    await h.gateway.deliver(_mute(h, user))
    h.manager.voice.revalidate_user.assert_awaited_once_with(user, h.server)
    # The client still receives the event unchanged.
    assert frames(member)[-1]["event"] == "server.member.mute_updated"


async def test_malformed_mute_data_or_a_failing_recheck_never_stops_the_relay():
    h = Harness()
    member, user = await h.member()
    h.manager.voice = SimpleNamespace(
        revalidate_user=AsyncMock(side_effect=RuntimeError("test-only"))
    )
    await h.gateway.deliver(_mute(h, user))
    await h.gateway.deliver(_mute(h, "not-a-uuid"))
    assert [frame["event"] for frame in frames(member)[1:]] == ["server.member.mute_updated"] * 2
    assert h.manager.voice.revalidate_user.await_count == 1
