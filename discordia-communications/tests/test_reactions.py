"""Verify reaction policy, emoji identity, correlated transport and live ordering."""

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
from app.modules.messages.exceptions import MessageAccessDeniedError, MessageNotFoundError
from app.modules.messages.history_repository import _summary_emoji
from app.modules.messages.mentions import extract_mention_targets
from app.modules.messages.reaction_schemas import (
    CustomReactionEmoji,
    ReactionAck,
    ReactionCommand,
    ReactionState,
    ReactionSummary,
    ReactionUpdatedEvent,
    UnicodeReactionEmoji,
)
from app.modules.messages.reaction_service import (
    ReactionService,
    ReactionSuspended,
    ReactionUnavailable,
)
from app.modules.messages.schemas import validate_message_content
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
    assert UnicodeReactionEmoji(kind="unicode", value=text).value == canonical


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
        UnicodeReactionEmoji(kind="unicode", value=text)


def test_custom_command_carries_only_an_emoji_id_and_no_client_actor():
    emoji_id = uuid4()
    cmd = command(emoji={"kind": "custom", "id": str(emoji_id)})
    assert cmd.emoji.id == emoji_id and cmd.emoji.key == f"custom:{emoji_id}"
    for invalid in (
        {"kind": "custom", "value": "👍"},
        {"kind": "custom", "id": str(emoji_id), "name": "party_cat"},
        {"kind": "custom", "id": "party_cat"},
        {"kind": "custom"},
        {"kind": "unicode", "id": str(emoji_id)},
        {"kind": "sticker", "id": str(emoji_id)},
    ):
        with pytest.raises(ValidationError):
            command(emoji=invalid)
    with pytest.raises(ValidationError):
        command(user_id=str(uuid4()))


@pytest.mark.parametrize("name", ["a", "x" * 33, "party-cat", "party cat", "", "ñandú", 7])
def test_custom_result_names_follow_the_servers_pattern(name):
    with pytest.raises(ValidationError):
        CustomReactionEmoji(kind="custom", id=uuid4(), name=name)


def test_custom_ack_event_and_history_shapes_include_the_stored_name():
    cmd, user, emoji_id = command(), uuid4(), uuid4()
    emoji = {"kind": "custom", "id": str(emoji_id), "name": "party_cat"}
    saved = ReactionState(**{**state(cmd, user).model_dump(), "emoji": emoji})
    ack = ReactionAck(**saved.model_dump(), request_id=cmd.request_id).model_dump(mode="json")
    event = ReactionUpdatedEvent(**saved.model_dump()).model_dump(mode="json")
    assert ack["emoji"] == event["emoji"] == emoji
    summary = ReactionSummary(
        emoji=_summary_emoji(f"custom:{emoji_id}", "party_cat"), count=1, reacted_by_me=True
    )
    assert summary.model_dump(mode="json")["emoji"] == emoji
    unicode = ReactionSummary(emoji=_summary_emoji("👍", None), count=2, reacted_by_me=False)
    assert unicode.model_dump(mode="json")["emoji"] == {"kind": "unicode", "value": "👍"}
    with pytest.raises(ValidationError):
        ReactionSummary(
            emoji=_summary_emoji(f"custom:{emoji_id}", None), count=1, reacted_by_me=True
        )


def test_custom_emoji_message_tokens_remain_plain_text():
    token = f"hi <:party_cat:{uuid4()}> <@{uuid4()}>"
    assert validate_message_content(token) == token
    assert [target.kind for target in extract_mention_targets(token)] == ["user"]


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
    verifier.resolve_custom_emoji.assert_not_awaited()
    writer.mutate.assert_awaited_once_with(cmd, user, server, None)


async def test_custom_add_checks_emoji_in_the_admitted_server_after_the_grant():
    cmd, user, server = command(emoji={"kind": "custom", "id": str(uuid4())}), uuid4(), uuid4()
    calls, verifier, writer = [], AsyncMock(), AsyncMock()

    async def admit(*_args, **_kwargs):
        calls.append("admission")
        return ChannelAccessAdmission(server, 2)

    async def decide(*_args):
        calls.append("emoji")
        return "party_cat"

    verifier.resolve_reaction_admission.side_effect = admit
    verifier.resolve_custom_emoji.side_effect = decide
    await ReactionService(writer, verifier, ConnectionManager(MemoryFanoutAdapter())).execute(
        cmd, user
    )
    assert calls == ["admission", "emoji"]
    verifier.resolve_reaction_admission.assert_awaited_once_with(user, cmd.channel_id, adding=True)
    verifier.resolve_custom_emoji.assert_awaited_once_with(server, cmd.emoji.id)
    writer.mutate.assert_awaited_once_with(cmd, user, server, "party_cat")


async def test_custom_remove_never_requires_the_emoji_to_exist():
    cmd = command("remove_reaction", emoji={"kind": "custom", "id": str(uuid4())})
    user, server, verifier, writer = uuid4(), uuid4(), AsyncMock(), AsyncMock()
    verifier.resolve_reaction_admission.return_value = ChannelAccessAdmission(server, 2)
    await ReactionService(writer, verifier, ConnectionManager(MemoryFanoutAdapter())).execute(
        cmd, user
    )
    verifier.resolve_reaction_admission.assert_awaited_once_with(user, cmd.channel_id, adding=False)
    verifier.resolve_custom_emoji.assert_not_awaited()
    writer.mutate.assert_awaited_once_with(cmd, user, server, None)


