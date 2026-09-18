"""Unit tests for MemoryFanoutAdapter and ConnectionManager."""

import asyncio
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from app.modules.realtime.adapter import MemoryFanoutAdapter
from app.modules.realtime.manager import ConnectionManager

pytestmark = pytest.mark.asyncio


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

    manager.unsubscribe(mock_ws1, channel_id)
    assert len(manager._subscriptions[channel_id]) == 1
    assert channel_id in manager._listener_tasks

    manager.unsubscribe(mock_ws2, channel_id)
    assert channel_id not in manager._subscriptions
    assert channel_id not in manager._listener_tasks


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

    manager.unsubscribe_all(mock_ws)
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

    await adapter.publish(channel_id, "hello")
    # Yield control to let the listener background task process the message
    await asyncio.sleep(0.02)

    # Failing socket was removed, healthy socket remains
    assert failing_ws not in manager._subscriptions[channel_id]
    assert healthy_ws in manager._subscriptions[channel_id]
    healthy_ws.send_text.assert_awaited_once_with("hello")


async def test_connection_manager_connect_disconnect_and_evict_user():
    """Verify user socket tracking, normal disconnect, and forced revocation eviction."""
    adapter = MemoryFanoutAdapter()
    manager = ConnectionManager(adapter)

    user1 = uuid4()
    user2 = uuid4()
    channel = uuid4()

    ws1_user1 = AsyncMock()
    ws2_user1 = AsyncMock()
    ws_user2 = AsyncMock()

    manager.connect(ws1_user1, user1)
    manager.connect(ws2_user1, user1)
    manager.connect(ws_user2, user2)

    await manager.subscribe(ws1_user1, channel)
    await manager.subscribe(ws2_user1, channel)
    await manager.subscribe(ws_user2, channel)

    assert len(manager._user_sockets[user1]) == 2
    assert len(manager._user_sockets[user2]) == 1
    assert len(manager._subscriptions[channel]) == 3

    # Normal disconnect of ws1_user1
    manager.disconnect(ws1_user1)
    assert len(manager._user_sockets[user1]) == 1
    assert ws1_user1 not in manager._subscriptions[channel]

    # Eviction of user1 (via handle_revocation)
    await manager.handle_revocation(user1)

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
