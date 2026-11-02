"""Verify reaction policy, Unicode identity, correlated transport and live ordering."""

from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import pytest
from fastapi import WebSocketDisconnect
from pydantic import ValidationError

from app.core.config import ServersSettings
from app.integrations.channel_access import (
    ChannelAccessAdmission,
    ChannelAccessUnavailable,
    DefaultChannelAccessVerifier,
    HttpServersChannelAccessVerifier,
)
from app.modules.messages.exceptions import MessageAccessDeniedError
from app.modules.messages.reaction_schemas import (
    ReactionCommand,
    ReactionEmoji,
    ReactionState,
    ReactionUpdatedEvent,
)
from app.modules.messages.reaction_service import ReactionService, ReactionUnavailable
from app.modules.realtime.adapter import FanoutPublishError, MemoryFanoutAdapter
from app.modules.realtime.manager import ConnectionManager, LiveSequenceGapError
from app.modules.realtime.reactions import handle_reaction


def command(kind="add_reaction", **changes):
    return ReactionCommand.model_validate(
        {
            "type": kind,
            "request_id": uuid4(),
            "channel_id": uuid4(),
            "message_id": uuid4(),
            "emoji": {"kind": "unicode", "value": "👍"},
            **changes,
        }
    )


def state(cmd, user):
    return ReactionState(
        channel_id=cmd.channel_id,
        message_id=cmd.message_id,
        sequence=1,
        emoji=cmd.emoji,
        count=2,
        user_id=user,
        reacted_by_user=True,
        reactions_revision=4,
    )


@pytest.mark.parametrize(
    "text,canonical",
    [
        ("❤", "❤️"),
        ("❤️", "❤️"),
        ("👍", "👍"),
        ("👍🏽", "👍🏽"),
        ("👨‍👩‍👧‍👦", "👨‍👩‍👧‍👦"),
        ("👩‍⚕", "👩‍⚕️"),
        ("👩🏽‍⚕", "👩🏽‍⚕️"),
        ("🇦🇷", "🇦🇷"),
        ("1⃣", "1️⃣"),
    ],
)
def test_complete_emoji_identity(text, canonical):
    assert ReactionEmoji(kind="unicode", value=text).value == canonical


@pytest.mark.parametrize(
    "text",
    [
        "",
        "hello",
        "👍👍",
        "🏽",
        "🦰",
        "🇦",
        "👨‍",
        "❤\ufe0f\ufe0f",
        "👍\ufe0f",
        "❤\ufe0e",
        ":thumbs_up:",
        "👨‍🚀‍🚀",
        "a",
        " ",
        "\x00",
    ],
)
def test_nonemoji_partial_and_component_values_are_rejected(text):
    with pytest.raises(ValidationError):
        ReactionEmoji(kind="unicode", value=text)


def test_no_custom_emoji_or_client_actor():
    with pytest.raises(ValidationError):
        command(emoji={"kind": "custom", "value": "👍"})
    with pytest.raises(ValidationError):
        command(user_id=str(uuid4()))


@pytest.mark.parametrize("kind", ["add_reaction", "remove_reaction"])
async def test_policy_uses_current_admission_and_handshake_actor(kind):
    cmd, user, server = command(kind), uuid4(), uuid4()
    verifier, writer = AsyncMock(), AsyncMock()
    verifier.resolve_reaction_admission.return_value = ChannelAccessAdmission(server, 2)
    await ReactionService(writer, verifier, ConnectionManager(MemoryFanoutAdapter())).execute(
        cmd, user
    )
    verifier.resolve_reaction_admission.assert_awaited_once_with(
        user, cmd.channel_id, adding=kind == "add_reaction"
    )
    writer.mutate.assert_awaited_once_with(cmd, user, server)


