"""Enforce the authenticated WebSocket command boundary for channel messaging.

Gateway authenticates only the HTTP upgrade and injects trusted identity. This module
validates each command, asks Servers for current channel authorization, coordinates
durable MongoDB recovery with transient fan-out, and delegates process-local socket
ownership to :class:`ConnectionManager`. It never treats a valid session as channel
permission and never treats RabbitMQ as message history.
"""

import json
import logging
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, WebSocket, WebSocketDisconnect
from pydantic import ValidationError

from app.integrations.channel_access import (
    ChannelAccessAdmission,
    ChannelAccessUnavailable,
    ChannelAccessVerifier,
    get_channel_access_verifier,
)
from app.modules.calls.service import CallError
from app.modules.messages.deps import get_message_service
from app.modules.messages.direct_service import DirectError
from app.modules.messages.exceptions import (
    ChannelStreamFencedError,
    MessageAccessDeniedError,
    MessageDeleteUnavailableError,
    MessageEditUnavailableError,
    MessageNotFoundError,
    MessageValidationError,
    SequenceAllocationError,
    ServerStreamFencedError,
)
from app.modules.messages.forbidden_words import ForbiddenWordError, MessageFilterUnavailable
from app.modules.messages.mentions import (
    MentionLimitExceededError,
    MentionsDeniedError,
    MentionsUnavailableError,
)
from app.modules.messages.schemas import DeleteMessageCommand as InternalDeleteMessageCommand
from app.modules.messages.schemas import (
    EditMessageCommand as InternalEditMessageCommand,
)
from app.modules.messages.schemas import (
    MessageResult,
)
from app.modules.messages.schemas import (
    SendMessageCommand as InternalSendMessageCommand,
)
from app.modules.messages.service import MessageService
from app.modules.realtime.adapter import FanoutSubscriptionError
from app.modules.realtime.manager import (
    AlreadySubscribedError,
    ConnectionManager,
    ServerDeletedError,
    ServerSuspendedError,
)
from app.modules.realtime.publication import _acknowledge_and_publish
from app.modules.realtime.reactions import handle_reaction
from app.modules.realtime.schemas import (
    ChannelMessageEvent,
    ConnectedEvent,
    DeleteMessageCommand,
    EditMessageCommand,
    ErrorEvent,
    MentionsUnavailableErrorEvent,
    MessageAckEvent,
    MessageDeleteAckEvent,
    MessageDeletedEvent,
    MessageEditAckEvent,
    MessageUpdatedEvent,
    SendMessageCommand,
    ServerDeletedErrorEvent,
    ServerSuspendedErrorEvent,
    SubscribeCommand,
    SubscribedEvent,
)
from app.modules.realtime.voice import VoiceError
from app.modules.realtime.voice_schemas import (
    VoiceCommand,
    VoiceJoin,
    VoiceLeave,
    VoiceSetMicrophone,
    VoiceUnwatch,
    VoiceWatch,
)

logger = logging.getLogger(__name__)
router = APIRouter(tags=["realtime"])


async def _resolve_view_admission(
    verifier: ChannelAccessVerifier,
    user_id: UUID,
    channel_id: UUID,
) -> ChannelAccessAdmission | None:
    """Preserve unscoped test adapters while integrated admission returns ownership."""
    resolver = getattr(verifier, "resolve_view_admission", None)
    if resolver is not None:
        return await resolver(user_id, channel_id)
    if await verifier.can_view_channel(user_id, channel_id):
        return ChannelAccessAdmission(server_id=None, access_version=None)
    return None


def _notification_control_hint(raw: bytes) -> bool:
    """Route notification frames through strict byte validation before ordinary JSON."""
    if len(raw) > 8 * 1024:
        return b"notification." in raw
    try:
        value = json.loads(raw)
    except (UnicodeDecodeError, json.JSONDecodeError, TypeError, RecursionError):
        return b"notification." in raw
    kind = value.get("type") if isinstance(value, dict) else None
    if isinstance(kind, str):
        return kind.startswith("notification.")
    return b"notification." in raw