@pytest.mark.parametrize(
    "decision,error",
    [
        (None, MessageNotFoundError),
        (ChannelAccessUnavailable("private provider failure"), ChannelAccessUnavailable),
    ],
)
async def test_unavailable_custom_emoji_never_writes(decision, error):
    cmd = command(emoji={"kind": "custom", "id": str(uuid4())})
    verifier, writer = AsyncMock(), AsyncMock()
    verifier.resolve_reaction_admission.return_value = ChannelAccessAdmission(uuid4(), 2)
    if isinstance(decision, Exception):
        verifier.resolve_custom_emoji.side_effect = decision
    else:
        verifier.resolve_custom_emoji.return_value = decision
    with pytest.raises(error):
        await ReactionService(writer, verifier, ConnectionManager(MemoryFanoutAdapter())).execute(
            cmd, uuid4()
        )
    writer.mutate.assert_not_awaited()


async def test_suspension_observed_during_emoji_decision_blocks_persistence():
    cmd, server = command(emoji={"kind": "custom", "id": str(uuid4())}), uuid4()
    manager = ConnectionManager(MemoryFanoutAdapter())
    verifier, writer = AsyncMock(), AsyncMock()
    verifier.resolve_reaction_admission.return_value = ChannelAccessAdmission(server, 2)

    async def suspend_while_waiting(*_args):
        await manager.handle_server_access_changed(server, suspended=True, access_version=3)
        return "party_cat"

    verifier.resolve_custom_emoji.side_effect = suspend_while_waiting
    try:
        with pytest.raises(ReactionSuspended):
            await ReactionService(writer, verifier, manager).execute(cmd, uuid4())
        writer.mutate.assert_not_awaited()
    finally:
        await manager.close()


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


async def test_provider_emoji_decision_uses_exact_internal_contract():
    server, emoji_id, seen = uuid4(), uuid4(), []

    def respond(request):
        import json

        seen.append((request.url.path, request.headers.get("X-Service-Authorization")))
        seen.append(json.loads(request.content))
        return httpx.Response(
            200, json={"allowed": True, "emoji_id": str(emoji_id), "name": "party_cat"}
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        verifier = HttpServersChannelAccessVerifier(
            ServersSettings(base_url="http://servers/", service_credential="test-only"), client
        )
        assert await verifier.resolve_custom_emoji(server, emoji_id) == "party_cat"
    assert seen == [
        ("/internal/v1/custom-emoji-decisions", "test-only"),
        {"server_id": str(server), "emoji_id": str(emoji_id)},
    ]


async def test_provider_emoji_absence_is_a_confirmed_denial():
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _: httpx.Response(404, json={"allowed": False}))
    ) as client:
        verifier = HttpServersChannelAccessVerifier(
            ServersSettings(base_url="http://servers"), client
        )
        assert await verifier.resolve_custom_emoji(uuid4(), uuid4()) is None


@pytest.mark.parametrize(
    "status,body",
    [
        (500, {"detail": "private"}),
        (403, {"detail": "bad credential"}),
        (200, {"allowed": True, "emoji_id": "other", "name": "party_cat"}),
        (200, {"allowed": True, "emoji_id": "same", "name": "party-cat"}),
        (200, {"allowed": True, "emoji_id": "same"}),
        (200, {"allowed": True, "emoji_id": "same", "name": "party_cat", "url": "x"}),
        (200, {"allowed": "true", "emoji_id": "same", "name": "party_cat"}),
    ],
)
async def test_provider_emoji_failure_or_malformed_reply_fails_closed(status, body):
    emoji_id = uuid4()
    if body.get("emoji_id") == "same":
        body = {**body, "emoji_id": str(emoji_id)}
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _: httpx.Response(status, json=body))
    ) as client:
        verifier = HttpServersChannelAccessVerifier(
            ServersSettings(base_url="http://servers"), client
        )
        with pytest.raises(ChannelAccessUnavailable):
            await verifier.resolve_custom_emoji(uuid4(), emoji_id)
    with pytest.raises(ChannelAccessUnavailable):
        await DefaultChannelAccessVerifier().resolve_custom_emoji(uuid4(), emoji_id)


async def test_missing_custom_emoji_reports_not_found_without_publishing(monkeypatch):
    monkeypatch.setattr(
        ReactionService, "execute", AsyncMock(side_effect=MessageNotFoundError("hidden"))
    )
    manager = SimpleNamespace(send_json=AsyncMock(), adapter=SimpleNamespace(publish=AsyncMock()))
    socket = SimpleNamespace(
        app=SimpleNamespace(state=SimpleNamespace(mongo_database=None, mongo_client=None))
    )
    cmd = command(emoji={"kind": "custom", "id": str(uuid4())})
    await handle_reaction(socket, uuid4(), cmd.model_dump(mode="json"), AsyncMock(), manager)
    error = manager.send_json.call_args.args[1]
    assert error["code"] == "not_found" and error["request_id"] == str(cmd.request_id)
    manager.adapter.publish.assert_not_awaited()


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
            writer.mutate.assert_awaited_once_with(cmd, user, server, None)
            manager.adapter.publish.assert_awaited_once()
            assert manager.send_json.call_args.args[1]["type"] == "message_reaction_ack"
            assert not manager.server_is_suspended(server)
    finally:
        release.set()
        if not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        await manager.close()
