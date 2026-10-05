"""Unit tests for MemoryFanoutAdapter and ConnectionManager."""

import asyncio
import json
from datetime import UTC, datetime
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest

from app.modules.messages.schemas import MessageResult
from app.modules.realtime.adapter import FanoutSubscriptionError, MemoryFanoutAdapter
from app.modules.realtime.manager import (
    AlreadySubscribedError,
    ConnectionManager,
    LiveSequenceGapError,
)
from app.modules.realtime.schemas import (
    ChannelMessageEvent,
    MessageDeletedEvent,
    MessageUpdatedEvent,
)

pytestmark = pytest.mark.asyncio


async def test_manager_disconnect_owns_notification_cleanup_and_forgets_socket():
    """T4 / AC5: new feed tasks participate in the existing socket lifecycle."""
    from tests.unread_support import Socket

    manager = ConnectionManager(MemoryFanoutAdapter())
    socket = Socket()
    user_id, session_id = uuid4(), uuid4()
    manager.connect(socket, user_id, session_id)
    feed = AsyncMock()
    manager.notification_feed = feed
    await manager.disconnect(socket)
    feed.disconnect.assert_awaited_once_with(socket)
    assert socket not in manager._socket_identities
    await manager.close()


def channel_event(sequence: int, channel_id: UUID) -> str:
    """Build the smallest valid ordered live event used by manager tests."""
    return json.dumps(
        {
            "type": "message_created",
            "channel_id": str(channel_id),
            "message": {"channel_id": str(channel_id), "sequence": sequence},
        }
    )


async def test_memory_fanout_adapter_publish_and_subscribe():
    """Verify adapter delivers published messages to active subscribers."""
    adapter = MemoryFanoutAdapter()
    channel_id = uuid4()

    received = []

    async def subscriber():
        async for msg in adapter.subscribe(channel_id):
            received.append(msg)
            if len(received) >= 2:
                break

    task = asyncio.create_task(subscriber())
    await asyncio.sleep(0.01)

    await adapter.publish(channel_id, "message 1")
    await adapter.publish(channel_id, "message 2")

    await asyncio.wait_for(task, timeout=1.0)
    assert received == ["message 1", "message 2"]


async def test_connection_manager_subscribe_and_unsubscribe():
    """Verify connection manager tracks active websockets and cleans up listener tasks."""
    adapter = MemoryFanoutAdapter()
    manager = ConnectionManager(adapter)
    channel_id = uuid4()

    mock_ws1 = AsyncMock()
    mock_ws2 = AsyncMock()

    await manager.subscribe(mock_ws1, channel_id)
    await manager.subscribe(mock_ws2, channel_id)
    assert channel_id in manager._subscriptions
    assert len(manager._subscriptions[channel_id]) == 2
    assert channel_id in manager._listener_tasks

    await manager.unsubscribe(mock_ws1, channel_id)
    assert len(manager._subscriptions[channel_id]) == 1
    assert channel_id in manager._listener_tasks

    await manager.unsubscribe(mock_ws2, channel_id)
    assert channel_id not in manager._subscriptions
    assert channel_id not in manager._listener_tasks


async def test_connection_manager_prepares_one_listener_for_concurrent_subscribers():
    """Serialize first-subscriber setup to avoid duplicate process queues."""
    adapter = MemoryFanoutAdapter()
    original_prepare = adapter.prepare_subscription

    async def delayed_prepare(channel_id):
        await asyncio.sleep(0.01)
        await original_prepare(channel_id)

    adapter.prepare_subscription = AsyncMock(side_effect=delayed_prepare)
    manager = ConnectionManager(adapter)
    channel_id = uuid4()

    await asyncio.gather(
        manager.subscribe(AsyncMock(), channel_id),
        manager.subscribe(AsyncMock(), channel_id),
    )

    adapter.prepare_subscription.assert_awaited_once_with(channel_id)
    assert len(manager._subscriptions[channel_id]) == 2
    assert channel_id in manager._listener_tasks
    await manager.close()