def _raw_websocket_frame(message: dict[str, Any]) -> bytes:
    """Preserve WebSocket frame bytes for the notification parser's size and UTF-8 checks."""
    raw = message.get("bytes")
    if isinstance(raw, bytes):
        return raw
    text = message.get("text")
    if isinstance(text, str):
        return text.encode("utf-8")
    return b""


async def _receive_command_frame(
    websocket: WebSocket, manager: ConnectionManager
) -> tuple[dict[str, Any] | None, bool]:
    """Read one raw frame, routing notification controls before chat command decoding."""
    incoming = await websocket.receive()
    if incoming["type"] == "websocket.disconnect":
        return None, False
    raw = _raw_websocket_frame(incoming)
    if _notification_control_hint(raw):
        if manager.calls is not None:
            manager.calls.bind_community(websocket)
        feed = manager.notification_feed
        if feed is None:
            await websocket.close(code=1008)
            return None, False
        return None, await feed.handle_control(websocket, raw)
    try:
        data = json.loads(raw.decode("utf-8"))
    except (ValueError, TypeError, UnicodeDecodeError, RecursionError):
        err = ErrorEvent(code="invalid_json", message="Payload must be valid JSON")
        await manager.send_json(websocket, err.model_dump(mode="json"))
        return None, True
    if not isinstance(data, dict):
        err = ErrorEvent(code="invalid_payload", message="Payload must be a JSON object")
        await manager.send_json(websocket, err.model_dump(mode="json"))
        return None, True
    return data, True


async def _dispatch_chat_command(
    websocket: WebSocket,
    current_user_id: UUID,
    data: dict[str, Any],
    access_verifier: ChannelAccessVerifier,
    message_service: MessageService,
    manager: ConnectionManager,
) -> bool:
    """Keep the raw notification parser while dispatching every existing chat command."""
    if str(data.get("type", "")).startswith("presence."):
        if manager.presence is None:
            await manager.send_json(
                websocket,
                {
                    "type": "presence.error.v1",
                    "code": "unavailable",
                    "message": "Presence request failed",
                },
            )
        else:
            await manager.presence.command(websocket, data)
        return True
    if str(data.get("type", "")).startswith("call."):
        if manager.calls is None:
            await manager.send_json(websocket, {"type": "call.error.v1", "code": "unavailable"})
        else:
            await manager.calls.handle(websocket, data)
        return True
    if str(data.get("type", "")).startswith("dm."):
        if manager.direct is None:
            await manager.send_json(websocket, {"type": "dm.error.v1", "code": "unavailable"})
        else:
            await manager.direct.handle(websocket, data)
        return True
    return await _dispatch_command(
        websocket,
        current_user_id,
        data,
        access_verifier,
        message_service,
        manager,
    )


def get_connection_manager(websocket: WebSocket) -> ConnectionManager:
    """Return the process manager whose resources share this app lifespan.

    Resolving it from application state is essential: constructing a manager per
    socket would create duplicate broker queues and prevent revocation events from
    finding all local connections for a user.
    """
    return websocket.app.state.connection_manager


async def _send_server_deleted(
    websocket: WebSocket,
    manager: ConnectionManager,
    server_id: UUID | None,
) -> None:
    """Hide server identity when legacy admission cannot prove channel ownership."""
    event = (
        ErrorEvent(code="forbidden", message="Access denied to channel")
        if server_id is None
        else ServerDeletedErrorEvent(server_id=server_id)
    )
    await manager.send_json(websocket, event.model_dump(mode="json"))