@pytest.mark.parametrize("outage", [False, True])
async def test_denial_and_outage_never_write(outage):
    verifier, writer = AsyncMock(), AsyncMock()
    verifier.resolve_reaction_admission.return_value = None
    if outage:
        verifier.resolve_reaction_admission.side_effect = ChannelAccessUnavailable(
            "private provider failure"
        )
    with pytest.raises(ChannelAccessUnavailable if outage else MessageAccessDeniedError):
        await ReactionService(writer, verifier, ConnectionManager(MemoryFanoutAdapter())).execute(
            command(), uuid4()
        )
    writer.mutate.assert_not_awaited()
    assert (
        await DefaultChannelAccessVerifier().resolve_reaction_admission(
            uuid4(), uuid4(), adding=True
        )
        is None
    )


@pytest.mark.parametrize("adding,permission", [(True, "add_reactions"), (False, "view_channels")])
async def test_provider_uses_exact_permission(adding, permission):
    server = uuid4()
    seen = []

    def respond(request):
        import json

        seen.append(json.loads(request.content))
        return httpx.Response(
            200,
            json={
                "allowed": True,
                "server_id": str(server),
                "membership_id": str(uuid4()),
                "access_version": 2,
                "text_channel": True,
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        verifier = HttpServersChannelAccessVerifier(
            ServersSettings(base_url="http://servers"), client
        )
        admission = await verifier.resolve_reaction_admission(uuid4(), uuid4(), adding=adding)
    assert admission.server_id == server
    assert seen[0]["permission"] == permission


@pytest.mark.parametrize(
    "body",
    [
        {"allowed": True},
        {"allowed": True, "text_channel": "true"},
        {"allowed": True, "text_channel": True, "server_id": str(uuid4()), "access_version": 0},
    ],
)
async def test_incomplete_provider_response_fails_closed(body):
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _: httpx.Response(200, json=body))
    ) as client:
        verifier = HttpServersChannelAccessVerifier(
            ServersSettings(base_url="http://servers"), client
        )
        with pytest.raises(ChannelAccessUnavailable):
            await verifier.resolve_reaction_admission(uuid4(), uuid4(), adding=True)


@pytest.mark.parametrize(
    "disconnected,publish_failed", [(False, False), (True, False), (False, True)]
)
async def test_commit_ack_and_publication_survive_sender_or_broker_failure(
    monkeypatch, disconnected, publish_failed
):
    cmd, user = command(), uuid4()
    saved = state(cmd, user)
    execute = AsyncMock(return_value=saved)
    monkeypatch.setattr(ReactionService, "execute", execute)
    websocket = SimpleNamespace(
        app=SimpleNamespace(state=SimpleNamespace(mongo_database=None, mongo_client=None))
    )
    manager = SimpleNamespace(send_json=AsyncMock(), adapter=SimpleNamespace(publish=AsyncMock()))
    if disconnected:
        manager.send_json.side_effect = WebSocketDisconnect()
    if publish_failed:
        manager.adapter.publish.side_effect = FanoutPublishError("broker down")
    if disconnected:
        with pytest.raises(WebSocketDisconnect):
            await handle_reaction(websocket, user, cmd.model_dump(), AsyncMock(), manager)
    else:
        await handle_reaction(websocket, user, cmd.model_dump(), AsyncMock(), manager)
    manager.adapter.publish.assert_awaited_once()
    ack = manager.send_json.call_args_list[0].args[1]
    assert ack["type"] == "message_reaction_ack" and ack["request_id"] == str(cmd.request_id)
    assert "reacted_by_me" not in manager.adapter.publish.call_args.args[1]
    if publish_failed:
        assert manager.send_json.call_args.args[1]["code"] == "delivery_unavailable"
        assert manager.send_json.call_args.args[1]["request_id"] == str(cmd.request_id)


async def test_unavailable_storage_does_not_publish(monkeypatch):
    monkeypatch.setattr(
        ReactionService, "execute", AsyncMock(side_effect=ReactionUnavailable("details"))
    )
    manager = SimpleNamespace(send_json=AsyncMock(), adapter=SimpleNamespace(publish=AsyncMock()))
    socket = SimpleNamespace(
        app=SimpleNamespace(state=SimpleNamespace(mongo_database=None, mongo_client=None))
    )
    cmd = command()
    await handle_reaction(socket, uuid4(), cmd.model_dump(), AsyncMock(), manager)
    assert manager.send_json.call_args.args[1]["code"] == "reaction_unavailable"
    manager.adapter.publish.assert_not_awaited()


