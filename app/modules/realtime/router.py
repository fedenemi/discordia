"""Enforce the authenticated WebSocket command boundary for channel messaging.

Gateway authenticates only the HTTP upgrade and injects trusted identity. This module
validates each command, asks Servers for current channel authorization, coordinates
durable MongoDB recovery with transient fan-out, and delegates process-local socket
ownership to :class:`ConnectionManager`. It never treats a valid session as channel
permission and never treats RabbitMQ as message history.
"""

import json
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, WebSocket, WebSocketDisconnect
from pydantic import ValidationError

from app.integrations.channel_access import ChannelAccessVerifier, get_channel_access_verifier
from app.modules.messages.deps import get_message_service
from app.modules.messages.exceptions import (
    ChannelStreamFencedError,
    MessageValidationError,
    SequenceAllocationError,
)
from app.modules.messages.schemas import SendMessageCommand as InternalSendMessageCommand
from app.modules.messages.service import MessageService
from app.modules.realtime.adapter import FanoutPublishError, FanoutSubscriptionError
from app.modules.realtime.manager import AlreadySubscribedError, ConnectionManager
from app.modules.realtime.schemas import (
    ChannelMessageEvent,
    ConnectedEvent,
    ErrorEvent,
    MessageAckEvent,
    MessageDeletedEvent,
    SendMessageCommand,
    SubscribeCommand,
    SubscribedEvent,
)

router = APIRouter(tags=["realtime"])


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
    """Run one existing chat command or report an unknown command."""
    command_type = data.get("type")
    if command_type == "subscribe":
        return await _handle_subscribe(
            websocket, current_user_id, data, access_verifier, message_service, manager
        )
    if command_type == "send_message":
        await _handle_send_message(
            websocket, current_user_id, data, access_verifier, message_service, manager
        )
        return True
    if command_type == "websocket.disconnect":
        return False
    err = ErrorEvent(
        code="unknown_command",
        message=f"Unknown command type: {command_type}",
    )
    await manager.send_json(websocket, err.model_dump(mode="json"))
    return True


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
        await manager.send_json(websocket, err.model_dump(mode="json"))
        return True

    if not await access_verifier.can_view_channel(current_user_id, cmd.channel_id):
        err = ErrorEvent(code="forbidden", message="Access denied to channel")
        await manager.send_json(websocket, err.model_dump(mode="json"))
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
        await manager.send_json(websocket, error.model_dump(mode="json"))
        return True
    except FanoutSubscriptionError:
        error = ErrorEvent(
            code="delivery_unavailable",
            message="Live channel subscription is temporarily unavailable",
        )
        await manager.send_json(websocket, error.model_dump(mode="json"))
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
        await manager.send_json(websocket, err.model_dump(mode="json"))
        return

    if not await access_verifier.can_send_message(
        current_user_id, cmd.channel_id, server_id=cmd.server_id
    ):
        err = ErrorEvent(code="forbidden", message="Access denied to channel")
        await manager.send_json(websocket, err.model_dump(mode="json"))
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
        await manager.send_json(websocket, ack.model_dump(mode="json"))

        event = ChannelMessageEvent(channel_id=cmd.channel_id, message=result)
        try:
            await manager.adapter.publish(cmd.channel_id, event.model_dump_json())
        except FanoutPublishError:
            error = ErrorEvent(
                code="delivery_unavailable",
                message="Message was saved but live delivery is temporarily unavailable",
            )
            await manager.send_json(websocket, error.model_dump(mode="json"))

    except (MessageValidationError, SequenceAllocationError) as e:
        err = ErrorEvent(code="validation_error", message=str(e))
        await manager.send_json(websocket, err.model_dump(mode="json"))
    except ChannelStreamFencedError:
        err = ErrorEvent(code="not_found", message="Channel not found or deleted")
        await manager.send_json(websocket, err.model_dump(mode="json"))


@router.websocket("/ws")
async def websocket_connection(
    websocket: WebSocket,
    access_verifier: Annotated[ChannelAccessVerifier, Depends(get_channel_access_verifier)],
    message_service: Annotated[MessageService, Depends(get_message_service)],
    manager: Annotated[ConnectionManager, Depends(get_connection_manager)],
) -> None:
    """Own one authenticated socket from upgrade through final cleanup.

    The route trusts only Gateway's stripped-and-injected UUID header and rejects a
    direct or malformed identity before accepting the socket. Gateway cannot inspect
    frames after upgrade, so command authorization remains here and asynchronous
    revocation may close the socket through the shared manager. The ``finally`` block
    always releases local and broker subscription ownership.
    """
    user_id_raw = websocket.headers.get("x-discordia-user-id")
    session_id_raw = websocket.headers.get("x-discordia-session-id")
    if not user_id_raw or not session_id_raw:
        await websocket.close(code=1008)
        return

    try:
        current_user_id = UUID(user_id_raw)
        current_session_id = UUID(session_id_raw)
    except (ValueError, TypeError):
        await websocket.close(code=1008)
        return

    await websocket.accept()
    manager.connect(websocket, current_user_id, current_session_id)
    await manager.send_json(websocket, ConnectedEvent().model_dump(mode="json"))

    try:
        while True:
            data, should_continue = await _receive_command_frame(websocket, manager)
            if not should_continue:
                break
            if data is None:
                continue
            if not await _dispatch_chat_command(
                websocket,
                current_user_id,
                data,
                access_verifier,
                message_service,
                manager,
            ):
                break

    except WebSocketDisconnect:
        pass
    finally:
        await manager.disconnect(websocket)