async def _start_recovering_subscription(
    websocket: WebSocket,
    command: SubscribeCommand,
    admission: ChannelAccessAdmission,
    manager: ConnectionManager,
) -> bool:
    """Bind live delivery behind a durable replay fence and translate setup failures."""
    try:
        await manager.subscribe(
            websocket,
            command.channel_id,
            recovering=True,
            server_id=admission.server_id,
        )
        return True
    except AlreadySubscribedError:
        error = ErrorEvent(
            code="already_subscribed",
            message="Already subscribed to channel",
        )
        await manager.send_json(websocket, error.model_dump(mode="json"))
    except ServerDeletedError:
        await _send_server_deleted(websocket, manager, admission.server_id)
    except ServerSuspendedError:
        event = (
            ErrorEvent(code="forbidden", message="Access denied to channel")
            if admission.server_id is None
            else ServerSuspendedErrorEvent(
                channel_id=command.channel_id,
                server_id=admission.server_id,
            )
        )
        await manager.send_json(websocket, event.model_dump(mode="json"))
    except FanoutSubscriptionError:
        error = ErrorEvent(
            code="delivery_unavailable",
            message="Live channel subscription is temporarily unavailable",
        )
        await manager.send_json(websocket, error.model_dump(mode="json"))
    return False


async def _handle_subscribe(
    websocket: WebSocket,
    current_user_id: UUID,
    data: dict[str, Any],
    access_verifier: ChannelAccessVerifier,
    message_service: MessageService,
    manager: ConnectionManager,
) -> bool:
    """Authorize admission and join durable recovery to live channel delivery.

    Servers decides current view permission before any local subscription is recorded.
    For reconnects, the manager binds and buffers live traffic first, MongoDB supplies
    a majority-read high-water snapshot and ordered pages, and recovery completion
    releases only buffered sequences newer than that snapshot. A fenced stream closes
    the connection; transient recovery failure removes this subscription without
    falsely revoking the authenticated session.

    Return ``False`` only when the connection itself must stop processing commands.
    """
    try:
        cmd = SubscribeCommand.model_validate(data)
    except ValidationError as e:
        err = ErrorEvent(code="invalid_format", message=str(e))
        await manager.send_json(websocket, err.model_dump(mode="json"))
        return True

    admission = await _resolve_view_admission(access_verifier, current_user_id, cmd.channel_id)
    if admission is None:
        err = ErrorEvent(code="forbidden", message="Access denied to channel")
        await manager.send_json(websocket, err.model_dump(mode="json"))
        return True

    if admission.server_id is not None and admission.access_version is not None:
        await manager.observe_server_access_grant(
            admission.server_id,
            admission.access_version,
        )

    # Every subscription begins behind a durable high-water fence. With no cursor,
    # history is not replayed; with one, MongoDB fills the gap before live delivery.
    if not await _start_recovering_subscription(websocket, cmd, admission, manager):
        return True

    try:
        high_water = await message_service.get_channel_recovery_high_water(cmd.channel_id)
        if cmd.after is not None and cmd.after > high_water:
            await manager.unsubscribe(websocket, cmd.channel_id)
            error = ErrorEvent(
                code="invalid_cursor",
                message="Recovery cursor is ahead of durable channel history",
            )
            await manager.send_json(websocket, error.model_dump(mode="json"))
            return True

        if cmd.after is not None:
            cursor = cmd.after
            while cursor < high_water:
                missed = await message_service.get_channel_messages_after(
                    cmd.channel_id,
                    after=cursor,
                    through=high_water,
                )
                if not missed:
                    raise RuntimeError("durable channel history contains a sequence gap")
                for msg in missed:
                    if not manager.is_subscribed(websocket, cmd.channel_id):
                        return True
                    event = (
                        MessageDeletedEvent(channel_id=cmd.channel_id, message=msg)
                        if msg.deleted_at is not None
                        else ChannelMessageEvent(channel_id=cmd.channel_id, message=msg)
                    )
                    await manager.send_json(websocket, event.model_dump(mode="json"))
                cursor = missed[-1].sequence

        if not manager.is_subscribed(websocket, cmd.channel_id):
            return True

        await manager.complete_recovery(
            websocket,
            cmd.channel_id,
            through_sequence=high_water,
        )
        if not manager.is_subscribed(websocket, cmd.channel_id):
            return True
        # This is the boundary clients need before reading their first HTTP page:
        # admission and durable replay are complete, and live delivery is active.
        subscribed = SubscribedEvent(channel_id=cmd.channel_id)
        await manager.send_json(websocket, subscribed.model_dump(mode="json"))
    except ServerStreamFencedError:
        await manager.unsubscribe(websocket, cmd.channel_id)
        await _send_server_deleted(websocket, manager, admission.server_id)
        return True
    except ChannelStreamFencedError:
        await manager.unsubscribe(websocket, cmd.channel_id)
        err = ErrorEvent(code="not_found", message="Channel not found or deleted")
        await manager.send_json(websocket, err.model_dump(mode="json"))
        await websocket.close(code=1008)
        return False
    except RuntimeError:
        await manager.unsubscribe(websocket, cmd.channel_id)
        err = ErrorEvent(
            code="delivery_unavailable",
            message="Channel recovery is temporarily unavailable",
        )
        await manager.send_json(websocket, err.model_dump(mode="json"))
        return True

    return True


