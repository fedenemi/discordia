"""Exercise filtering failures at the channel command boundary."""

from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import pytest

from app.integrations.channel_access import ChannelAccessAdmission, ChannelAccessUnavailable
from app.modules.messages.forbidden_words import ForbiddenWordError, MessageFilterUnavailable
from app.modules.realtime.router import _handle_edit_message, _handle_send_message


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", [ForbiddenWordError(), MessageFilterUnavailable()])
@pytest.mark.parametrize("edit", [False, True])
async def test_filter_error_has_correlation_and_does_not_write(failure, edit):
    server_id, channel_id, operation_id, author_id = (uuid4() for _ in range(4))
    manager = SimpleNamespace(
        send_json=AsyncMock(),
        server_is_suspended=Mock(return_value=False),
        server_is_deleted=AsyncMock(return_value=False),
        observe_server_access_grant=AsyncMock(),
    )
    verifier = SimpleNamespace(
        resolve_send_admission=AsyncMock(return_value=ChannelAccessAdmission(server_id, 1)),
        resolve_message_view_admission=AsyncMock(return_value=ChannelAccessAdmission(server_id, 1)),
    )
    service = SimpleNamespace(
        find_send_retry=AsyncMock(return_value=None),
        edit_target_server=AsyncMock(return_value=server_id),
        check_message_filter=AsyncMock(side_effect=failure),
        persist_channel_message=AsyncMock(),
        edit_message=AsyncMock(),
    )
    data = {
        "type": "edit_message" if edit else "send_message",
        "channel_id": str(channel_id),
        "content": "some content",
    }
    if edit:
        data["message_id"] = str(operation_id)
        handler = _handle_edit_message
    else:
        data.update(server_id=str(server_id), client_message_id=str(operation_id))
        handler = _handle_send_message
    await handler(object(), author_id, data, verifier, service, manager)
    error = manager.send_json.await_args.args[1]
    assert error["code"] == (
        "forbidden_word"
        if isinstance(failure, ForbiddenWordError)
        else "message_filter_unavailable"
    )
    assert error["channel_id"] == str(channel_id)
    assert error["message_id" if edit else "client_message_id"] == str(operation_id)
    assert "some content" not in str(error)
    service.persist_channel_message.assert_not_awaited()
    service.edit_message.assert_not_awaited()


@pytest.mark.asyncio
async def test_authorization_outage_is_correlated_and_does_not_filter():
    channel_id, server_id, operation_id = uuid4(), uuid4(), uuid4()
    verifier = SimpleNamespace(
        resolve_send_admission=AsyncMock(side_effect=ChannelAccessUnavailable())
    )
    manager = SimpleNamespace(send_json=AsyncMock())
    service = SimpleNamespace(check_message_filter=AsyncMock())
    await _handle_send_message(
        object(),
        uuid4(),
        {
            "type": "send_message",
            "channel_id": str(channel_id),
            "server_id": str(server_id),
            "client_message_id": str(operation_id),
            "content": "hello",
        },
        verifier,
        service,
        manager,
    )
    assert manager.send_json.await_args.args[1]["code"] == "message_filter_unavailable"
    service.check_message_filter.assert_not_awaited()


@pytest.mark.asyncio
async def test_suspension_during_filter_prevents_send():
    server_id, channel_id, operation_id = uuid4(), uuid4(), uuid4()
    manager = SimpleNamespace(
        send_json=AsyncMock(),
        server_is_suspended=Mock(side_effect=[False, True]),
        observe_server_access_grant=AsyncMock(),
        server_is_deleted=AsyncMock(return_value=False),
    )
    verifier = SimpleNamespace(
        resolve_send_admission=AsyncMock(return_value=ChannelAccessAdmission(server_id, 1))
    )
    service = SimpleNamespace(
        find_send_retry=AsyncMock(return_value=None),
        check_message_filter=AsyncMock(),
        resolve_mentions=AsyncMock(return_value=([], [])),
        persist_channel_message=AsyncMock(),
    )
    await _handle_send_message(
        object(),
        uuid4(),
        {
            "type": "send_message",
            "channel_id": str(channel_id),
            "server_id": str(server_id),
            "client_message_id": str(operation_id),
            "content": "hello",
        },
        verifier,
        service,
        manager,
    )
    service.persist_channel_message.assert_not_awaited()
    assert manager.send_json.await_args.args[1]["code"] == "server_suspended"


@pytest.mark.asyncio
async def test_confirmed_retry_bypasses_filter_and_republishes():
    from datetime import UTC, datetime

    from app.modules.messages.schemas import MessageResult

    server_id, channel_id, operation_id, author_id = (uuid4() for _ in range(4))
    saved = MessageResult(
        id=uuid4(),
        server_id=server_id,
        channel_id=channel_id,
        author_id=author_id,
        client_message_id=operation_id,
        sequence=1,
        content="old content",
        created_at=datetime.now(UTC),
    )
    manager = SimpleNamespace(
        send_json=AsyncMock(),
        server_is_suspended=Mock(return_value=False),
        server_is_deleted=AsyncMock(return_value=False),
        adapter=SimpleNamespace(publish=AsyncMock()),
    )
    verifier = SimpleNamespace(
        resolve_send_admission=AsyncMock(return_value=ChannelAccessAdmission(server_id, None))
    )
    service = SimpleNamespace(
        find_send_retry=AsyncMock(return_value=saved),
        check_message_filter=AsyncMock(),
        resolve_mentions=AsyncMock(return_value=([], [])),
        persist_channel_message=AsyncMock(return_value=saved),
    )
    await _handle_send_message(
        object(),
        author_id,
        {
            "type": "send_message",
            "channel_id": str(channel_id),
            "server_id": str(server_id),
            "client_message_id": str(operation_id),
            "content": "old content",
        },
        verifier,
        service,
        manager,
    )
    assert manager.send_json.await_args.args[1]["message"]["id"] == str(saved.id)
    service.check_message_filter.assert_not_awaited()
    service.persist_channel_message.assert_awaited_once()
    manager.adapter.publish.assert_awaited_once()


@pytest.mark.asyncio
async def test_suspension_during_deletion_fence_lookup_prevents_edit():
    server_id, channel_id, message_id, author_id = (uuid4() for _ in range(4))
    suspended = False

    async def deletion_lookup(_):
        nonlocal suspended
        suspended = True
        return False

    manager = SimpleNamespace(
        send_json=AsyncMock(),
        server_is_suspended=lambda _: suspended,
        server_is_deleted=AsyncMock(side_effect=deletion_lookup),
    )
    verifier = SimpleNamespace(
        resolve_message_view_admission=AsyncMock(return_value=ChannelAccessAdmission(server_id, 1))
    )
    service = SimpleNamespace(
        edit_target_server=AsyncMock(return_value=server_id),
        check_message_filter=AsyncMock(),
        resolve_mentions=AsyncMock(return_value=([], [])),
        edit_message=AsyncMock(),
    )
    await _handle_edit_message(
        object(),
        author_id,
        {
            "type": "edit_message",
            "channel_id": str(channel_id),
            "message_id": str(message_id),
            "content": "safe",
        },
        verifier,
        service,
        manager,
    )
    assert manager.send_json.await_args.args[1]["code"] == "server_suspended"
    service.edit_message.assert_not_awaited()
