"""T2 / AC1-3, AC5-6: current HTTP authority and independent socket scopes."""

import asyncio
from uuid import uuid4

import httpx
import pytest

from app.modules.realtime.notification_feed import NotificationFeed
from tests.unread_support import (
    CHANNEL,
    MEMBERSHIP,
    OTHER_USER,
    SERVER,
    USER,
    Harness,
    LoopClock,
    changed,
    command,
    fixture_json,
    settle,
    wire,
)


@pytest.fixture
async def harness():
    value = Harness(NotificationFeed)
    await value.feed.start()
    try:
        yield value
    finally:
        await value.close()


async def test_ready_requires_broker_binding_and_current_authorization(harness):
    socket = harness.socket()
    harness.feed.consumer.is_ready.return_value = False
    await harness.feed.handle_control(socket, wire(command()))
    error = await socket.receive("error")
    assert error["code"] == "feed_unavailable" and error["retryable"] is True
    assert not socket.of_type("ready")
    assert not harness.authority.calls

    harness.feed.consumer.is_ready.return_value = True
    harness.authority.gate.clear()
    admission = asyncio.create_task(harness.feed.handle_control(socket, wire(command())))
    try:
        await harness.authority.called.wait()
        assert not socket.of_type("ready")
        event = asyncio.create_task(harness.feed.handle_event(changed()))
        await settle()
        assert not socket.of_type("invalidate")
        harness.authority.gate.set()
        await admission
        await event
        ready = await socket.receive("ready")
        invalidation = await socket.receive("invalidate")
        assert socket.frames.index(ready) < socket.frames.index(invalidation)
        assert ready["subscription_id"] == invalidation["subscription_id"]
        assert invalidation["delivery_seq"] == "1"
    finally:
        harness.authority.gate.set()
        await asyncio.gather(admission, return_exceptions=True)


async def test_notification_scopes_survive_selected_chat_channel_changes(harness):
    socket = harness.socket()
    ready = await harness.subscribe(socket)
    selected, replacement = uuid4(), uuid4()
    await harness.manager.subscribe(socket, selected)
    await harness.manager.unsubscribe(socket, selected)
    await harness.manager.subscribe(socket, replacement)
    await harness.feed.handle_event(changed())
    frame = await socket.receive("invalidate")
    assert frame == {
        "type": "notification.invalidate.v1",
        "subscription_id": ready["subscription_id"],
        "server_id": str(SERVER),
        "delivery_seq": "1",
    }
    assert harness.manager.is_subscribed(socket, replacement)


async def test_server_deletion_revokes_only_matching_notification_scope(harness):
    """Remove the deleted server without closing the socket or another active scope."""
    socket = harness.socket()
    other = uuid4()
    await harness.subscribe(socket, [SERVER, other])

    affected = await harness.feed.revoke_server(SERVER)

    assert affected == {socket}
    revoked = await socket.receive("scope_revoked")
    assert revoked["server_id"] == str(SERVER)
    await harness.feed.handle_event(changed(server_id=other))
    assert (await socket.receive("invalidate"))["server_id"] == str(other)
    assert not socket.closed


async def test_mixed_page_admits_only_allowed_scopes_and_echoes_generation(harness):
    socket = harness.socket()
    denied = uuid4()
    harness.authority.denied.add((str(USER), str(denied)))
    await harness.feed.handle_control(socket, wire(command([SERVER, denied], generation="7")))
    await settle()
    assert socket.of_type("ready")[0]["server_ids"] == [str(SERVER)]
    assert socket.of_type("ready")[0]["generation"] == "7"
    assert socket.of_type("error") == [
        {
            "type": "notification.error.v1",
            "request_id": socket.of_type("ready")[0]["request_id"],
            "code": "invalid_scope",
            "retryable": False,
            "server_id": str(denied),
        }
    ]
    await harness.feed.handle_event(changed(server_id=denied))
    await settle()
    assert not socket.of_type("invalidate")