async def _message_filter_error(
    websocket: WebSocket,
    manager: ConnectionManager,
    channel_id: UUID,
    operation_id: UUID,
    *,
    edit: bool,
    forbidden: bool,
) -> None:
    """Send a correlated, content-free error while retaining the socket."""
    await manager.send_json(
        websocket,
        {
            "type": "error",
            "channel_id": str(channel_id),
            "message_id" if edit else "client_message_id": str(operation_id),
            "code": "forbidden_word" if forbidden else "message_filter_unavailable",
            "message": "Message contains a forbidden word"
            if forbidden
            else "Message filter temporarily unavailable",
        },
    )


async def _message_scope_active(
    websocket: WebSocket, manager: ConnectionManager, channel_id: UUID, server_id: UUID
) -> bool:
    """Recheck local lifecycle fences after I/O and immediately before a write.

    The durable MongoDB transaction also fences deletion. The final suspension
    check must follow the awaited deletion lookup so an event arriving during that
    lookup cannot be overwritten by an earlier positive admission.
    """
    if await manager.server_is_deleted(server_id):
        await _send_server_deleted(websocket, manager, server_id)
        return False
    if manager.server_is_suspended(server_id):
        event = ServerSuspendedErrorEvent(channel_id=channel_id, server_id=server_id)
        await manager.send_json(websocket, event.model_dump(mode="json"))
        return False
    return True


async def _send_admitted(
    websocket: WebSocket,
    user_id: UUID,
    cmd: SendMessageCommand,
    verifier: ChannelAccessVerifier,
    manager: ConnectionManager,
) -> bool:
    """Require a current scoped grant and distinguish provider failure from denial."""
    try:
        admission = await verifier.resolve_send_admission(user_id, cmd.channel_id, cmd.server_id)
    except ChannelAccessUnavailable:
        await _message_filter_error(
            websocket, manager, cmd.channel_id, cmd.client_message_id, edit=False, forbidden=False
        )
        return False
    if admission is None or admission.server_id not in (None, cmd.server_id):
        event = (
            ServerSuspendedErrorEvent(channel_id=cmd.channel_id, server_id=cmd.server_id)
            if manager.server_is_suspended(cmd.server_id)
            else ErrorEvent(code="forbidden", message="Access denied to channel")
        )
        await manager.send_json(websocket, event.model_dump(mode="json"))
        return False
    if admission.access_version is not None:
        await manager.observe_server_access_grant(cmd.server_id, admission.access_version)
    if manager.server_is_suspended(cmd.server_id):
        event = ServerSuspendedErrorEvent(channel_id=cmd.channel_id, server_id=cmd.server_id)
        await manager.send_json(websocket, event.model_dump(mode="json"))
        return False
    return True