async def test_connection_manager_does_not_retain_failed_subscription():
    """Do not record a local subscriber when broker queue preparation fails."""
    adapter = MemoryFanoutAdapter()
    adapter.prepare_subscription = AsyncMock(
        side_effect=FanoutSubscriptionError("broker unavailable")
    )
    manager = ConnectionManager(adapter)
    channel_id = uuid4()

    with pytest.raises(FanoutSubscriptionError, match="broker unavailable"):
        await manager.subscribe(AsyncMock(), channel_id)

    assert channel_id not in manager._subscriptions
    assert channel_id not in manager._listener_tasks


async def test_connection_manager_releases_prepared_subscription_before_listener_starts():
    """An immediate unsubscribe closes broker resources even before generator entry."""
    adapter = MemoryFanoutAdapter()
    adapter.release_subscription = AsyncMock()
    manager = ConnectionManager(adapter)
    channel_id = uuid4()
    websocket = AsyncMock()

    await manager.subscribe(websocket, channel_id)
    await manager.unsubscribe(websocket, channel_id)

    adapter.release_subscription.assert_awaited_once_with(channel_id)
    assert channel_id not in manager._listener_tasks


async def test_connection_manager_reports_and_clears_failed_listener():
    """A failed adapter iterator must not leave a stale listener registration."""

    class FailingAdapter(MemoryFanoutAdapter):
        async def subscribe(self, channel_id):
            if False:
                yield ""
            raise RuntimeError("consumer failed")

    manager = ConnectionManager(FailingAdapter())
    channel_id = uuid4()
    websocket = AsyncMock()
    await manager.subscribe(websocket, channel_id)
    await asyncio.sleep(0.01)

    assert channel_id not in manager._listener_tasks
    assert channel_id not in manager._subscriptions
    websocket.send_json.assert_awaited_once_with(
        {
            "type": "error",
            "code": "delivery_unavailable",
            "message": "Live channel delivery is temporarily unavailable",
        }
    )


async def test_connection_manager_orders_recovery_before_buffered_live_events():
    """Drop buffered duplicates and deliver only sequences after the recovery snapshot."""
    adapter = MemoryFanoutAdapter()
    manager = ConnectionManager(adapter)
    channel_id = uuid4()
    websocket = AsyncMock()
    await manager.subscribe(websocket, channel_id, recovering=True)
    await asyncio.sleep(0.01)

    await adapter.publish(channel_id, channel_event(3, channel_id))
    await adapter.publish(channel_id, channel_event(2, channel_id))
    await asyncio.sleep(0.01)
    websocket.send_text.assert_not_awaited()

    await manager.complete_recovery(websocket, channel_id, through_sequence=2)

    websocket.send_text.assert_awaited_once_with(channel_event(3, channel_id))
    await manager.close()


async def test_connection_manager_delivers_mutation_without_advancing_creation_cursor():
    """An edit to sequence one must reach subscribers before creation sequence two."""
    adapter = MemoryFanoutAdapter()
    manager = ConnectionManager(adapter)
    channel_id = uuid4()
    websocket = AsyncMock()
    await manager.subscribe(websocket, channel_id)
    await asyncio.sleep(0.01)

    changed = MessageUpdatedEvent(
        channel_id=channel_id,
        message=MessageResult(
            id=uuid4(),
            server_id=uuid4(),
            channel_id=channel_id,
            author_id=uuid4(),
            client_message_id=uuid4(),
            sequence=1,
            revision=1,
            content="edited",
            created_at=datetime(2026, 9, 9, tzinfo=UTC),
            edited_at=datetime(2026, 9, 10, tzinfo=UTC),
        ),
    ).model_dump_json()
    await adapter.publish(channel_id, channel_event(1, channel_id))
    await adapter.publish(channel_id, changed)
    await adapter.publish(channel_id, channel_event(2, channel_id))
    await asyncio.sleep(0.02)

    assert [entry.args[0] for entry in websocket.send_text.await_args_list] == [
        channel_event(1, channel_id),
        changed,
        channel_event(2, channel_id),
    ]
    assert manager._subscriptions[channel_id][websocket].last_sequence == 2
    await manager.close()