async def test_pinned_unauthorized_scope_is_syntax_valid_but_never_ready(harness):
    case = fixture_json("invalid/unauthorized-scope.json")
    scope = case["request"]["server_ids"][0]
    harness.authority.denied.add((str(USER), scope))
    socket = harness.socket()
    await harness.feed.handle_control(socket, wire(case["request"]))
    error = await socket.receive("error")
    assert error["code"] == "invalid_scope" and error["server_id"] == scope
    assert not socket.of_type("ready")


async def test_request_id_is_idempotent_rechecks_access_and_rejects_body_reuse(harness):
    socket = harness.socket()
    request = command()
    await harness.feed.handle_control(socket, wire(request))
    ready = await socket.receive("ready")
    calls = len(harness.authority.calls)
    await harness.feed.handle_control(socket, wire(request))
    repeated = await socket.receive("ready")
    assert repeated == ready
    assert len(harness.authority.calls) > calls
    await harness.feed.handle_control(socket, wire({**request, "generation": "2"}))
    assert (await socket.receive("error"))["code"] == "bad_request"
    harness.authority.denied.add((str(USER), str(SERVER)))
    await harness.feed.handle_control(socket, wire(request))
    assert (await socket.receive("error"))["code"] == "invalid_scope"
    await harness.feed.handle_event(changed())
    await settle()
    assert not socket.of_type("invalidate")


async def test_additional_ready_does_not_reset_delivery_sequence(harness):
    socket = harness.socket()
    first = await harness.subscribe(socket)
    await harness.feed.handle_event(changed())
    assert (await socket.receive("invalidate"))["delivery_seq"] == "1"
    second = await harness.subscribe(socket, [uuid4()], generation="2")
    assert second["subscription_id"] == first["subscription_id"]
    await harness.feed.handle_event(changed(revision="2"))
    assert (await socket.receive("invalidate"))["delivery_seq"] == "2"


async def test_scope_limit_is_atomic_at_five_hundred(harness):
    socket = harness.socket()
    scopes = [SERVER, *[uuid4() for _ in range(499)]]
    for start in range(0, 500, 100):
        ready = await harness.subscribe(socket, scopes[start : start + 100])
        assert len(ready["server_ids"]) == 100
    extra = uuid4()
    await harness.feed.handle_control(socket, wire(command([extra])))
    assert (await socket.receive("error"))["code"] == "scope_limit"
    await harness.feed.handle_event(changed(server_id=extra))
    await settle()
    assert not socket.of_type("invalidate")
    await harness.feed.handle_event(changed())
    assert (await socket.receive("invalidate"))["server_id"] == str(SERVER)


@pytest.mark.parametrize("bad_scopes", [[SERVER, SERVER], [uuid4() for _ in range(101)]])
async def test_invalid_page_does_not_partially_subscribe(harness, bad_scopes):
    socket = harness.socket()
    await harness.feed.handle_control(socket, wire(command(bad_scopes)))
    assert (await socket.receive("error"))["code"] == "bad_request"
    assert not harness.authority.calls
    assert not socket.of_type("ready")


async def test_unsubscribe_removes_only_requested_notification_scopes(harness):
    socket = harness.socket()
    other = uuid4()
    await harness.subscribe(socket, [SERVER, other])
    request = command([SERVER], kind="unsubscribe", generation="2")
    await harness.feed.handle_control(socket, wire(request))
    result = await socket.receive("unsubscribed")
    assert result["server_ids"] == [str(SERVER)] and result["generation"] == "2"
    await harness.feed.handle_event(changed())
    await harness.feed.handle_event(changed(server_id=other))
    frame = await socket.receive("invalidate")
    assert frame["server_id"] == str(other)
    assert len(socket.of_type("invalidate")) == 1