async def _save_filtered_message(
    websocket: WebSocket,
    cmd: InternalSendMessageCommand,
    service: MessageService,
    manager: ConnectionManager,
) -> MessageResult | None:
    """Return a committed result or emit a safe error without writing on rejection."""
    try:
        retry = await service.find_send_retry(cmd)
        if retry is None:
            await service.check_message_filter(cmd.server_id, cmd.content)
            mentions, recipients = await service.resolve_mentions(
                cmd.author_id, cmd.server_id, cmd.channel_id, cmd.content
            )
            if mentions:
                cmd = cmd.model_copy(update={"mentions": mentions, "recipients": recipients})
        if not await _message_scope_active(websocket, manager, cmd.channel_id, cmd.server_id):
            return None
        return await service.persist_channel_message(cmd)
    except (ForbiddenWordError, MessageFilterUnavailable) as exc:
        await _message_filter_error(
            websocket,
            manager,
            cmd.channel_id,
            cmd.client_message_id,
            edit=False,
            forbidden=isinstance(exc, ForbiddenWordError),
        )
    except MentionsDeniedError:
        event = (
            ServerSuspendedErrorEvent(channel_id=cmd.channel_id, server_id=cmd.server_id)
            if manager.server_is_suspended(cmd.server_id)
            else ErrorEvent(code="forbidden", message="Access denied to channel")
        )
        await manager.send_json(websocket, event.model_dump(mode="json"))
    except MentionsUnavailableError:
        event = MentionsUnavailableErrorEvent(
            channel_id=cmd.channel_id,
            client_message_id=cmd.client_message_id,
        )
        await manager.send_json(websocket, event.model_dump(mode="json"))
    except (MessageValidationError, SequenceAllocationError, MentionLimitExceededError) as exc:
        event = ErrorEvent(code="validation_error", message=str(exc))
        await manager.send_json(websocket, event.model_dump(mode="json"))
    except ServerStreamFencedError:
        await _send_server_deleted(websocket, manager, cmd.server_id)
    except ChannelStreamFencedError:
        event = ErrorEvent(code="not_found", message="Channel not found or deleted")
        await manager.send_json(websocket, event.model_dump(mode="json"))
    return None


async def _handle_send_message(
    websocket: WebSocket,
    current_user_id: UUID,
    data: dict[str, Any],
    access_verifier: ChannelAccessVerifier,
    message_service: MessageService,
    manager: ConnectionManager,
) -> None:
    """Authorize a send, commit it under current policy, then acknowledge and publish."""
    try:
        cmd = SendMessageCommand.model_validate(data)
    except ValidationError as exc:
        await manager.send_json(
            websocket, ErrorEvent(code="invalid_format", message=str(exc)).model_dump(mode="json")
        )
        return
    if not await _send_admitted(websocket, current_user_id, cmd, access_verifier, manager):
        return
    internal_cmd = InternalSendMessageCommand(
        server_id=cmd.server_id,
        channel_id=cmd.channel_id,
        author_id=current_user_id,
        client_message_id=cmd.client_message_id,
        content=cmd.content,
        attachment_ids=cmd.attachment_ids,
    )
    result = await _save_filtered_message(websocket, internal_cmd, message_service, manager)
    if result is None:
        return
    ack = MessageAckEvent(client_message_id=cmd.client_message_id, message=result)
    event = ChannelMessageEvent(channel_id=cmd.channel_id, message=result)
    await _acknowledge_and_publish(
        websocket,
        cmd.channel_id,
        ack.model_dump(mode="json"),
        event.model_dump_json(),
        "Message was saved but live delivery is temporarily unavailable",
        manager,
    )


