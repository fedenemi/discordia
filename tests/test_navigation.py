"""Navigation watches remain available to zero-role members and requery authority."""

import asyncio
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.integrations.channel_access import ChannelAccessUnavailable
from app.integrations.rabbitmq import RabbitMQRevocationConsumer, _unique_event_object
from app.integrations.schemas import (
    PermissionsChangedEventEnvelope,
    PermissionsChangedPayload,
    RolePermissionsChangedPayload,
    ServerNavigationAccessDecision,
)
from app.modules.realtime.adapter import MemoryFanoutAdapter
from app.modules.realtime.manager import ConnectionManager
from app.modules.realtime.navigation import NavigationWatches


def harness():
    server, user, session, membership = uuid4(), uuid4(), uuid4(), uuid4()
    decision = ServerNavigationAccessDecision(
        allowed=True, server_id=str(server), membership_id=str(membership), access_version="1"
    )
    verifier = SimpleNamespace(get_navigation_membership=AsyncMock(return_value=decision))
    socket = AsyncMock()
    manager = ConnectionManager(MemoryFanoutAdapter())
    manager.connect(socket, user, session)
    manager.navigation = NavigationWatches(manager, verifier)
    return server, decision, verifier, socket, manager


async def subscribe(h):
    server, _, _, socket, manager = h
    await manager.navigation.command(
        socket, {"type": "server.navigation.subscribe.v1", "server_id": str(server)}
    )


async def test_zero_role_watch_receives_content_free_changes_and_stays_subscribed():
    h = harness()
    server, decision, verifier, socket, manager = h
    await subscribe(h)
    verifier.get_navigation_membership.return_value = decision.model_copy(
        update={"access_version": "2"}
    )
    await manager.handle_navigation_changed(server, 2)
    await manager.handle_navigation_changed(server, 1)
    await manager.handle_navigation_changed(server, 2)
    frames = [call.args[0] for call in socket.send_json.await_args_list]
    assert [frame["type"] for frame in frames] == [
        "server.navigation.ready.v1",
        "server.navigation.invalidated.v1",
    ]
    assert frames[-1] == {
        "type": "server.navigation.invalidated.v1",
        "server_id": str(server),
        "access_version": "2",
    }
    assert socket in manager.navigation.watches
    assert verifier.get_navigation_membership.await_count == 2


async def test_change_during_admission_is_delivered_after_ready():
    h = harness()
    server, decision, verifier, socket, manager = h
    entered, release = asyncio.Event(), asyncio.Event()

    async def delayed(*_):
        entered.set()
        await release.wait()
        return decision

    verifier.get_navigation_membership.side_effect = delayed
    admission = asyncio.create_task(subscribe(h))
    await entered.wait()
    invalidation = asyncio.create_task(manager.handle_navigation_changed(server, 2))
    await asyncio.sleep(0)
    release.set()
    await asyncio.gather(admission, invalidation)
    frames = [call.args[0] for call in socket.send_json.await_args_list]
    assert [frame["type"] for frame in frames] == [
        "server.navigation.ready.v1",
        "server.navigation.invalidated.v1",
    ]
    assert frames[-1]["access_version"] == "2"


async def test_foreign_server_does_not_notify_or_query():
    h = harness()
    await subscribe(h)
    _, _, verifier, socket, manager = h
    await manager.handle_navigation_changed(uuid4(), 2)
    assert verifier.get_navigation_membership.await_count == 1
    assert socket.send_json.await_count == 1


@pytest.mark.parametrize("replacement", [False, True])
async def test_missing_or_replaced_membership_retires_watch(replacement):
    h = harness()
    server, decision, verifier, socket, manager = h
    await subscribe(h)
    verifier.get_navigation_membership.return_value = (
        decision.model_copy(update={"membership_id": uuid4()}) if replacement else None
    )
    await manager.handle_navigation_changed(server, 2)
    assert socket not in manager.navigation.watches
    assert socket.send_json.await_args.args[0]["code"] == "forbidden"