@pytest.mark.parametrize("failure", ["denied", "unavailable", "hidden"])
async def test_activity_uses_current_channel_authority_not_cached_visibility(harness, failure):
    socket = harness.socket()
    await harness.subscribe(socket)
    if failure == "hidden":
        harness.authority.hidden_channels.add(str(CHANNEL))
    else:
        getattr(harness.authority, failure).add((str(USER), str(SERVER)))
    await harness.feed.handle_event(changed(revision="10"))
    await harness.feed.handle_event(changed(revision="12"))
    await settle()
    assert not socket.of_type("invalidate")
    assert not socket.of_type("scope_revoked")
    recoveries = socket.of_type("recovery_required")
    if failure == "unavailable":
        assert recoveries and {r["reason"] for r in recoveries} == {"provider_unavailable"}
    else:
        assert not recoveries, "denied channel activity cannot leak a gap signal"


@pytest.mark.parametrize("name", ["channel-read", "mark-all-batch"])
async def test_read_changes_reach_all_sessions_of_only_the_trusted_recipient(harness, name):
    sockets = [harness.socket(), harness.socket(), harness.socket(OTHER_USER)]
    for socket in sockets:
        await harness.subscribe(socket)
    await harness.feed.handle_event(changed(name))
    for socket in sockets[:2]:
        assert (await socket.receive("invalidate"))["server_id"] == str(SERVER)
    await settle()
    assert not sockets[2].of_type("invalidate")


async def test_pinned_recipient_mismatch_does_not_disclose_read_data(harness):
    socket = harness.socket()
    await harness.subscribe(socket)
    case = fixture_json("invalid/recipient-mismatch.json")
    await harness.feed.handle_event(case["event"])
    await settle()
    assert not socket.of_type("invalidate")
    assert not socket.of_type("recovery_required")


@pytest.mark.parametrize("name", ["channel-read", "mark-all-batch", "membership"])
async def test_stale_membership_incarnation_after_rejoin_is_ignored(harness, name):
    socket = harness.socket()
    harness.authority.memberships[(str(USER), str(SERVER))] = uuid4()
    await harness.subscribe(socket)
    await harness.feed.handle_event(changed(name, membership_id=MEMBERSHIP))
    await settle()
    assert not socket.of_type("invalidate")
    assert not socket.of_type("scope_revoked")
    assert not socket.closed


async def test_confirmed_membership_departure_revokes_only_its_scope_and_user(harness):
    socket, other = harness.socket(), harness.socket(OTHER_USER)
    await harness.subscribe(socket)
    await harness.subscribe(other)
    harness.authority.denied.add((str(USER), str(SERVER)))
    await harness.feed.handle_event(changed("membership", membership_id=MEMBERSHIP))
    frame = await socket.receive("scope_revoked")
    assert frame["server_id"] == str(SERVER)
    assert not socket.closed and not other.closed
    assert not other.of_type("scope_revoked")


@pytest.mark.parametrize("result", ["removed", "denied", "stale", "timeout", "never-visible"])
async def test_fence_uses_current_pages_only_for_previously_visible_channels(harness, result):
    socket = harness.socket()
    key = (str(USER), str(SERVER))
    if result == "never-visible":
        harness.authority.channels[key] = []
    await harness.subscribe(socket)
    harness.authority.calls.clear()
    if result == "removed":
        harness.authority.channels[key] = []
    elif result == "denied":
        harness.authority.denied.add(key)
    elif result == "timeout":
        harness.authority.unavailable.add(key)
    await harness.feed.handle_event(changed("channel-fence"))
    await settle()
    assert all("channel_id" not in body for body in harness.authority.calls)
    if result == "never-visible":
        assert not harness.authority.calls
    if result in {"stale", "never-visible"}:
        assert not socket.of_type("invalidate") and not socket.of_type("scope_revoked")
    elif result == "removed":
        assert (await socket.receive("invalidate"))["server_id"] == str(SERVER)
    elif result == "denied":
        assert (await socket.receive("scope_revoked"))["server_id"] == str(SERVER)
    else:
        assert (await socket.receive("recovery_required"))["reason"] == "provider_unavailable"
        assert not socket.of_type("scope_revoked") and not socket.of_type("invalidate")


