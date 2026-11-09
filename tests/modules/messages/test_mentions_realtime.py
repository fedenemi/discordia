"""Exercise mention resolution and errors at the realtime WebSocket boundary."""

from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import pytest

from app.integrations.channel_access import ChannelAccessAdmission
from app.modules.messages.mentions import (
    MentionLimitExceededError,
    MentionRecipient,
    MentionsDeniedError,
    MentionsUnavailableError,
)
from app.modules.messages.schemas import MessageMentionResult, MessageResult
from app.modules.realtime.router import (
    _handle_delete_message,
    _handle_edit_message,
    _handle_send_message,
)
from tests.mention_fixtures import recipient


@pytest.fixture
def base_context():
    server_id = uuid4()
    channel_id = uuid4()
    author_id = uuid4()
    client_message_id = uuid4()

    manager = SimpleNamespace(
        send_json=AsyncMock(),
        server_is_suspended=Mock(return_value=False),
        server_is_deleted=AsyncMock(return_value=False),
        observe_server_access_grant=AsyncMock(),
        publish_channel_event=AsyncMock(),
        adapter=SimpleNamespace(publish=AsyncMock()),
    )
    verifier = SimpleNamespace(
        resolve_send_admission=AsyncMock(return_value=ChannelAccessAdmission(server_id, 1)),
        resolve_message_view_admission=AsyncMock(return_value=ChannelAccessAdmission(server_id, 1)),
        can_view_channel=AsyncMock(return_value=True),
    )
    service = SimpleNamespace(
        find_send_retry=AsyncMock(return_value=None),
        check_message_filter=AsyncMock(),
        resolve_mentions=AsyncMock(return_value=([], [])),
        persist_channel_message=AsyncMock(),
        edit_target_server=AsyncMock(return_value=server_id),
        edit_message=AsyncMock(),
        delete_message=AsyncMock(),
    )
    return SimpleNamespace(
        server_id=server_id,
        channel_id=channel_id,
        author_id=author_id,
        client_message_id=client_message_id,
        manager=manager,
        verifier=verifier,
        service=service,
    )


@pytest.mark.asyncio
async def test_send_message_with_mentions_success(base_context):
    ctx = base_context
    target_user_id = uuid4()
    recipient_user_id = uuid4()
    content = f"Hello <@{target_user_id}>"

    allowed_mentions = [MessageMentionResult(kind="user", target_id=target_user_id)]
    recipients = [recipient(recipient_user_id)]
    ctx.service.resolve_mentions = AsyncMock(
        return_value=(allowed_mentions, [MentionRecipient(**r) for r in recipients])
    )

    now = datetime.now(UTC)
    persisted = MessageResult(
        id=uuid4(),
        server_id=ctx.server_id,
        channel_id=ctx.channel_id,
        author_id=ctx.author_id,
        client_message_id=ctx.client_message_id,
        sequence=1,
        content=content,
        created_at=now,
        revision=0,
        mentions=allowed_mentions,
    )
    ctx.service.persist_channel_message = AsyncMock(return_value=persisted)

    data = {
        "type": "send_message",
        "server_id": str(ctx.server_id),
        "channel_id": str(ctx.channel_id),
        "client_message_id": str(ctx.client_message_id),
        "content": content,
    }

    await _handle_send_message(
        object(), ctx.author_id, data, ctx.verifier, ctx.service, ctx.manager
    )

    ctx.service.resolve_mentions.assert_awaited_once_with(
        ctx.author_id, ctx.server_id, ctx.channel_id, content
    )
    ctx.service.persist_channel_message.assert_awaited_once()
    cmd = ctx.service.persist_channel_message.await_args.args[0]
    assert cmd.mentions == allowed_mentions
    assert [r.model_dump() for r in cmd.recipients] == recipients

    # Sender ACK received
    ack = ctx.manager.send_json.await_args.args[1]
    assert ack["type"] == "message_ack"
    assert ack["client_message_id"] == str(ctx.client_message_id)
    assert len(ack["message"]["mentions"]) == 1
    assert ack["message"]["mentions"][0]["kind"] == "user"
    assert ack["message"]["mentions"][0]["target_id"] == str(target_user_id)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("side_effect", "expected_code", "channel_id_in_error", "expected_message"),
    [
        (MentionsUnavailableError("Servers timeout"), "mentions_unavailable", True, None),
        (MentionsDeniedError("Cannot send"), "forbidden", False, "Access denied to channel"),
        (
            MentionLimitExceededError("Message exceeds maximum of 20 distinct mention targets"),
            "validation_error",
            False,
            "Message exceeds maximum of 20 distinct mention targets",
        ),
    ],
    ids=["unavailable", "denied", "limit_exceeded"],
)
async def test_send_message_mention_errors(
    base_context,
    side_effect: Exception,
    expected_code: str,
    channel_id_in_error: bool,
    expected_message: str | None,
):
    ctx = base_context
    ctx.service.resolve_mentions = AsyncMock(side_effect=side_effect)

    data = {
        "type": "send_message",
        "server_id": str(ctx.server_id),
        "channel_id": str(ctx.channel_id),
        "client_message_id": str(ctx.client_message_id),
        "content": f"Hello <@{uuid4()}>",
    }

    await _handle_send_message(
        object(), ctx.author_id, data, ctx.verifier, ctx.service, ctx.manager
    )

    ctx.service.persist_channel_message.assert_not_awaited()
    err = ctx.manager.send_json.await_args.args[1]
    assert err["type"] == "error"
    assert err["code"] == expected_code
    if channel_id_in_error:
        assert err["channel_id"] == str(ctx.channel_id)
        assert err["client_message_id"] == str(ctx.client_message_id)
    if expected_message:
        assert err["message"] == expected_message


