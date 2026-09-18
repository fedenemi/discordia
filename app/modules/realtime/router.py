"""Expose the WebSocket boundary for messaging and WebRTC signaling."""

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
from app.modules.realtime.adapter import get_fanout_adapter
from app.modules.realtime.manager import ConnectionManager
from app.modules.realtime.schemas import (
    ChannelMessageEvent,
    ConnectedEvent,
    ErrorEvent,
    MessageAckEvent,
    SendMessageCommand,
    SubscribeCommand,
)

router = APIRouter(tags=["realtime"])

# Module-level manager instance wired to the fanout adapter
_global_adapter = get_fanout_adapter()
_connection_manager = ConnectionManager(_global_adapter)


def get_connection_manager() -> ConnectionManager:
    """Provide the active ConnectionManager instance."""
    return _connection_manager


async def _handle_subscribe(
    websocket: WebSocket,
    current_user_id: UUID,
    data: dict[str, Any],
    access_verifier: ChannelAccessVerifier,
    message_service: MessageService,
    manager: ConnectionManager,
) -> bool:
    """Handle a channel subscription command. Return False if connection must close."""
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

    await manager.subscribe(websocket, cmd.channel_id)

    if cmd.after is not None:
        try:
            missed = await message_service.get_channel_messages_after(
                cmd.channel_id, after=cmd.after
            )
            for msg in missed:
                event = ChannelMessageEvent(channel_id=cmd.channel_id, message=msg)
                await websocket.send_json(event.model_dump(mode="json"))
        except ChannelStreamFencedError:
            err = ErrorEvent(code="not_found", message="Channel not found or deleted")
            await websocket.send_json(err.model_dump(mode="json"))
            await websocket.close(code=1008)
            return False

    return True


async def _handle_send_message(
    websocket: WebSocket,
    current_user_id: UUID,
    data: dict[str, Any],
    access_verifier: ChannelAccessVerifier,
    message_service: MessageService,
    manager: ConnectionManager,
) -> None:
    """Handle a send message command and fan out the resulting event."""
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

        ack = MessageAckEvent(
            client_message_id=cmd.client_message_id,
            message=result,
        )
        await websocket.send_json(ack.model_dump(mode="json"))

        event = ChannelMessageEvent(channel_id=cmd.channel_id, message=result)
        await manager.adapter.publish(cmd.channel_id, event.model_dump_json())

    except (MessageValidationError, SequenceAllocationError) as e:
        err = ErrorEvent(code="validation_error", message=str(e))
        await websocket.send_json(err.model_dump(mode="json"))


@router.websocket("/ws")
async def websocket_connection(
    websocket: WebSocket,
    access_verifier: Annotated[ChannelAccessVerifier, Depends(get_channel_access_verifier)],
    message_service: Annotated[MessageService, Depends(get_message_service)],
    manager: Annotated[ConnectionManager, Depends(get_connection_manager)],
) -> None:
    """Accept a connection, announce readiness, and handle realtime commands."""
    user_id_raw = websocket.headers.get("x-discordia-user-id")
    if not user_id_raw:
        await websocket.close(code=1008)
        return

    try:
        current_user_id = UUID(user_id_raw)
    except (ValueError, TypeError):
        await websocket.close(code=1008)
        return

    await websocket.accept()
    manager.connect(websocket, current_user_id)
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

            command_type = data.get("type")
            if command_type == "subscribe":
                if not await _handle_subscribe(
                    websocket, current_user_id, data, access_verifier, message_service, manager
                ):
                    break
            elif command_type == "send_message":
                await _handle_send_message(
                    websocket, current_user_id, data, access_verifier, message_service, manager
                )
            elif command_type == "websocket.disconnect":
                break
            else:
                err = ErrorEvent(
                    code="unknown_command",
                    message=f"Unknown command type: {command_type}",
                )
                await websocket.send_json(err.model_dump(mode="json"))

    except WebSocketDisconnect:
        pass
    finally:
        manager.disconnect(websocket)