async def test_visibility_refresh_groups_sessions_and_bounds_http_concurrency(harness, monkeypatch):
    clock = LoopClock(monkeypatch)
    scopes = [SERVER, *[uuid4() for _ in range(15)]]
    first, second = harness.socket(), harness.socket()
    await harness.subscribe(first, scopes)
    await harness.subscribe(second, scopes)
    harness.authority.calls.clear()
    harness.authority.max_active = 0
    harness.authority.gate.clear()
    refresh = asyncio.create_task(harness.feed.refresh_servers(scopes))
    try:
        # Nothing is rechecked by the clock alone any more.
        await clock.advance(120)
        assert 1 <= harness.authority.active <= 8
        harness.authority.gate.set()
        await settle()
        pages = [body for body in harness.authority.calls if "limit" in body]
        assert len(pages) == len(scopes)
        assert harness.authority.max_active <= 8
        await refresh
    finally:
        harness.authority.gate.set()
        refresh.cancel()


async def test_subscription_refuses_incomplete_or_inconsistent_visibility(harness):
    socket = harness.socket()
    first = {
        "allowed": True,
        "server_id": str(SERVER),
        "membership_id": str(MEMBERSHIP),
        "access_version": 1,
        "text_channel_ids": [str(CHANNEL)],
        "next_cursor": "opaque-test-position",
    }
    harness.authority.responses = [httpx.Response(200, json=first), httpx.Response(503)]
    await harness.feed.handle_control(socket, wire(command()))
    assert (await socket.receive("error"))["code"] == "provider_unavailable"
    assert not socket.of_type("ready")
    harness.authority.responses = [
        httpx.Response(200, json=first),
        httpx.Response(200, json={**first, "membership_id": str(uuid4()), "next_cursor": None}),
    ]
    await harness.feed.handle_control(socket, wire(command()))
    assert (await socket.receive("error"))["code"] == "provider_unavailable"
    assert not socket.of_type("ready")


@pytest.mark.parametrize("current_allowed", [True, False])
async def test_provider_recovery_reauthorizes_before_invalidating_or_revoking(
    harness, monkeypatch, current_allowed
):
    clock = LoopClock(monkeypatch)
    socket = harness.socket()
    ready = await harness.subscribe(socket)
    key = (str(USER), str(SERVER))
    harness.authority.unavailable.add(key)
    await harness.feed.handle_event(changed())
    recovery = await socket.receive("recovery_required")
    assert recovery["reason"] == "provider_unavailable"
    assert not socket.of_type("scope_revoked")
    await harness.feed.handle_control(
        socket,
        wire(
            {
                "type": "notification.ack.v1",
                "subscription_id": ready["subscription_id"],
                "delivery_seq": recovery["delivery_seq"],
            }
        ),
    )
    harness.authority.unavailable.clear()
    if not current_allowed:
        harness.authority.denied.add(key)
    await clock.advance(30.01)
    expected = "invalidate" if current_allowed else "scope_revoked"
    assert (await socket.receive(expected))["server_id"] == str(SERVER)


@pytest.mark.parametrize("raw", [b"{", wire({"type": "notification.subscribe.v1"})])
async def test_invalid_control_without_valid_request_correlation_closes_1008(harness, raw):
    socket = harness.socket()
    await harness.feed.handle_control(socket, raw)
    assert socket.closed == [1008]
    assert not socket.of_type("error")