async def _edit_admission(
    websocket: WebSocket,
    user_id: UUID,
    cmd: EditMessageCommand,
    verifier: ChannelAccessVerifier,
    manager: ConnectionManager,
) -> ChannelAccessAdmission | None:
    """Resolve current view access without interpreting an outage as denial."""
    try:
        resolver = getattr(verifier, "resolve_message_view_admission", None)
        admission = (
            await resolver(user_id, cmd.channel_id)
            if resolver
            else await _resolve_view_admission(verifier, user_id, cmd.channel_id)
        )
    except ChannelAccessUnavailable:
        await _message_filter_error(
            websocket, manager, cmd.channel_id, cmd.message_id, edit=True, forbidden=False
        )
        return None
    if admission is None:
        event = ErrorEvent(code="forbidden", message="Access denied to channel")
        await manager.send_json(websocket, event.model_dump(mode="json"))
    return admission


async def _save_filtered_edit(
    websocket: WebSocket,
    cmd: InternalEditMessageCommand,
    admission: ChannelAccessAdmission,
    service: MessageService,
    manager: ConnectionManager,
) -> MessageResult | None:
    """Check stored ownership and current policy before the author-scoped transaction."""
    try:
        server_id = await service.edit_target_server(cmd)
        if admission.server_id is not None and admission.server_id != server_id:
            raise MessageNotFoundError("Message not found")
        await service.check_message_filter(server_id, cmd.content)
        if not await _message_scope_active(websocket, manager, cmd.channel_id, server_id):
            return None
        return await service.edit_message(cmd)
    except (ForbiddenWordError, MessageFilterUnavailable) as exc:
        await _message_filter_error(
            websocket,
            manager,
            cmd.channel_id,
            cmd.message_id,
            edit=True,
            forbidden=isinstance(exc, ForbiddenWordError),
        )
    except (MessageNotFoundError, ChannelStreamFencedError):
        event = ErrorEvent(code="not_found", message="Message not found")
        await manager.send_json(websocket, event.model_dump(mode="json"))
    except (MessageValidationError, MentionLimitExceededError) as exc:
        event = ErrorEvent(code="validation_error", message=str(exc))
        await manager.send_json(websocket, event.model_dump(mode="json"))
    except MessageEditUnavailableError:
        event = ErrorEvent(code="edit_unavailable", message="Message edit temporarily unavailable")
        await manager.send_json(websocket, event.model_dump(mode="json"))
    return None


async def _handle_edit_message(
    websocket: WebSocket,
    current_user_id: UUID,
    data: dict[str, Any],
    access_verifier: ChannelAccessVerifier,
    message_service: MessageService,
    manager: ConnectionManager,
) -> None:
    """Authorize an author's edit and publish only the committed message state."""
    try:
        cmd = EditMessageCommand.model_validate(data)
    except ValidationError:
        event = ErrorEvent(code="invalid_format", message="Invalid edit message command")
        await manager.send_json(websocket, event.model_dump(mode="json"))
        return
    admission = await _edit_admission(websocket, current_user_id, cmd, access_verifier, manager)
    if admission is None:
        return
    internal_cmd = InternalEditMessageCommand(
        channel_id=cmd.channel_id,
        message_id=cmd.message_id,
        author_id=current_user_id,
        content=cmd.content,
    )
    result = await _save_filtered_edit(websocket, internal_cmd, admission, message_service, manager)
    if result is not None:
        await _publish_edited_message(websocket, cmd.channel_id, result, manager)


async def _publish_edited_message(
    websocket: WebSocket,
    channel_id: UUID,
    result: MessageResult,
    manager: ConnectionManager,
) -> None:
    """Send the committed edit to the author and current channel subscribers."""
    ack = MessageEditAckEvent(message=result)
    event = MessageUpdatedEvent(channel_id=channel_id, message=result)
    await _acknowledge_and_publish(
        websocket,
        channel_id,
        ack.model_dump(mode="json"),
        event.model_dump_json(),
        "Message was edited but live delivery is temporarily unavailable",
        manager,
    )


