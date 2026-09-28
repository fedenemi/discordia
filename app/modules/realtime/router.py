"""Enforce the authenticated WebSocket command boundary for channel messaging.

Gateway authenticates only the HTTP upgrade and injects trusted identity. This module
validates each command, asks Servers for current channel authorization, coordinates
durable MongoDB recovery with transient fan-out, and delegates process-local socket
ownership to :class:`ConnectionManager`. It never treats a valid session as channel
permission and never treats RabbitMQ as message history.
"""

from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, WebSocket, WebSocketDisconnect
from pydantic import ValidationError

from app.integrations.channel_access import ChannelAccessVerifier, get_channel_access_verifier
from app.modules.messages.deps import get_message_service
from app.modules.messages.exceptions import (
    ChannelStreamFencedError,
    MessageAccessDeniedError,
    MessageDeleteUnavailableError,
    MessageEditUnavailableError,
    MessageNotFoundError,
    MessageValidationError,
    SequenceAllocationError,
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
from app.modules.realtime.adapter import FanoutPublishError, FanoutSubscriptionError
from app.modules.realtime.manager import AlreadySubscribedError, ConnectionManager
from app.modules.realtime.schemas import (
    ChannelMessageEvent,
    ConnectedEvent,
    DeleteMessageCommand,
    EditMessageCommand,
    ErrorEvent,
    MessageAckEvent,
    MessageDeleteAckEvent,
    MessageDeletedEvent,
    MessageEditAckEvent,
    MessageUpdatedEvent,
    SendMessageCommand,
    SubscribeCommand,
    SubscribedEvent,
)
from app.modules.realtime.voice import VoiceError
from app.modules.realtime.voice_schemas import VoiceCommand, VoiceJoin, VoiceLeave

router = APIRouter(tags=["realtime"])


def get_connection_manager(websocket: WebSocket) -> ConnectionManager:
    """Return the process manager whose resources share this app lifespan.

    Resolving it from application state is essential: constructing a manager per
    socket would create duplicate broker queues and prevent revocation events from
    finding all local connections for a user.
    """
    return websocket.app.state.connection_manager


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
        await websocket.send_json(err.model_dump(mode="json"))
        return True

    if not await access_verifier.can_view_channel(current_user_id, cmd.channel_id):
        err = ErrorEvent(code="forbidden", message="Access denied to channel")
        await websocket.send_json(err.model_dump(mode="json"))
        return True

    try:
        # Every subscription begins behind a durable high-water fence. With no
        # cursor, history before that fence is intentionally not replayed; with a
        # cursor, MongoDB fills the requested gap before buffered live events resume.
        await manager.subscribe(websocket, cmd.channel_id, recovering=True)
    except AlreadySubscribedError:
        error = ErrorEvent(
            code="already_subscribed",
            message="Already subscribed to channel",
        )
        await websocket.send_json(error.model_dump(mode="json"))
        return True
    except FanoutSubscriptionError:
        error = ErrorEvent(
            code="delivery_unavailable",
            message="Live channel subscription is temporarily unavailable",
        )
        await websocket.send_json(error.model_dump(mode="json"))
        return True

    try:
        high_water = await message_service.get_channel_recovery_high_water(cmd.channel_id)
        if cmd.after is not None and cmd.after > high_water:
            await manager.unsubscribe(websocket, cmd.channel_id)
            error = ErrorEvent(
                code="invalid_cursor",
                message="Recovery cursor is ahead of durable channel history",
            )
            await websocket.send_json(error.model_dump(mode="json"))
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
                    await websocket.send_json(event.model_dump(mode="json"))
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
        await websocket.send_json(subscribed.model_dump(mode="json"))
    except ChannelStreamFencedError:
        await manager.unsubscribe(websocket, cmd.channel_id)
        err = ErrorEvent(code="not_found", message="Channel not found or deleted")
        await websocket.send_json(err.model_dump(mode="json"))
        await websocket.close(code=1008)
        return False
    except RuntimeError:
        await manager.unsubscribe(websocket, cmd.channel_id)
        err = ErrorEvent(
            code="delivery_unavailable",
            message="Channel recovery is temporarily unavailable",
        )
        await websocket.send_json(err.model_dump(mode="json"))
        return True

    return True


async def _handle_send_message(
    websocket: WebSocket,
    current_user_id: UUID,
    data: dict[str, Any],
    access_verifier: ChannelAccessVerifier,
    message_service: MessageService,
    manager: ConnectionManager,
) -> None:
    """Authorize, commit, and fan out a new channel message.

    Servers checks membership and write permission for this specific channel. Once
    persistence commits, delivery unavailable must not pretend the write failed.
    """
    try:
        cmd = SendMessageCommand.model_validate(data)
    except ValidationError as e:
        err = ErrorEvent(code="invalid_format", message=str(e))
        await websocket.send_json(err.model_dump(mode="json"))
        return

    if not await access_verifier.can_send_message(
        current_user_id, cmd.channel_id, server_id=cmd.server_id
    ):
        err = ErrorEvent(code="forbidden", message="Access denied to channel")
        await websocket.send_json(err.model_dump(mode="json"))
        return

    internal_cmd = InternalSendMessageCommand(
        server_id=cmd.server_id,
        channel_id=cmd.channel_id,
        author_id=current_user_id,
        client_message_id=cmd.client_message_id,
        content=cmd.content,
    )

    try:
        result = await message_service.persist_channel_message(internal_cmd)
    except (MessageValidationError, SequenceAllocationError) as e:
        err = ErrorEvent(code="validation_error", message=str(e))
        await websocket.send_json(err.model_dump(mode="json"))
        return
    except ChannelStreamFencedError:
        err = ErrorEvent(code="not_found", message="Channel not found or deleted")
        await websocket.send_json(err.model_dump(mode="json"))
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


async def _handle_edit_message(
    websocket: WebSocket,
    current_user_id: UUID,
    data: dict[str, Any],
    access_verifier: ChannelAccessVerifier,
    message_service: MessageService,
    manager: ConnectionManager,
) -> None:
    """Check current channel access, commit an author's edit, then publish it.

    Subscription admission can predate a permission change, so each edit asks
    Servers for current view access. MongoDB checks author ownership in the update
    predicate. A durable acknowledgement precedes transient fan-out, matching the
    send path's honest response if the broker is unavailable.
    """
    try:
        cmd = EditMessageCommand.model_validate(data)
    except ValidationError:
        err = ErrorEvent(code="invalid_format", message="Invalid edit message command")
        await websocket.send_json(err.model_dump(mode="json"))
        return
    if not await access_verifier.can_view_channel(current_user_id, cmd.channel_id):
        err = ErrorEvent(code="forbidden", message="Access denied to channel")
        await websocket.send_json(err.model_dump(mode="json"))
        return

    internal_cmd = InternalEditMessageCommand(
        channel_id=cmd.channel_id,
        message_id=cmd.message_id,
        author_id=current_user_id,
        content=cmd.content,
    )
    try:
        result = await message_service.edit_message(internal_cmd)
    except (MessageNotFoundError, ChannelStreamFencedError):
        err = ErrorEvent(code="not_found", message="Message not found")
        await websocket.send_json(err.model_dump(mode="json"))
        return
    except MessageEditUnavailableError:
        err = ErrorEvent(code="edit_unavailable", message="Message edit temporarily unavailable")
        await websocket.send_json(err.model_dump(mode="json"))
        return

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


async def _acknowledge_and_publish(
    websocket: WebSocket,
    channel_id: UUID,
    acknowledgement: dict[str, Any],
    event_json: str,
    delivery_error: str,
    manager: ConnectionManager,
) -> None:
    """Attempt fan-out after persistence even if the author's socket has closed.

    A failed acknowledgement cannot undo the database commit and must not prevent
    other subscribers from seeing it. Preserve acknowledgement-before-publication
    order for a connected author, then let a disconnected socket leave the handler
    after the publication attempt so normal connection cleanup still runs.
    """
    disconnected = False
    try:
        await websocket.send_json(acknowledgement)
    except (WebSocketDisconnect, RuntimeError):
        disconnected = True

    try:
        await manager.adapter.publish(channel_id, event_json)
    except FanoutPublishError:
        if not disconnected:
            err = ErrorEvent(code="delivery_unavailable", message=delivery_error)
            try:
                await websocket.send_json(err.model_dump(mode="json"))
            except (WebSocketDisconnect, RuntimeError):
                disconnected = True

    if disconnected:
        raise WebSocketDisconnect(code=1006)


async def _handle_voice(websocket: WebSocket, data: dict[str, Any], manager: ConnectionManager):
    """Validate voice frames without echoing negotiation data in error messages.

    Session identity comes from the registered socket. The room service owns current
    channel permission, peer targeting, switching and transient broker behavior.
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
        else:
            await manager.voice.signal(websocket, command)
    except (ValidationError, VoiceError) as exc:
        code = exc.code if isinstance(exc, VoiceError) else "invalid_voice_command"
        await websocket.send_json(
            {
                "type": "error",
                "code": code,
                "message": "Voice command rejected",
                "request_id": request_id,
            }
        )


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
    if command_type == "subscribe":
        return await _handle_subscribe(
            websocket, user_id, data, access_verifier, message_service, manager
        )
    if command_type == "send_message":
        await _handle_send_message(
            websocket, user_id, data, access_verifier, message_service, manager
        )
    elif command_type == "edit_message":
        await _handle_edit_message(
            websocket, user_id, data, access_verifier, message_service, manager
        )
    elif command_type == "delete_message":
        await _handle_delete_message(
            websocket, user_id, data, access_verifier, message_service, manager
        )
    elif command_type in ("voice_join", "voice_leave", "voice_signal"):
        await _handle_voice(websocket, data, manager)
    elif command_type == "websocket.disconnect":
        return False
    else:
        error = ErrorEvent(code="unknown_command", message=f"Unknown command type: {command_type}")
        await websocket.send_json(error.model_dump(mode="json"))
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
        await websocket.send_json(err.model_dump(mode="json"))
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
    await websocket.send_json(err.model_dump(mode="json"))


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

    The route validates Gateway's UUID identity headers before accepting the socket.
    Gateway cannot inspect later frames: command handlers authorize each operation,
    and the manager applies revocation. The ``finally`` block releases local and
    broker subscriptions even when the client disconnects unexpectedly.
    """
    user_id_raw = websocket.headers.get("x-discordia-user-id", "")
    session_id_raw = websocket.headers.get("x-discordia-session-id", "")

    try:
        current_user_id = UUID(user_id_raw)
        current_session_id = UUID(session_id_raw)
    except (ValueError, TypeError):
        await websocket.close(code=1008)
        return

    await websocket.accept()
    manager.connect(websocket, current_user_id, current_session_id)
    await websocket.send_json(ConnectedEvent().model_dump(mode="json"))

    try:
        while True:
            try:
                data = await websocket.receive_json()
            except (ValueError, KeyError):
                err = ErrorEvent(code="invalid_json", message="Payload must be valid JSON")
                await websocket.send_json(err.model_dump(mode="json"))
                continue

            if not isinstance(data, dict):
                err = ErrorEvent(code="invalid_payload", message="Payload must be a JSON object")
                await websocket.send_json(err.model_dump(mode="json"))
                continue

            if not await _dispatch_command(
                websocket, current_user_id, data, access_verifier, message_service, manager
            ):
                break

    except WebSocketDisconnect:
        pass
    finally:
        await manager.disconnect(websocket)
