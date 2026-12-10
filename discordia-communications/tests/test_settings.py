"""Exercise settings ordering, authorization, limits and resource retirement."""

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.integrations.channel_access import ChannelAccessUnavailable
from app.integrations.schemas import ServerNavigationAccessDecision, SettingsChangedEventEnvelope
from app.modules.realtime.adapter import MemoryFanoutAdapter
from app.modules.realtime.manager import ConnectionManager
from app.modules.realtime.settings import SettingsCommand, SettingsSubscriptions


@pytest.fixture
async def setup():
    server, user, session, membership = (uuid4() for _ in range(4))
    decision = ServerNavigationAccessDecision(
        allowed=True,
        server_id=str(server),
        membership_id=str(membership),
        access_version="1",
        settings_version="1",
    )
    verifier = SimpleNamespace(get_navigation_membership=AsyncMock(return_value=decision))
    manager = ConnectionManager(MemoryFanoutAdapter())
    socket = AsyncMock()
    manager.connect(socket, user, session)
    feed = SettingsSubscriptions(manager, verifier)
    manager.settings = feed
    feed.bound = True
    h = SimpleNamespace(
        server=server,
        decision=decision,
        verifier=verifier,
        manager=manager,
        socket=socket,
        feed=feed,
    )
    yield h
    await manager.close()


async def command(h, ids=None, *, unsubscribe=False):
    await h.feed.command(
        h.socket,
        {
            "type": f"server.settings.{'unsubscribe' if unsubscribe else 'subscribe'}.v1",
            "server_ids": [str(value) for value in (ids or [h.server])],
        },
    )


async def settled(h):
    await asyncio.gather(*list(h.feed._tasks), return_exceptions=True)


def frames(h):
    return [call.args[0] for call in h.socket.send_json.await_args_list]


@pytest.mark.parametrize(
    "value",
    [
        [],
        [1],
        [None],
        ["bad"],
        [str(uuid4()).upper()],
        [str(uuid4())] * 2,
        [str(uuid4()) for _ in range(101)],
    ],
)
def test_strict_batches(value):
    with pytest.raises(ValidationError):
        SettingsCommand(type="server.settings.subscribe.v1", server_ids=value)


@pytest.mark.parametrize(
    "revision", [None, 1, True, "0", "01", "-1", "1.0", " 1", "１", "9223372036854775808"]
)
def test_broker_revision_and_content_validation(revision):
    with pytest.raises(ValidationError):
        SettingsChangedEventEnvelope.model_validate(
            {
                "id": str(uuid4()),
                "type": "servers.settings_changed.v1",
                "occurred_at": "2026-10-20T10:00:00Z",
                "payload": {"server_id": str(uuid4()), "settings_version": revision},
            }
        )


@pytest.mark.parametrize("revision", ["1", "9007199254740993", "9223372036854775807"])
async def test_lossless_ready_and_invalidation(setup, revision):
    h = setup
    await command(h)
    await settled(h)
    h.verifier.get_navigation_membership.return_value = h.decision.model_copy(
        update={"settings_version": revision}
    )
    await h.feed.invalidate(h.server, int(revision))
    await h.feed.invalidate(h.server, int(revision))
    await h.feed.invalidate(h.server, 1)
    expected = 1 if revision == "1" else 2
    assert len(frames(h)) == expected
    assert frames(h)[-1]["settings_version"] == revision
    assert set(frames(h)[-1]) == {"type", "server_id", "settings_version"}


async def test_atomic_validation_additive_cap_and_pending_scopes(setup):
    h = setup
    hold = asyncio.Event()

    # An async side effect must remain pending without inventing authority.
    async def pending(*_):
        await hold.wait()
        return h.decision

    h.verifier.get_navigation_membership.side_effect = pending
    ids = [uuid4() for _ in range(500)]
    for offset in range(0, 500, 100):
        await command(h, ids[offset : offset + 100])
    assert len(h.feed.scopes[h.socket]) == 500
    await command(h, [ids[0], uuid4()])
    assert len(h.feed.scopes[h.socket]) == 500
    assert frames(h)[-1]["code"] == "validation_error"
    snapshot = dict(h.feed.scopes[h.socket])
    await h.feed.command(
        h.socket,
        {
            "type": "server.settings.subscribe.v1",
            "server_ids": [str(ids[0])],
            "user_id": str(uuid4()),
        },
    )
    assert h.feed.scopes[h.socket] == snapshot
    await command(h, [ids[0]], unsubscribe=True)
    assert len(h.feed.scopes[h.socket]) == 499
    await command(h, [uuid4()])
    assert len(h.feed.scopes[h.socket]) == 500