async def _handle_voice(websocket: WebSocket, data: dict[str, Any], manager: ConnectionManager):
    """Validate voice frames without echoing negotiation data in error messages.

    Session identity comes from the registered socket. The room service owns current
    channel permission, peer targeting, switching and transient broker behavior.
    An unavailable Servers rejects only the command as ``voice_unavailable``; it is
    never reported as a denial, and the room service has already kept the caller.
    """
    request_id = None
    try:
        command = VoiceCommand.validate_python(data)
        request_id = str(command.request_id)
        if manager.voice is None:
            raise VoiceError("voice_unavailable")
        if isinstance(command, VoiceJoin):
            await manager.voice.join(websocket, command)
        elif isinstance(command, VoiceLeave):
            await manager.voice.leave(websocket, command)
        elif isinstance(command, VoiceSetMicrophone):
            await manager.voice.set_microphone(websocket, command)
        elif isinstance(command, VoiceWatch):
            await manager.voice.watch(websocket, command)
        elif isinstance(command, VoiceUnwatch):
            await manager.voice.unwatch(websocket, command)
        else:
            await manager.voice.signal(websocket, command)
    except (ValidationError, VoiceError, ChannelAccessUnavailable) as exc:
        code = (
            exc.code
            if isinstance(exc, VoiceError)
            else "voice_unavailable"
            if isinstance(exc, ChannelAccessUnavailable)
            else "invalid_voice_command"
        )
        await manager.send_json(
            websocket,
            {
                "type": "error",
                "code": code,
                "message": "Voice command rejected",
                "request_id": request_id,
            },
        )


async def _handle_metadata(
    websocket: WebSocket, data: dict[str, Any], manager: ConnectionManager
) -> bool:
    """Route metadata control families to their independent membership coordinators."""
    command_type = data.get("type")
    if not isinstance(command_type, str):
        return False
    if command_type.startswith("server.settings."):
        coordinator = manager.settings
    elif command_type.startswith("server.navigation."):
        coordinator = manager.navigation
    elif command_type.startswith("gateway."):
        coordinator = manager.gateway
    else:
        return False
    if coordinator is not None:
        await coordinator.command(websocket, data)
    else:
        await manager.send_json(
            websocket,
            {"type": "error", "code": "delivery_unavailable", "message": "Metadata unavailable"},
        )
    return True


async def _dispatch_command(
    websocket: WebSocket,
    user_id: UUID,
    data: dict[str, Any],
    access_verifier: ChannelAccessVerifier,
    message_service: MessageService,
    manager: ConnectionManager,
) -> bool:
    """Select a validated command family while preserving text and voice lifecycles."""
    command_type = data.get("type")
    if manager.calls is not None:
        manager.calls.bind_community(websocket)
    if await _handle_metadata(websocket, data, manager):
        return True
    if command_type == "subscribe":
        return await _handle_subscribe(
            websocket, user_id, data, access_verifier, message_service, manager
        )
    if command_type == "send_message":
        await _handle_send_message(
            websocket, user_id, data, access_verifier, message_service, manager
        )
    elif isinstance(command_type, str) and command_type in {"add_reaction", "remove_reaction"}:
        await handle_reaction(websocket, user_id, data, access_verifier, manager)
    elif command_type == "edit_message":
        await _handle_edit_message(
            websocket, user_id, data, access_verifier, message_service, manager
        )
    elif command_type == "delete_message":
        await _handle_delete_message(
            websocket, user_id, data, access_verifier, message_service, manager
        )
    elif command_type in (
        "voice_join",
        "voice_leave",
        "voice_set_microphone",
        "voice_signal",
        "voice_watch",
        "voice_unwatch",
    ):
        await _handle_voice(websocket, data, manager)
    elif command_type == "websocket.disconnect":
        return False
    else:
        error = ErrorEvent(code="unknown_command", message=f"Unknown command type: {command_type}")
        await manager.send_json(websocket, error.model_dump(mode="json"))
    return True