async def test_reaction_events_preserve_creation_cursor_and_check_access():
    cmd, user = command(), uuid4()
    event = ReactionUpdatedEvent(**state(cmd, user).model_dump())
    manager = ConnectionManager(MemoryFanoutAdapter())
    manager._check_channel_access = AsyncMock(return_value=True)
    subscription = SimpleNamespace(
        websocket=SimpleNamespace(send_text=AsyncMock()), last_sequence=12
    )
    await manager._deliver(cmd.channel_id, subscription, event.model_dump_json())
    assert subscription.last_sequence == 12
    subscription.websocket.send_text.assert_awaited_once()
    manager._check_channel_access.return_value = False
    await manager._deliver(cmd.channel_id, subscription, event.model_dump_json())
    assert subscription.websocket.send_text.await_count == 1
    with pytest.raises(LiveSequenceGapError):
        await manager._deliver(uuid4(), subscription, event.model_dump_json())


async def test_invalid_command_correlates_valid_request_id_without_writing():
    cmd = command().model_dump(mode="json")
    manager = SimpleNamespace(send_json=AsyncMock(), adapter=SimpleNamespace(publish=AsyncMock()))
    await handle_reaction(object(), uuid4(), {**cmd, "user_id": str(uuid4())}, AsyncMock(), manager)
    error = manager.send_json.call_args.args[1]
    assert error["code"] == "invalid_format" and error["request_id"] == cmd["request_id"]
    manager.adapter.publish.assert_not_awaited()


@pytest.mark.parametrize("kind", ["add_reaction", "remove_reaction"])
@pytest.mark.parametrize("grant_version", [9, 10, 11])
async def test_suspension_arriving_during_authorization_fences_reaction(
    monkeypatch, kind, grant_version
):
    """Older/equal in-flight grants cannot write or publish; newer grants can heal."""
    import asyncio

    cmd, user, server = command(kind), uuid4(), uuid4()
    manager = ConnectionManager(MemoryFanoutAdapter())
    manager.send_json = AsyncMock()
    manager.adapter.publish = AsyncMock()
    writer, verifier = AsyncMock(), AsyncMock()
    writer.mutate.return_value = state(cmd, user)
    started, release = asyncio.Event(), asyncio.Event()

    async def authorize(*args, **kwargs):
        started.set()
        await release.wait()
        return ChannelAccessAdmission(server, grant_version)

    verifier.resolve_reaction_admission.side_effect = authorize
    monkeypatch.setattr("app.modules.realtime.reactions.ReactionRepository", lambda *args: writer)
    socket = SimpleNamespace(
        app=SimpleNamespace(state=SimpleNamespace(mongo_database=None, mongo_client=None))
    )
    task = asyncio.create_task(handle_reaction(socket, user, cmd.model_dump(), verifier, manager))
    try:
        await asyncio.wait_for(started.wait(), 1)
        await manager.handle_server_access_changed(server, suspended=True, access_version=10)
        release.set()
        await asyncio.wait_for(task, 1)
        if grant_version <= 10:
            writer.mutate.assert_not_awaited()
            manager.adapter.publish.assert_not_awaited()
            error = manager.send_json.call_args.args[1]
            assert error["code"] == "server_suspended"
            assert error["server_id"] == str(server)
            assert error["channel_id"] == str(cmd.channel_id)
            assert error["request_id"] == str(cmd.request_id)
            assert manager.server_is_suspended(server)
        else:
            writer.mutate.assert_awaited_once_with(cmd, user, server)
            manager.adapter.publish.assert_awaited_once()
            assert manager.send_json.call_args.args[1]["type"] == "message_reaction_ack"
            assert not manager.server_is_suspended(server)
    finally:
        release.set()
        if not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        await manager.close()