async def test_provider_outage_propagates_for_broker_retry():
    h = harness()
    server, _, verifier, socket, manager = h
    await subscribe(h)
    verifier.get_navigation_membership.side_effect = ChannelAccessUnavailable("unavailable")
    with pytest.raises(ChannelAccessUnavailable):
        await manager.handle_navigation_changed(server, 2)
    assert socket in manager.navigation.watches
    verifier.get_navigation_membership.side_effect = None
    await manager.handle_navigation_changed(server, 2)
    assert socket.send_json.await_args.args[0]["access_version"] == "2"


async def test_disconnect_during_admission_cannot_send_ready():
    h = harness()
    _, decision, verifier, socket, manager = h
    entered, release = asyncio.Event(), asyncio.Event()

    async def delayed(*_):
        entered.set()
        await release.wait()
        return decision

    verifier.get_navigation_membership.side_effect = delayed
    admission = asyncio.create_task(subscribe(h))
    await entered.wait()
    await manager.disconnect(socket)
    release.set()
    await admission
    socket.send_json.assert_not_awaited()
    assert not manager.navigation.watches


async def test_suspension_closes_navigation_only_socket():
    h = harness()
    server, _, _, socket, manager = h
    await subscribe(h)
    await manager.handle_server_access_changed(server, suspended=True, access_version=2)
    assert socket not in manager.navigation.watches
    socket.close.assert_awaited_once_with(code=1008)


async def test_write_failure_retires_the_watch():
    h = harness()
    _, _, _, socket, manager = h
    socket.send_json.side_effect = OSError("disconnected")
    await subscribe(h)
    assert not manager.navigation.watches
    socket.close.assert_awaited_once_with(code=1011)


def role_event():
    return {
        "id": str(uuid4()),
        "type": "servers.permissions_changed.v1",
        "occurred_at": datetime.now(UTC).isoformat(),
        "payload": {
            "server_id": str(uuid4()),
            "access_version": 9223372036854775807,
            "actor_id": str(uuid4()),
            "changed_at": datetime.now(UTC).isoformat(),
        },
    }


def test_role_payload_is_not_confused_with_mute_or_a_permission_result():
    event = role_event()
    parsed = PermissionsChangedEventEnvelope.model_validate(event)
    assert isinstance(parsed.payload, RolePermissionsChangedPayload)
    event["payload"]["user_id"] = str(uuid4())
    with pytest.raises(ValidationError):
        PermissionsChangedEventEnvelope.model_validate(event)


@pytest.mark.parametrize("version", [True, "2", 0, 1.5, 9223372036854775808])
def test_role_payload_rejects_invalid_versions(version):
    event = role_event()
    event["payload"]["access_version"] = version
    with pytest.raises(ValidationError):
        PermissionsChangedEventEnvelope.model_validate(event)


def test_duplicate_security_fields_are_rejected():
    with pytest.raises(ValueError):
        _unique_event_object([("server_id", "first"), ("server_id", "second")])


async def test_role_event_dispatch_refreshes_navigation_without_mute_voice_handler():
    consumer = object.__new__(RabbitMQRevocationConsumer)
    consumer._handler = SimpleNamespace(
        handle_navigation_changed=AsyncMock(), handle_permissions_changed=AsyncMock()
    )
    event = PermissionsChangedEventEnvelope.model_validate(role_event())
    await consumer._apply_permissions_changed(event)
    consumer._handler.handle_navigation_changed.assert_awaited_once_with(
        event.payload.server_id, event.payload.access_version
    )
    consumer._handler.handle_permissions_changed.assert_not_awaited()


async def test_mute_dispatch_preserves_voice_revalidation_and_refreshes_navigation():
    event = role_event()
    event["payload"].update(
        user_id=str(uuid4()),
        membership_id=str(uuid4()),
        permissions=["send_messages", "speak"],
        restricted=True,
    )
    parsed = PermissionsChangedEventEnvelope.model_validate(event)
    assert isinstance(parsed.payload, PermissionsChangedPayload)
    consumer = object.__new__(RabbitMQRevocationConsumer)
    consumer._handler = SimpleNamespace(
        handle_navigation_changed=AsyncMock(), handle_permissions_changed=AsyncMock()
    )
    await consumer._apply_permissions_changed(parsed)
    consumer._handler.handle_permissions_changed.assert_awaited_once_with(
        parsed.payload.user_id, parsed.payload.server_id
    )
    consumer._handler.handle_navigation_changed.assert_awaited_once()
