"""Permission loss removes channel resources without ending unrelated login state."""

import asyncio
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from app.integrations.channel_access import ChannelAccessUnavailable
from app.modules.realtime.adapter import MemoryFanoutAdapter
from app.modules.realtime.manager import ConnectionManager


async def harness():
    server, channel, other, user, session = [uuid4() for _ in range(5)]
    verifier = SimpleNamespace(
        get_channel_decision=AsyncMock(
            return_value=SimpleNamespace(text_channel=True),
        )
    )
    socket = AsyncMock()
    manager = ConnectionManager(MemoryFanoutAdapter(), access_verifier=verifier)
    manager.connect(socket, user, session)
    await manager.subscribe(socket, channel, server_id=server)
    await manager.subscribe(socket, other, server_id=uuid4())
    return server, channel, other, user, session, verifier, socket, manager


def message(channel, sequence=1):
    return json.dumps(
        {
            "type": "message_created",
            "channel_id": str(channel),
            "message": {"channel_id": str(channel), "sequence": sequence},
        }
    )


async def test_notice_requeries_denies_only_affected_text_and_voice_scope():
    server, channel, other, user, session, verifier, socket, manager = await harness()
    manager.voice = SimpleNamespace(revalidate_server=AsyncMock())
    try:
        verifier.get_channel_decision.return_value = None
        async with asyncio.timeout(0.5):
            await manager.handle_navigation_changed(server, 2)
        assert socket not in manager._subscriptions.get(channel, {})
        assert socket in manager._subscriptions[other]
        assert manager.identity_for(socket) == (user, session)
        socket.close.assert_not_awaited()
        manager.voice.revalidate_server.assert_awaited_once_with(server)
        verifier.get_channel_decision.assert_awaited_once_with(user, channel, server)
    finally:
        manager.voice = None
        await manager.close()


@pytest.mark.parametrize("outcome", [None, ChannelAccessUnavailable("private detail")])
async def test_live_delivery_fails_closed_without_waiting_for_broker_notice(outcome):
    _, channel, other, user, session, verifier, socket, manager = await harness()
    try:
        if isinstance(outcome, Exception):
            verifier.get_channel_decision.side_effect = outcome
        else:
            verifier.get_channel_decision.return_value = outcome
        subscription = manager._subscriptions[channel][socket]
        await manager._deliver(channel, subscription, message(channel))
        socket.send_text.assert_not_awaited()
        assert socket not in manager._subscriptions.get(channel, {})
        assert socket in manager._subscriptions[other]
        assert manager.identity_for(socket) == (user, session)
        frame = socket.send_json.await_args.args[0]
        assert frame["code"] == (
            "delivery_unavailable" if isinstance(outcome, Exception) else "forbidden"
        )
        assert "private detail" not in str(frame)
    finally:
        await manager.close()


async def test_allowed_delivery_rechecks_each_event_and_keeps_sequence_order():
    _, channel, _, _, _, verifier, socket, manager = await harness()
    try:
        subscription = manager._subscriptions[channel][socket]
        await manager._deliver(channel, subscription, message(channel))
        await manager._deliver(channel, subscription, message(channel, 2))
        assert socket.send_text.await_count == verifier.get_channel_decision.await_count == 2
        assert subscription.last_sequence == 2
    finally:
        await manager.close()


async def test_retired_scoped_subscription_cannot_fall_back_to_standalone_delivery():
    _, channel, _, _, _, verifier, socket, manager = await harness()
    try:
        retired = manager._subscriptions[channel][socket]
        await manager.unsubscribe(socket, channel)
        assert channel not in manager._channel_servers
        await manager._deliver(channel, retired, message(channel))
        socket.send_text.assert_not_awaited()
        verifier.get_channel_decision.assert_not_awaited()
    finally:
        await manager.close()


async def test_late_positive_decision_cannot_revive_a_replaced_subscription():
    _, channel, _, _, _, verifier, socket, manager = await harness()
    started, release = asyncio.Event(), asyncio.Event()

    async def delayed(*args):
        started.set()
        await release.wait()
        return SimpleNamespace(text_channel=True)

    verifier.get_channel_decision.side_effect = delayed
    subscription = manager._subscriptions[channel][socket]
    task = asyncio.create_task(manager._deliver(channel, subscription, message(channel)))
    try:
        await started.wait()
        await manager.unsubscribe(socket, channel)
        await manager.subscribe(socket, channel, server_id=uuid4())
        replacement = manager._subscriptions[channel][socket]
        release.set()
        await task
        socket.send_text.assert_not_awaited()
        assert manager._subscriptions[channel][socket] is replacement
    finally:
        release.set()
        await asyncio.gather(task, return_exceptions=True)
        await manager.close()


@pytest.mark.parametrize("outcome", [None, ChannelAccessUnavailable("offline")])
async def test_final_denial_stops_actual_listener_and_releases_its_queue(outcome):
    _, channel, other, user, session, verifier, socket, manager = await harness()
    listener = manager._listener_tasks[channel]
    try:
        async with asyncio.timeout(0.5):
            while channel not in manager.adapter._queues:
                await asyncio.sleep(0)
            if isinstance(outcome, Exception):
                verifier.get_channel_decision.side_effect = outcome
            else:
                verifier.get_channel_decision.return_value = outcome
            await manager.adapter.publish(channel, message(channel))
            await listener
        assert channel not in manager._listener_tasks
        assert channel not in manager.adapter._queues
        assert channel not in manager._subscriptions
        assert socket in manager._subscriptions[other]
        assert manager.identity_for(socket) == (user, session)
        socket.send_text.assert_not_awaited()
        socket.close.assert_not_awaited()
    finally:
        await manager.close()
    assert listener.done()


async def test_denied_subscriber_keeps_listener_for_remaining_allowed_socket():
    server, channel, _, _, _, verifier, denied, manager = await harness()
    allowed, allowed_user = AsyncMock(), uuid4()
    manager.connect(allowed, allowed_user, uuid4())
    await manager.subscribe(allowed, channel, server_id=server)
    listener = manager._listener_tasks[channel]
    delivered = asyncio.Event()
    allowed.send_text.side_effect = lambda *_: delivered.set()
    verifier.get_channel_decision.side_effect = lambda user, *_: (
        SimpleNamespace(text_channel=True) if user == allowed_user else None
    )
    try:
        async with asyncio.timeout(0.5):
            while channel not in manager.adapter._queues:
                await asyncio.sleep(0)
            await manager.adapter.publish(channel, message(channel))
            await delivered.wait()
        assert manager._listener_tasks[channel] is listener
        assert not listener.done()
        assert channel in manager.adapter._queues
        assert allowed in manager._subscriptions[channel]
        assert denied not in manager._subscriptions[channel]
        denied.send_text.assert_not_awaited()
    finally:
        await manager.close()
    assert listener.done()
    assert channel not in manager.adapter._queues