@pytest.mark.asyncio
async def test_send_message_retry_omits_mention_resolution(base_context):
    ctx = base_context
    now = datetime.now(UTC)
    persisted = MessageResult(
        id=uuid4(),
        server_id=ctx.server_id,
        channel_id=ctx.channel_id,
        author_id=ctx.author_id,
        client_message_id=ctx.client_message_id,
        sequence=1,
        content=f"Hello <@{uuid4()}>",
        created_at=now,
        revision=0,
        mentions=[],
    )
    ctx.service.find_send_retry = AsyncMock(return_value=persisted)
    ctx.service.persist_channel_message = AsyncMock(return_value=persisted)

    data = {
        "type": "send_message",
        "server_id": str(ctx.server_id),
        "channel_id": str(ctx.channel_id),
        "client_message_id": str(ctx.client_message_id),
        "content": persisted.content,
    }

    await _handle_send_message(
        object(), ctx.author_id, data, ctx.verifier, ctx.service, ctx.manager
    )

    ctx.service.resolve_mentions.assert_not_awaited()
    ctx.service.check_message_filter.assert_not_awaited()
    ctx.service.persist_channel_message.assert_awaited_once()

    ack = ctx.manager.send_json.await_args.args[1]
    assert ack["type"] == "message_ack"
    assert ack["client_message_id"] == str(ctx.client_message_id)


@pytest.mark.asyncio
async def test_edit_message_emits_updated_mentions(base_context):
    ctx = base_context
    message_id = uuid4()
    u1 = uuid4()
    now = datetime.now(UTC)

    edited_result = MessageResult(
        id=message_id,
        server_id=ctx.server_id,
        channel_id=ctx.channel_id,
        author_id=ctx.author_id,
        client_message_id=ctx.client_message_id,
        sequence=1,
        content=f"Edited <@{u1}>",
        created_at=now,
        edited_at=now,
        revision=1,
        mentions=[MessageMentionResult(kind="user", target_id=u1)],
    )
    ctx.service.edit_message = AsyncMock(return_value=edited_result)

    data = {
        "type": "edit_message",
        "channel_id": str(ctx.channel_id),
        "message_id": str(message_id),
        "content": f"Edited <@{u1}>",
    }

    await _handle_edit_message(
        object(), ctx.author_id, data, ctx.verifier, ctx.service, ctx.manager
    )

    ack = ctx.manager.send_json.await_args.args[1]
    assert ack["type"] == "message_edit_ack"
    assert ack["message"]["mentions"] == [{"kind": "user", "target_id": str(u1)}]


@pytest.mark.asyncio
async def test_delete_message_emits_empty_mentions(base_context):
    ctx = base_context
    message_id = uuid4()
    now = datetime.now(UTC)

    deleted_result = MessageResult(
        id=message_id,
        server_id=ctx.server_id,
        channel_id=ctx.channel_id,
        author_id=ctx.author_id,
        client_message_id=ctx.client_message_id,
        sequence=1,
        content=None,
        created_at=now,
        deleted_at=now,
        revision=1,
        mentions=[],
    )
    ctx.service.delete_message = AsyncMock(return_value=deleted_result)

    data = {
        "type": "delete_message",
        "channel_id": str(ctx.channel_id),
        "message_id": str(message_id),
    }

    await _handle_delete_message(
        object(), ctx.author_id, data, ctx.verifier, ctx.service, ctx.manager
    )

    ack = ctx.manager.send_json.await_args.args[1]
    assert ack["type"] == "message_delete_ack"
    assert ack["message"]["mentions"] == []
    assert ack["message"]["deleted_at"] is not None