@pytest.mark.parametrize("event_type", ["message_created", "message_updated", "message_deleted"])
async def test_connection_manager_rejects_event_routed_to_another_channel(event_type: str):
    """A wrongly routed event must not reveal another channel's message to this socket."""
    adapter = MemoryFanoutAdapter()
    manager = ConnectionManager(adapter)
    subscribed_channel = uuid4()
    foreign_channel = uuid4()
    websocket = AsyncMock()
    await manager.subscribe(websocket, subscribed_channel)
    await asyncio.sleep(0.01)

    changed_at = datetime(2026, 9, 10, tzinfo=UTC)
    message = MessageResult(
        id=uuid4(),
        server_id=uuid4(),
        channel_id=foreign_channel,
        author_id=uuid4(),
        client_message_id=uuid4(),
        sequence=1,
        content=None if event_type == "message_deleted" else "Private message",
        created_at=datetime(2026, 9, 9, tzinfo=UTC),
        revision=0 if event_type == "message_created" else 1,
        edited_at=changed_at if event_type == "message_updated" else None,
        deleted_at=changed_at if event_type == "message_deleted" else None,
    )
    event = {
        "message_created": ChannelMessageEvent,
        "message_updated": MessageUpdatedEvent,
        "message_deleted": MessageDeletedEvent,
    }[event_type](channel_id=foreign_channel, message=message)

    await adapter.publish(subscribed_channel, event.model_dump_json())
    await asyncio.sleep(0.02)

    websocket.send_text.assert_not_awaited()
    websocket.send_json.assert_awaited_once_with(
        {
            "type": "error",
            "code": "delivery_unavailable",
            "message": "Live delivery gap detected; recover from your last sequence",
        }
    )
    assert not manager.is_subscribed(websocket, subscribed_channel)
    await manager.close()


async def test_connection_manager_rejects_wrong_channel_during_recovery():
    """Buffered live events still need a channel check before recovery sends them."""
    adapter = MemoryFanoutAdapter()
    manager = ConnectionManager(adapter)
    subscribed_channel = uuid4()
    websocket = AsyncMock()
    await manager.subscribe(websocket, subscribed_channel, recovering=True)
    await asyncio.sleep(0.01)

    await adapter.publish(subscribed_channel, channel_event(1, uuid4()))
    await asyncio.sleep(0.01)

    with pytest.raises(LiveSequenceGapError, match="channel does not match subscription"):
        await manager.complete_recovery(websocket, subscribed_channel, through_sequence=0)

    websocket.send_text.assert_not_awaited()
    await manager.close()


async def test_connection_manager_unsubscribe_all():
    """Verify unsubscribe_all cleans up all channel subscriptions for a socket."""
    adapter = MemoryFanoutAdapter()
    manager = ConnectionManager(adapter)
    channel1 = uuid4()
    channel2 = uuid4()

    mock_ws = AsyncMock()

    await manager.subscribe(mock_ws, channel1)
    await manager.subscribe(mock_ws, channel2)

    assert mock_ws in manager._subscriptions[channel1]
    assert mock_ws in manager._subscriptions[channel2]

    await manager.unsubscribe_all(mock_ws)
    assert channel1 not in manager._subscriptions
    assert channel2 not in manager._subscriptions


async def test_connection_manager_drops_failing_websocket():
    """Verify manager unregisters a socket when send_text raises disconnect errors."""
    adapter = MemoryFanoutAdapter()
    manager = ConnectionManager(adapter)
    channel_id = uuid4()

    failing_ws = AsyncMock()
    failing_ws.send_text.side_effect = RuntimeError("Connection closed")

    healthy_ws = AsyncMock()

    await manager.subscribe(failing_ws, channel_id)
    await manager.subscribe(healthy_ws, channel_id)

    assert failing_ws in manager._subscriptions[channel_id]
    assert healthy_ws in manager._subscriptions[channel_id]

    # Let listener task start and subscribe to the adapter queue
    await asyncio.sleep(0.01)

    await adapter.publish(channel_id, channel_event(1, channel_id))
    # Yield control to let the listener background task process the message
    await asyncio.sleep(0.02)

    # Failing socket was removed, healthy socket remains
    assert failing_ws not in manager._subscriptions[channel_id]
    assert healthy_ws in manager._subscriptions[channel_id]
    healthy_ws.send_text.assert_awaited_once_with(channel_event(1, channel_id))


