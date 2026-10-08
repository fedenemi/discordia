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

from app.integrations.channel_access import (
    ChannelAccessVerifier,
    get_channel_access_verifier,
)
from app.modules.messages.deps import get_message_service
from app.modules.messages.exceptions import (
    ChannelStreamFencedError,
    MessageValidationError,
    SequenceAllocationError,
)
from app.modules.messages.schemas import SendMessageCommand as InternalSendMessageCommand
from app.modules.messages.service import MessageService
from app.modules.realtime.adapter import FanoutPublishError, FanoutSubscriptionError
from app.modules.realtime.manager import (
    AlreadySubscribedError,
    ConnectionManager,
    ServerSuspendedError,
)
from app.modules.realtime.schemas import (
    ChannelMessageEvent,
    ConnectedEvent,
    ErrorEvent,
    MessageAckEvent,
    SendMessageCommand,
    ServerSuspendedErrorEvent,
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

    admission = await access_verifier.resolve_view_admission(current_user_id, cmd.channel_id)
    if admission is None:
        err = ErrorEvent(code="forbidden", message="Access denied to channel")
        await websocket.send_json(err.model_dump(mode="json"))
        return True

    if admission.server_id is not None and admission.access_version is not None:
        await manager.observe_server_access_grant(
            admission.server_id,
            admission.access_version,
        )

    try:
        # Every subscription begins behind a durable high-water fence. With no
        # cursor, history before that fence is intentionally not replayed; with a
        # cursor, MongoDB fills the requested gap before buffered live events resume.
        # The admission's owning server scopes this subscription for server-wide
        # enforcement such as suspension eviction.
        await manager.subscribe(
            websocket, cmd.channel_id, recovering=True, server_id=admission.server_id
        )
    except AlreadySubscribedError:
        error = ErrorEvent(
            code="already_subscribed",
            message="Already subscribed to channel",
        )
        await websocket.send_json(error.model_dump(mode="json"))
        return True
    except ServerSuspendedError:
        # Servers normally denies suspended reconnections during the preceding
        # admission call. This covers only the event-versus-admission race.
        if admission.server_id is None:
            error = ErrorEvent(code="forbidden", message="Access denied to channel")
        else:
            error = ServerSuspendedErrorEvent(
                channel_id=cmd.channel_id,
                server_id=admission.server_id,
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
                    event = ChannelMessageEvent(channel_id=cmd.channel_id, message=msg)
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
    """Authorize, persist, acknowledge, and then attempt live distribution.

    Servers owns send permission and the trusted Gateway user becomes the author;
    client input cannot choose identity. MongoDB commits the message before the sender
    receives ``message_ack``. RabbitMQ fan-out happens afterward, so its failure emits
    ``delivery_unavailable`` without retracting the truthful persistence result.
    """
    try:
        cmd = SendMessageCommand.model_validate(data)
    except ValidationError as e:
        err = ErrorEvent(code="invalid_format", message=str(e))
        await websocket.send_json(err.model_dump(mode="json"))
        return

    admission = await access_verifier.resolve_send_admission(
        current_user_id,
        cmd.channel_id,
        cmd.server_id,
    )
    if admission is None or admission.server_id not in (None, cmd.server_id):
        if manager.server_is_suspended(cmd.server_id):
            err = ServerSuspendedErrorEvent(
                channel_id=cmd.channel_id,
                server_id=cmd.server_id,
            )
        else:
            err = ErrorEvent(code="forbidden", message="Access denied to channel")
        await websocket.send_json(err.model_dump(mode="json"))
        return

    if admission.access_version is not None:
        await manager.observe_server_access_grant(cmd.server_id, admission.access_version)

    # The external permission check yields control. If the suspension event
    # arrived while it was in flight, its local fence must win over the stale
    # positive answer before any durable message is written.
    if manager.server_is_suspended(cmd.server_id):
        err = ServerSuspendedErrorEvent(
            channel_id=cmd.channel_id,
            server_id=cmd.server_id,
        )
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

        ack = MessageAckEvent(
            client_message_id=cmd.client_message_id,
            message=result,
        )
        await websocket.send_json(ack.model_dump(mode="json"))

        event = ChannelMessageEvent(channel_id=cmd.channel_id, message=result)
        try:
            await manager.adapter.publish(cmd.channel_id, event.model_dump_json())
        except FanoutPublishError:
            error = ErrorEvent(
                code="delivery_unavailable",
                message="Message was saved but live delivery is temporarily unavailable",
            )
            await websocket.send_json(error.model_dump(mode="json"))

    except (MessageValidationError, SequenceAllocationError) as e:
        err = ErrorEvent(code="validation_error", message=str(e))
        await websocket.send_json(err.model_dump(mode="json"))
    except ChannelStreamFencedError:
        err = ErrorEvent(code="not_found", message="Channel not found or deleted")
        await websocket.send_json(err.model_dump(mode="json"))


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
    elif command_type in ("voice_join", "voice_leave", "voice_signal"):
        await _handle_voice(websocket, data, manager)
    elif command_type == "websocket.disconnect":
        return False
    else:
        error = ErrorEvent(code="unknown_command", message=f"Unknown command type: {command_type}")
        await websocket.send_json(error.model_dump(mode="json"))
    return True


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
