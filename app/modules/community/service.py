"""Business logic for server creation and lifecycle operations."""

from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.community import repository
from app.modules.community.schemas import (
    ChannelResponse,
    CreateServerRequest,
    CreateServerResponse,
    ServerResponse,
)


async def create_server(
    session: AsyncSession,
    user_id: UUID,
    request: CreateServerRequest,
) -> tuple[CreateServerResponse, bool]:
    """Create a new server or return the existing one for the same request.

    Returns a tuple of ``(response, created)`` where *created* is ``True``
    when a new server was bootstrapped and ``False`` when an existing server
    matched the idempotency key (user_id + request_id).
    """
    # Idempotency check: return existing server if request_id was already used.
    existing = await repository.find_server_by_creation_request(
        session, user_id, request.request_id
    )
    if existing is not None:
        channels = await repository.find_channels_by_server(session, existing.id)
        return _build_response(existing, channels), False

    result = await repository.create_server_atomically(
        session,
        name=request.name,
        icon_url=request.icon_url,
        user_id=user_id,
        request_id=request.request_id,
    )
    await session.commit()

    return _build_response(result.server, result.channels), True


def _build_response(server, channels) -> CreateServerResponse:
    """Map persistence objects to the public response schema."""
    return CreateServerResponse(
        server=ServerResponse(
            id=server.id,
            name=server.name,
            icon_url=server.icon_url,
            owner_membership_id=server.owner_membership_id,
            default_role_id=server.default_role_id,
            created_at=server.created_at,
        ),
        channels=[
            ChannelResponse(
                id=ch.id,
                server_id=ch.server_id,
                name=ch.name,
                kind=ch.kind,
                created_at=ch.created_at,
            )
            for ch in channels
        ],
    )
