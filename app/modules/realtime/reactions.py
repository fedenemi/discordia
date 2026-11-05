"""Translate authenticated reaction commands and publish only committed state.

The application service owns policy; the MongoDB adapter owns atomic membership.
Errors expose safe codes and correlate validated request IDs. No client field can
select the reaction user. Publication uses the existing transient channel fan-out.
"""

from uuid import UUID

from pydantic import ValidationError

from app.integrations.channel_access import ChannelAccessUnavailable
from app.modules.messages.exceptions import (
    ChannelStreamFencedError,
    MessageAccessDeniedError,
    MessageNotFoundError,
    ServerStreamFencedError,
)
from app.modules.messages.reaction_repository import ReactionRepository
from app.modules.messages.reaction_schemas import ReactionAck, ReactionCommand, ReactionUpdatedEvent
from app.modules.messages.reaction_service import (
    ReactionService,
    ReactionSuspended,
    ReactionUnavailable,
)
from app.modules.realtime.publication import _acknowledge_and_publish
from app.modules.realtime.schemas import ServerSuspendedErrorEvent


async def handle_reaction(websocket, user_id: UUID, data: dict, verifier, manager) -> None:
    """Validate untrusted input before authorization, persistence or publication.

    The handshake user is the only actor. A disconnected caller cannot suppress
    fan-out after commit, and a failed publish can be retried with the same state.
    """
    try:
        request_id = UUID(data.get("request_id", ""))
    except (ValueError, TypeError, AttributeError):
        request_id = None
    try:
        command = ReactionCommand.model_validate(data)
        request_id = command.request_id
        state = websocket.app.state
        service = ReactionService(
            ReactionRepository(state.mongo_database, state.mongo_client), verifier, manager
        )
        result = await service.execute(command, user_id)
    except ValidationError:
        await _error(manager, websocket, "invalid_format", request_id)
        return
    except ReactionSuspended as exc:
        error = ServerSuspendedErrorEvent(channel_id=command.channel_id, server_id=exc.server_id)
        await manager.send_json(
            websocket, {**error.model_dump(mode="json"), "request_id": str(request_id)}
        )
        return
    except MessageAccessDeniedError:
        await _error(manager, websocket, "forbidden", request_id)
        return
    except (MessageNotFoundError, ChannelStreamFencedError, ServerStreamFencedError):
        await _error(manager, websocket, "not_found", request_id)
        return
    except (ReactionUnavailable, ChannelAccessUnavailable):
        await _error(manager, websocket, "reaction_unavailable", request_id)
        return
    ack = ReactionAck(**result.model_dump(), request_id=request_id)
    event = ReactionUpdatedEvent(**result.model_dump())
    await _acknowledge_and_publish(
        websocket,
        command.channel_id,
        ack.model_dump(mode="json"),
        event.model_dump_json(),
        "Reaction was saved but live delivery is temporarily unavailable",
        manager,
        request_id,
    )


async def _error(manager, websocket, code: str, request_id: UUID | None) -> None:
    """Never echo malformed input, authority details or upstream exception text."""
    await manager.send_json(
        websocket,
        {
            "type": "error",
            "code": code,
            "message": "Reaction could not be processed",
            **({"request_id": str(request_id)} if request_id else {}),
        },
    )