async def _handle_delete_message(
    websocket: WebSocket,
    current_user_id: UUID,
    data: dict[str, Any],
    access_verifier: ChannelAccessVerifier,
    message_service: MessageService,
    manager: ConnectionManager,
) -> None:
    """Validate a trusted requester, persist redaction, then attempt live delivery.

    A failed author acknowledgement cannot undo MongoDB or prevent other sockets
    from seeing the tombstone. Repeated authorized commands publish the same state
    again so a previous transient fan-out failure has another delivery chance.
    """
    try:
        cmd = DeleteMessageCommand.model_validate(data)
    except ValidationError:
        err = ErrorEvent(code="invalid_format", message="Invalid delete message command")
        await manager.send_json(websocket, err.model_dump(mode="json"))
        return
    internal_cmd = InternalDeleteMessageCommand(
        channel_id=cmd.channel_id,
        message_id=cmd.message_id,
        requester_id=current_user_id,
    )
    try:
        result = await message_service.delete_message(internal_cmd, access_verifier)
    except MessageAccessDeniedError:
        err = ErrorEvent(code="forbidden", message="Access denied to channel")
    except (MessageNotFoundError, ChannelStreamFencedError):
        err = ErrorEvent(code="not_found", message="Message not found")
    except MessageDeleteUnavailableError:
        err = ErrorEvent(
            code="delete_unavailable", message="Message delete temporarily unavailable"
        )
    else:
        await _publish_deleted_message(websocket, cmd.channel_id, result, manager)
        return
    await manager.send_json(websocket, err.model_dump(mode="json"))


async def _publish_deleted_message(
    websocket: WebSocket, channel_id: UUID, result: MessageResult, manager: ConnectionManager
) -> None:
    """Try sender acknowledgement first, then fan out even after socket loss.

    A retry may duplicate an event with the same message ID and revision. Clients
    must apply revisions idempotently; a failed broker publish leaves the durable
    tombstone available through reconnect recovery and refreshed history.
    """
    ack = MessageDeleteAckEvent(message=result)
    event = MessageDeletedEvent(channel_id=channel_id, message=result)
    await _acknowledge_and_publish(
        websocket,
        channel_id,
        ack.model_dump(mode="json"),
        event.model_dump_json(),
        "Message was deleted but live delivery is temporarily unavailable",
        manager,
    )


@router.websocket("/ws")
async def websocket_connection(
    websocket: WebSocket,
    access_verifier: Annotated[ChannelAccessVerifier, Depends(get_channel_access_verifier)],
    message_service: Annotated[MessageService, Depends(get_message_service)],
    manager: Annotated[ConnectionManager, Depends(get_connection_manager)],
) -> None:
    """Own one authenticated socket from upgrade through final cleanup.

    Validate Gateway's UUID headers before acceptance. Gateway cannot inspect
    later frames: handlers authorize operations and the manager applies revocation.
    Final cleanup releases local and broker resources on unexpected disconnect.
    """
    try:
        current_user_id = UUID(websocket.headers.get("x-discordia-user-id", ""))
        current_session_id = UUID(websocket.headers.get("x-discordia-session-id", ""))
    except (ValueError, TypeError):
        await websocket.close(code=1008)
        return

    await websocket.accept()
    manager.connect(websocket, current_user_id, current_session_id)
    logger.info("WebSocket opened for user %s, session %s", current_user_id, current_session_id)
    await manager.send_json(websocket, ConnectedEvent().model_dump(mode="json"))

    try:
        if manager.direct is not None:
            await manager.direct.connect(websocket)
        if manager.calls is not None:
            await manager.calls.connect(websocket)
        while True:
            data, should_continue = await _receive_command_frame(websocket, manager)
            if not should_continue:
                break
            if data is None:
                continue
            logger.debug("WebSocket command %.64s", data.get("type"))
            if not await _dispatch_chat_command(
                websocket, current_user_id, data, access_verifier, message_service, manager
            ):
                break

    except WebSocketDisconnect:
        pass
    except (FanoutSubscriptionError, TimeoutError, CallError, DirectError):
        await websocket.close(code=1013)
    finally:
        await manager.disconnect(websocket)
        logger.info("WebSocket closed for user %s, session %s", current_user_id, current_session_id)