async def test_connection_manager_connect_disconnect_and_evict_user():
    """Verify user socket tracking, normal disconnect, and forced revocation eviction."""
    adapter = MemoryFanoutAdapter()
    manager = ConnectionManager(adapter)

    user1 = uuid4()
    user2 = uuid4()
    session1 = uuid4()
    session2 = uuid4()
    session3 = uuid4()
    channel = uuid4()

    ws1_user1 = AsyncMock()
    ws2_user1 = AsyncMock()
    ws_user2 = AsyncMock()

    manager.connect(ws1_user1, user1, session1)
    manager.connect(ws2_user1, user1, session2)
    manager.connect(ws_user2, user2, session3)

    await manager.subscribe(ws1_user1, channel)
    await manager.subscribe(ws2_user1, channel)
    await manager.subscribe(ws_user2, channel)

    assert len(manager._user_sockets[user1]) == 2
    assert len(manager._user_sockets[user2]) == 1
    assert len(manager._subscriptions[channel]) == 3

    # Normal disconnect of ws1_user1
    await manager.disconnect(ws1_user1)
    assert len(manager._user_sockets[user1]) == 1
    assert ws1_user1 not in manager._subscriptions[channel]

    # Membership loss is user-wide, so every remaining session is evicted.
    await manager.handle_membership_revocation(user1)

    assert user1 not in manager._user_sockets
    assert ws2_user1 not in manager._subscriptions[channel]
    ws2_user1.send_json.assert_awaited_once_with(
        {"type": "error", "code": "forbidden", "message": "Access revoked"}
    )
    ws2_user1.close.assert_awaited_once_with(code=1008)

    # User2 remains completely unaffected
    assert len(manager._user_sockets[user2]) == 1
    assert ws_user2 in manager._subscriptions[channel]
    ws_user2.close.assert_not_awaited()


async def test_session_revocation_keeps_other_session_connected():
    """Logging out one device must not evict the user's other valid session."""
    manager = ConnectionManager(MemoryFanoutAdapter())
    user_id = uuid4()
    revoked_session = uuid4()
    valid_session = uuid4()
    revoked_socket = AsyncMock()
    valid_socket = AsyncMock()

    manager.connect(revoked_socket, user_id, revoked_session)
    manager.connect(valid_socket, user_id, valid_session)

    await manager.handle_session_revocation(user_id, revoked_session)

    revoked_socket.close.assert_awaited_once_with(code=1008)
    valid_socket.close.assert_not_awaited()
    assert revoked_socket not in manager._socket_identities
    assert manager._socket_identities[valid_socket] == (user_id, valid_session)


async def test_duplicate_subscription_is_rejected():
    """A socket cannot start two competing recovery flows for one channel."""
    manager = ConnectionManager(MemoryFanoutAdapter())
    websocket = AsyncMock()
    channel_id = uuid4()

    await manager.subscribe(websocket, channel_id, recovering=True)

    with pytest.raises(AlreadySubscribedError):
        await manager.subscribe(websocket, channel_id, recovering=True)

    await manager.close()


async def test_live_sequence_gap_reports_error_and_unsubscribes():
    """Out-of-order live delivery must force recovery instead of losing a message."""
    adapter = MemoryFanoutAdapter()
    manager = ConnectionManager(adapter)
    websocket = AsyncMock()
    channel_id = uuid4()
    await manager.subscribe(websocket, channel_id, recovering=True)
    await manager.complete_recovery(websocket, channel_id, through_sequence=1)
    await asyncio.sleep(0.01)

    await adapter.publish(channel_id, channel_event(3, channel_id))
    await asyncio.sleep(0.02)

    websocket.send_text.assert_not_awaited()
    websocket.send_json.assert_awaited_once_with(
        {
            "type": "error",
            "code": "delivery_unavailable",
            "message": "Live delivery gap detected; recover from your last sequence",
        }
    )
    assert channel_id not in manager._subscriptions


