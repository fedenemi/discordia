"""Focused authorization and WebSocket delivery tests for message deletion."""

import json
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi import WebSocketDisconnect

from app.core.config import ServersSettings
from app.integrations.channel_access import (
    DefaultChannelAccessVerifier,
    HttpServersChannelAccessVerifier,
)
from app.modules.messages.exceptions import (
    MessageAccessDeniedError,
    MessageDeleteUnavailableError,
    MessageNotFoundError,
)
from app.modules.messages.schemas import DeleteMessageCommand, MessageResult
from app.modules.messages.service import MessageService
from app.modules.realtime.adapter import FanoutPublishError
from app.modules.realtime.manager import ConnectionManager
from app.modules.realtime.router import _handle_delete_message
from app.modules.realtime.schemas import DeleteMessageCommand as RealtimeDeleteMessageCommand
from app.modules.realtime.schemas import MessageDeleteAckEvent


class _WebSocketStub:
    def __init__(self, send_json: AsyncMock) -> None:
        self.send_json = send_json


def _tombstone(channel_id: UUID, message_id: UUID, author_id: UUID) -> MessageResult:
    return MessageResult(
        id=message_id,
        server_id=uuid4(),
        channel_id=channel_id,
        author_id=author_id,
        client_message_id=uuid4(),
        sequence=7,
        content=None,
        created_at=datetime(2026, 9, 15, tzinfo=UTC),
        revision=1,
        deleted_at=datetime(2026, 9, 16, tzinfo=UTC),
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("status, allowed", [(200, True), (404, False), (422, False), (503, False)])
async def test_servers_moderation_client_uses_real_permission_contract(
    status: int, allowed: bool
) -> None:
    user_id, channel_id, server_id = (uuid4() for _ in range(3))

    def respond(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/internal/v1/channel-access-decisions"
        assert json.loads(request.content) == {
            "user_id": str(user_id),
            "channel_id": str(channel_id),
            "server_id": str(server_id),
            "permission": "manage_messages",
        }
        return httpx.Response(status, json={"allowed": True})

    settings = ServersSettings(base_url="http://servers:8000", service_credential="test-token")
    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        verifier = HttpServersChannelAccessVerifier(settings, client=client)
        assert await verifier.can_manage_messages(user_id, channel_id, server_id) is allowed


@pytest.mark.asyncio
@pytest.mark.parametrize("is_author", [True, False])
async def test_delete_author_or_moderator_uses_current_servers_decision(is_author: bool) -> None:
    requester_id, channel_id, message_id, server_id = (uuid4() for _ in range(4))
    author_id = requester_id if is_author else uuid4()
    repository = SimpleNamespace(
        get_delete_target=AsyncMock(return_value=(author_id, server_id)),
        delete_message=AsyncMock(return_value=_tombstone(channel_id, message_id, author_id)),
    )
    verifier = SimpleNamespace(
        can_view_channel=AsyncMock(return_value=True),
        can_manage_messages=AsyncMock(return_value=True),
    )
    command = DeleteMessageCommand(
        channel_id=channel_id, message_id=message_id, requester_id=requester_id
    )

    result = await MessageService(repository=repository).delete_message(command, verifier)

    assert result.content is None and result.deleted_at is not None
    verifier.can_view_channel.assert_awaited_once_with(requester_id, channel_id)
    if is_author:
        verifier.can_manage_messages.assert_not_awaited()
    else:
        verifier.can_manage_messages.assert_awaited_once_with(requester_id, channel_id, server_id)
    repository.delete_message.assert_awaited_once_with(command)


@pytest.mark.asyncio
async def test_delete_denies_lost_access_and_foreign_message() -> None:
    requester_id, channel_id, message_id, server_id = (uuid4() for _ in range(4))
    repository = SimpleNamespace(
        get_delete_target=AsyncMock(return_value=(uuid4(), server_id)),
        delete_message=AsyncMock(),
    )
    verifier = SimpleNamespace(
        can_view_channel=AsyncMock(return_value=False),
        can_manage_messages=AsyncMock(return_value=False),
    )
    service = MessageService(repository=repository)
    command = DeleteMessageCommand(
        channel_id=channel_id, message_id=message_id, requester_id=requester_id
    )

    with pytest.raises(MessageAccessDeniedError):
        await service.delete_message(command, verifier)
    repository.get_delete_target.assert_not_awaited()

    verifier.can_view_channel.return_value = True
    with pytest.raises(MessageNotFoundError):
        await service.delete_message(command, verifier)
    verifier.can_manage_messages.assert_awaited_once_with(requester_id, channel_id, server_id)
    repository.delete_message.assert_not_awaited()


@pytest.mark.asyncio
async def test_delete_retry_republishes_same_tombstone_after_fanout_failure() -> None:
    requester_id, channel_id, message_id = (uuid4() for _ in range(3))
    tombstone = _tombstone(channel_id, message_id, requester_id)
    websocket = _WebSocketStub(AsyncMock())
    verifier = SimpleNamespace()
    service = SimpleNamespace(delete_message=AsyncMock(return_value=tombstone))
    adapter = SimpleNamespace(
        publish=AsyncMock(side_effect=[FanoutPublishError("broker unavailable"), None])
    )
    manager = ConnectionManager(adapter)
    command = {
        "type": "delete_message",
        "channel_id": str(channel_id),
        "message_id": str(message_id),
    }

    await _handle_delete_message(websocket, requester_id, command, verifier, service, manager)
    await _handle_delete_message(websocket, requester_id, command, verifier, service, manager)

    assert service.delete_message.await_count == 2
    assert adapter.publish.await_count == 2
    first_event = json.loads(adapter.publish.await_args_list[0].args[1])
    second_event = json.loads(adapter.publish.await_args_list[1].args[1])
    assert first_event == second_event
    assert first_event["type"] == "message_deleted"
    assert first_event["message"]["content"] is None
    assert first_event["message"]["revision"] == 1
    sent = [call.args[0] for call in websocket.send_json.await_args_list]
    assert [item["type"] for item in sent] == [
        "message_delete_ack",
        "error",
        "message_delete_ack",
    ]
    assert sent[1]["code"] == "delivery_unavailable"
    internal_command = service.delete_message.await_args_list[0].args[0]
    assert internal_command.requester_id == requester_id


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "failure, code",
    [
        (MessageAccessDeniedError(), "forbidden"),
        (MessageNotFoundError(), "not_found"),
        (MessageDeleteUnavailableError(), "delete_unavailable"),
    ],
)
async def test_delete_transport_maps_safe_errors(failure: Exception, code: str) -> None:
    requester_id, channel_id, message_id = (uuid4() for _ in range(3))
    websocket = _WebSocketStub(AsyncMock())
    service = SimpleNamespace(delete_message=AsyncMock(side_effect=failure))
    adapter = SimpleNamespace(publish=AsyncMock())

    await _handle_delete_message(
        websocket,
        requester_id,
        {"type": "delete_message", "channel_id": str(channel_id), "message_id": str(message_id)},
        SimpleNamespace(),
        service,
        ConnectionManager(adapter),
    )

    assert websocket.send_json.await_args.args[0]["code"] == code
    adapter.publish.assert_not_awaited()


@pytest.mark.asyncio
async def test_standalone_verifier_does_not_grant_moderation() -> None:
    assert not await DefaultChannelAccessVerifier().can_manage_messages(uuid4(), uuid4(), uuid4())


@pytest.mark.asyncio
async def test_delete_publishes_after_requester_socket_closes() -> None:
    requester_id, channel_id, message_id = (uuid4() for _ in range(3))
    websocket = _WebSocketStub(AsyncMock(side_effect=WebSocketDisconnect(code=1006)))
    service = SimpleNamespace(
        delete_message=AsyncMock(return_value=_tombstone(channel_id, message_id, requester_id))
    )
    adapter = SimpleNamespace(publish=AsyncMock())
    command = {
        "type": "delete_message",
        "channel_id": str(channel_id),
        "message_id": str(message_id),
    }

    with pytest.raises(WebSocketDisconnect):
        await _handle_delete_message(
            websocket,
            requester_id,
            command,
            SimpleNamespace(),
            service,
            ConnectionManager(adapter),
        )
    adapter.publish.assert_awaited_once()


def test_delete_contract_rejects_spoofed_identity_and_active_ack() -> None:
    requester_id, channel_id, message_id = (uuid4() for _ in range(3))
    with pytest.raises(ValueError, match="extra_forbidden"):
        RealtimeDeleteMessageCommand.model_validate(
            {
                "type": "delete_message",
                "channel_id": str(channel_id),
                "message_id": str(message_id),
                "requester_id": str(requester_id),
            }
        )
    active = _tombstone(channel_id, message_id, requester_id).model_copy(
        update={"content": "Visible", "deleted_at": None, "revision": 0}
    )
    with pytest.raises(ValueError, match="tombstone"):
        MessageDeleteAckEvent(message=active)