async def test_mixed_authority_and_idempotent_unsubscribe(setup):
    h = setup
    denied = uuid4()

    async def decision(_, server):
        return h.decision if server == h.server else None

    h.verifier.get_navigation_membership.side_effect = decision
    await command(h, [h.server, denied])
    await settled(h)
    assert {f["type"] for f in frames(h)} == {
        "server.settings.ready.v1",
        "server.settings.unavailable.v1",
    }
    assert set(h.feed.scopes[h.socket]) == {h.server}
    await command(h, [denied], unsubscribe=True)
    await command(h, [denied], unsubscribe=True)
    assert (
        frames(h)[-2:]
        == [{"type": "server.settings.unsubscribed.v1", "server_id": str(denied)}] * 2
    )
    await command(h)
    await settled(h)
    assert len(h.feed.scopes[h.socket]) == 1
    assert h.verifier.get_navigation_membership.await_count == 3


async def test_ready_precedes_highest_buffered_revision(setup):
    h = setup
    entered, release = asyncio.Event(), asyncio.Event()

    async def delayed(*_):
        entered.set()
        await release.wait()
        return h.decision

    h.verifier.get_navigation_membership.side_effect = delayed
    await command(h)
    await entered.wait()
    events = [asyncio.create_task(h.feed.invalidate(h.server, rev)) for rev in [2, 9, 3]]
    await asyncio.sleep(0)
    release.set()
    await asyncio.gather(*events)
    await settled(h)
    assert [(f["type"], f["settings_version"]) for f in frames(h)] == [
        ("server.settings.ready.v1", "1"),
        ("server.settings.invalidated.v1", "9"),
    ]


@pytest.mark.parametrize(
    "retire",
    [
        "unsubscribe",
        "disconnect",
        "session",
        "membership",
        "suspend",
        "delete",
        "queue",
        "shutdown",
    ],
)
async def test_late_admission_cannot_restore_retired_scope(setup, retire):
    h = setup
    entered, release = asyncio.Event(), asyncio.Event()

    async def stale(*_):
        entered.set()
        try:
            await release.wait()
        except asyncio.CancelledError:
            await release.wait()
        return h.decision

    h.verifier.get_navigation_membership.side_effect = stale
    await command(h)
    await entered.wait()
    if retire == "unsubscribe":
        await command(h, unsubscribe=True)
    elif retire == "disconnect":
        await h.manager.disconnect(h.socket)
    elif retire in {"session", "membership"}:
        user, session = h.manager.identity_for(h.socket)
        if retire == "session":
            await h.manager.handle_session_revocation(user, session)
        else:
            await h.manager.handle_membership_revocation(user)
    elif retire == "suspend":
        await h.manager.handle_server_access_changed(h.server, suspended=True, access_version=2)
    elif retire == "delete":
        await h.manager.handle_server_deletion(h.server, uuid4())
    elif retire == "queue":
        await h.feed.queue_reset()
    else:
        # Shutdown awaits owned tasks; release the deliberately cancellation-resistant provider.
        release.set()
        await h.manager.close()
    release.set()
    await settled(h)
    assert not h.feed.scopes
    assert not any(
        f["type"] in {"server.settings.ready.v1", "server.settings.invalidated.v1"}
        for f in frames(h)
    )


async def test_provider_failure_is_retryable_and_incarnation_denial_is_scoped(setup):
    h = setup
    await command(h)
    await settled(h)
    h.verifier.get_navigation_membership.side_effect = ChannelAccessUnavailable("private")
    with pytest.raises(ChannelAccessUnavailable):
        await h.feed.invalidate(h.server, 3)
    assert frames(h)[-1]["code"] == "delivery_unavailable"
    assert "private" not in str(frames(h))
    assert h.server in h.feed.scopes[h.socket]
    h.verifier.get_navigation_membership.side_effect = None
    await h.feed.invalidate(h.server, 2)
    assert frames(h)[-1]["settings_version"] == "3"
    h.verifier.get_navigation_membership.return_value = h.decision.model_copy(
        update={"membership_id": uuid4()}
    )
    await h.feed.invalidate(h.server, 4)
    assert frames(h)[-1] == {"type": "server.settings.unavailable.v1", "server_id": str(h.server)}
    assert h.manager.identity_for(h.socket) is not None


async def test_missing_provider_revision_is_temporary_failure(setup):
    h = setup
    h.verifier.get_navigation_membership.return_value = h.decision.model_copy(
        update={"settings_version": None}
    )
    await command(h)
    await settled(h)
    assert frames(h)[-1]["code"] == "delivery_unavailable"
    assert not h.feed.scopes