async def test_evict_user_closes_socket_and_retries_subscription_cleanup():
    """Broker cleanup failure must not keep a revoked socket open or lose retry state."""
    adapter = MemoryFanoutAdapter()
    adapter.release_subscription = AsyncMock(side_effect=[RuntimeError("release failed"), None])
    manager = ConnectionManager(adapter)
    user_id = uuid4()
    session_id = uuid4()
    channel_id = uuid4()
    websocket = AsyncMock()
    manager.connect(websocket, user_id, session_id)
    await manager.subscribe(websocket, channel_id)

    with pytest.raises(RuntimeError, match="release failed"):
        await manager.handle_membership_revocation(user_id)

    websocket.close.assert_awaited_once_with(code=1008)
    assert websocket in manager._user_sockets[user_id]
    assert channel_id in manager._subscriptions

    await manager.handle_membership_revocation(user_id)

    assert user_id not in manager._user_sockets
    assert websocket not in manager._socket_identities
    assert channel_id not in manager._subscriptions
    assert adapter.release_subscription.await_count == 2


async def test_listener_failure_immediately_retries_subscription_cleanup():
    """The listener error path retries a failed last-subscriber release."""
    adapter = MemoryFanoutAdapter()
    real_release = adapter.release_subscription
    adapter.release_subscription = AsyncMock(side_effect=[RuntimeError("release failed"), None])
    manager = ConnectionManager(adapter)
    channel_id = uuid4()
    failing_websocket = AsyncMock()
    failing_websocket.send_text.side_effect = RuntimeError("socket failed")
    await manager.subscribe(failing_websocket, channel_id)
    await asyncio.sleep(0.01)

    await adapter.publish(channel_id, channel_event(1, channel_id))
    await asyncio.sleep(0.02)

    assert channel_id not in manager._subscriptions
    assert channel_id not in manager._listener_tasks
    assert adapter.release_subscription.await_count == 2

    replacement_websocket = AsyncMock()
    await manager.subscribe(replacement_websocket, channel_id)

    assert adapter.release_subscription.await_count == 2
    assert replacement_websocket in manager._subscriptions[channel_id]
    assert channel_id in manager._listener_tasks

    # The mock proved the retry path; restore real cleanup for test teardown.
    adapter.release_subscription = real_release
    await manager.close()


async def test_adapter_listener_close_failure_retains_cleanup_marker():
    """A failing adapter iterator must retain cleanup state when release also fails."""
    adapter = MemoryFanoutAdapter()
    real_subscribe = adapter.subscribe
    real_release = adapter.release_subscription

    async def failing_subscribe(channel_id):
        raise RuntimeError(f"listener failed for {channel_id}")
        yield ""  # pragma: no cover - makes this an async generator

    adapter.subscribe = failing_subscribe
    adapter.release_subscription = AsyncMock(side_effect=[RuntimeError("close failed"), None])
    manager = ConnectionManager(adapter)
    channel_id = uuid4()
    await manager.subscribe(AsyncMock(), channel_id)
    await asyncio.sleep(0.02)

    assert manager._subscriptions[channel_id] == {}
    assert channel_id not in manager._listener_tasks
    assert adapter.release_subscription.await_count == 1

    adapter.subscribe = real_subscribe
    replacement_websocket = AsyncMock()
    await manager.subscribe(replacement_websocket, channel_id)

    assert adapter.release_subscription.await_count == 2
    assert replacement_websocket in manager._subscriptions[channel_id]

    adapter.release_subscription = real_release
    await manager.close()


async def test_connection_manager_close_cancels_channel_listeners():
    """Verify application shutdown does not leave adapter subscriptions running."""
    adapter = MemoryFanoutAdapter()
    manager = ConnectionManager(adapter)
    channel_id = uuid4()
    await manager.subscribe(AsyncMock(), channel_id)

    listener = manager._listener_tasks[channel_id]
    await manager.close()

    assert listener.done()
    assert manager._listener_tasks == {}
    assert manager._subscriptions == {}