@pytest.mark.parametrize("reply", ["ready", "unsubscribed", "error"])
async def test_stalled_feed_reply_closes_its_socket_and_releases_other_sessions(
    harness, monkeypatch, reply
):
    """V270-T2 / I3 / AC4: every feed reply has bounded I/O and admission cleanup."""
    clock = LoopClock(monkeypatch)
    healthy = harness.socket()
    await harness.subscribe(healthy)
    slow = harness.socket()
    if reply == "unsubscribed":
        await harness.subscribe(slow)
        request = command(kind="unsubscribe")
    elif reply == "error":
        denied = uuid4()
        harness.authority.denied.add((str(USER), str(denied)))
        request = command([denied])
    else:
        request = command()
    slow.write_started.clear()
    slow.write_gate.clear()
    operation = asyncio.create_task(harness.feed.handle_control(slow, wire(request)))
    event = None
    try:
        async with asyncio.timeout(1):
            await slow.write_started.wait()
        await settle()
        event = asyncio.create_task(harness.feed.handle_event(changed()))
        await clock.advance(4.01)
        assert slow.closed == [1013], "a stalled feed reply must respect the write deadline"
        async with asyncio.timeout(1):
            assert await operation is False
            await event
            frame = await healthy.receive("invalidate")
        assert frame["server_id"] == str(SERVER)
        assert not healthy.closed
        assert not slow.of_type("invalidate")
        assert slow.writing is False
    finally:
        slow.write_gate.set()
        tasks = [task for task in (operation, event) if task is not None]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


@pytest.mark.parametrize("current_allowed", [True, False])
async def test_degraded_scope_cannot_resume_activity_before_visibility_recovers(
    harness, monkeypatch, current_allowed
):
    """V270-T2 / I4 / AC2, AC4: channel access alone cannot clear degraded visibility."""
    clock = LoopClock(monkeypatch)
    socket = harness.socket()
    ready = await harness.subscribe(socket)
    key = (str(USER), str(SERVER))
    harness.authority.unavailable.add(key)
    await harness.feed.handle_event(changed())
    recovery = await socket.receive("recovery_required")
    await harness.feed.handle_control(
        socket,
        wire(
            {
                "type": "notification.ack.v1",
                "subscription_id": ready["subscription_id"],
                "delivery_seq": recovery["delivery_seq"],
            }
        ),
    )
    harness.authority.unavailable.clear()
    harness.authority.visibility_gate.clear()
    harness.authority.calls.clear()
    activity = asyncio.create_task(harness.feed.handle_event(changed(revision="2")))
    try:
        await settle()
        assert not socket.of_type("invalidate")
        assert not socket.of_type("scope_revoked")
        if not current_allowed:
            harness.authority.denied.add(key)
        harness.authority.visibility_gate.set()
        await clock.advance(30.01)
        async with asyncio.timeout(1):
            await activity
            expected = "invalidate" if current_allowed else "scope_revoked"
            frame = await socket.receive(expected)
        assert frame["server_id"] == str(SERVER)
        assert any("limit" in request for request in harness.authority.calls)
        assert not socket.closed
    finally:
        harness.authority.visibility_gate.set()
        activity.cancel()
        await asyncio.gather(activity, return_exceptions=True)


async def test_healthy_scopes_are_never_rechecked_by_the_clock(harness, monkeypatch):
    clock = LoopClock(monkeypatch)
    socket = harness.socket()
    await harness.subscribe(socket, [SERVER])
    harness.authority.calls.clear()
    await clock.advance(3600)
    assert harness.authority.calls == []


async def test_a_notice_rechecks_only_the_named_server_and_user(harness):
    other = uuid4()
    socket = harness.socket()
    await harness.subscribe(socket, [SERVER, other])
    harness.authority.calls.clear()
    await harness.feed.refresh_servers({SERVER}, uuid4())
    assert harness.authority.calls == []
    await harness.feed.refresh_servers({SERVER})
    pages = [body for body in harness.authority.calls if "limit" in body]
    assert len(pages) == 1
    assert str(SERVER) in str(pages[0]) and str(other) not in str(pages[0])