async def test_eight_process_slots_and_other_sockets_share_budget(setup):
    h = setup
    active = peak = 0
    entered, release = asyncio.Event(), asyncio.Event()

    async def blocked(_, server):
        nonlocal active, peak
        active += 1
        peak = max(peak, active)
        if active == 8:
            entered.set()
        try:
            await release.wait()
            return h.decision.model_copy(update={"server_id": server})
        finally:
            active -= 1

    h.verifier.get_navigation_membership.side_effect = blocked
    await command(h, [uuid4() for _ in range(30)])
    second = AsyncMock()
    h.manager.connect(second, uuid4(), uuid4())
    await h.feed.command(
        second,
        {
            "type": "server.settings.subscribe.v1",
            "server_ids": [str(uuid4()) for _ in range(30)],
        },
    )
    await asyncio.wait_for(entered.wait(), 1)
    assert peak == 8
    release.set()
    await settled(h)
    assert peak == 8 and len(frames(h)) == 30
    assert second.send_json.await_count == 30


async def test_stalled_writer_closes_and_cleans_whole_socket(setup, monkeypatch):
    h = setup
    real_timeout = asyncio.timeout
    monkeypatch.setattr(
        "app.modules.realtime.settings.asyncio.timeout", lambda _: real_timeout(0.02)
    )

    async def stalled(*_):
        await asyncio.Event().wait()

    h.socket.send_json.side_effect = stalled
    await command(h)
    await settled(h)
    h.socket.close.assert_awaited_once_with(code=1011)
    assert not h.feed.scopes and h.manager.identity_for(h.socket) is None


async def test_unsubscribe_while_waiting_for_shared_writer_drops_late_notice(setup):
    h = setup
    await command(h)
    await settled(h)
    lock = h.manager.write_lock_for(h.socket)
    await lock.acquire()
    delivery = asyncio.create_task(h.feed.invalidate(h.server, 2))
    await asyncio.sleep(0)
    h.feed.disconnect(h.socket)
    lock.release()
    await delivery
    assert len(frames(h)) == 1


def test_socket_reader_accepts_unsubscribe_during_slow_admission(settings):
    """The actual reader keeps processing controls while its provider is pending."""
    from fastapi.testclient import TestClient

    from app.core.factory import create_app
    from app.modules.messages.deps import get_message_service

    application = create_app(settings)
    application.dependency_overrides[get_message_service] = lambda: object()
    feed = application.state.connection_manager.settings

    async def slow(*_):
        await asyncio.Event().wait()

    feed.verifier = SimpleNamespace(get_navigation_membership=AsyncMock(side_effect=slow))
    server = str(uuid4())
    with TestClient(application).websocket_connect(
        "/ws",
        headers={
            "X-Discordia-User-Id": str(uuid4()),
            "X-Discordia-Session-Id": str(uuid4()),
        },
    ) as socket:
        assert socket.receive_json() == {"type": "connected"}
        socket.send_json({"type": "server.settings.subscribe.v1", "server_ids": [server]})
        socket.send_json({"type": "server.settings.unsubscribe.v1", "server_ids": [server]})
        assert socket.receive_json() == {
            "type": "server.settings.unsubscribed.v1",
            "server_id": server,
        }
    assert not feed.scopes


async def test_settings_revision_cannot_clear_a_newer_access_fence(setup):
    h = setup
    await h.manager.handle_server_access_changed(h.server, suspended=True, access_version=2)
    h.verifier.get_navigation_membership.return_value = h.decision.model_copy(
        update={"settings_version": "9223372036854775807"}
    )
    await command(h)
    await settled(h)
    assert frames(h)[-1]["type"] == "server.settings.unavailable.v1"
    assert h.manager.server_is_suspended(h.server)
    h.verifier.get_navigation_membership.return_value = h.decision.model_copy(
        update={"access_version": "3", "settings_version": "2"}
    )
    await command(h)
    await settled(h)
    assert frames(h)[-1]["type"] == "server.settings.ready.v1"
    assert not h.manager.server_is_suspended(h.server)


async def test_deletion_keeps_other_settings_and_navigation_scopes(setup):
    from app.modules.realtime.navigation import NavigationWatches

    h = setup
    other = uuid4()

    async def decision(_, server):
        return h.decision.model_copy(update={"server_id": server})

    h.verifier.get_navigation_membership.side_effect = decision
    h.manager.navigation = NavigationWatches(h.manager, h.verifier)
    await h.manager.navigation.command(
        h.socket,
        {
            "type": "server.navigation.subscribe.v1",
            "server_id": str(other),
        },
    )
    await command(h, [h.server, other])
    await settled(h)
    await h.manager.handle_server_deletion(h.server, uuid4())
    assert set(h.feed.scopes[h.socket]) == {other}
    assert h.manager.navigation.watches[h.socket].server_id == other
    assert h.manager.identity_for(h.socket) is not None
