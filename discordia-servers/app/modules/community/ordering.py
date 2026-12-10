"""Authorize and commit manual category and channel ordering.

The public request carries one bounded move and the last navigation order
revision. Servers remains the policy owner: Gateway supplies identity, while
this service rechecks current membership and ``manage_channels`` authority
after acquiring the server-wide mutation fence.
"""

from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.action_log import log_action
from app.modules.community import ordering_repository, repository
from app.modules.community.live_events import record_navigation_changed
from app.modules.community.models import Server
from app.modules.community.schemas import ReorderNavigationRequest, ReorderNavigationResponse

_CHANNEL_MANAGEMENT_PERMISSIONS = frozenset({"manage_channels", "administrator"})


async def require_channel_manager(session: AsyncSession, user_id: UUID, server_id: UUID) -> Server:
    """Lock the active server, then recheck current membership and authority.

    Every ordering-aware mutation uses this server-first fence. A waiter reads
    the newly committed ``order_version`` after acquiring the lock, preventing
    two clients from both applying the same observed revision. Membership and
    grants are evaluated while the fence is held because an earlier navigation
    response is never authorization for a later write.
    """
    server = await ordering_repository.lock_active_server(session, server_id)
    if server is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Server not found")
    membership_server = await repository.find_server_for_member(session, user_id, server_id)
    if membership_server is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Server not found")
    is_owner, permissions = await repository.get_effective_permissions(session, server_id, user_id)
    if not is_owner and not permissions & _CHANNEL_MANAGEMENT_PERMISSIONS:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="Missing required permission"
        )
    return server


async def reorder_navigation(
    session: AsyncSession,
    user_id: UUID,
    server_id: UUID,
    request: ReorderNavigationRequest,
) -> ReorderNavigationResponse:
    """Apply one category or channel move with optimistic race detection.

    Positions are zero-based and dense inside their group. A same-position move
    is a checked no-op, but a stale revision conflicts even for a no-op so a
    client cannot mistake an old layout for the current one. The response follows
    commit and reports the authoritative revision for a later move.
    """
    server = await require_channel_manager(session, user_id, server_id)
    if int(request.order_version) != server.order_version:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Navigation order version conflict",
        )

    observed_order = server.order_version
    if request.resource_type == "category":
        category_id = await _reorder_category(session, server, request)
    else:
        category_id = await _reorder_channel(session, server, request)
    if server.order_version != observed_order:
        record_navigation_changed(session, server)

    response = ReorderNavigationResponse(
        resource_type=request.resource_type,
        resource_id=request.resource_id,
        category_id=category_id,
        position=request.position,
        order_version=str(server.order_version),
    )
    await session.commit()
    if server.order_version != observed_order:
        log_action(
            "Navigation reordered",
            server_id=server_id,
            resource_type=request.resource_type,
            resource_id=request.resource_id,
            actor_user_id=user_id,
        )
    return response


async def _reorder_category(
    session: AsyncSession,
    server: Server,
    request: ReorderNavigationRequest,
) -> None:
    """Validate and apply one category move inside the caller's locked transaction."""
    category = await ordering_repository.find_category_for_update(
        session, server.id, request.resource_id
    )
    if category is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Category not found")
    count = await ordering_repository.category_count(session, server.id)
    if request.position >= count:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Invalid navigation position",
        )
    await ordering_repository.reorder_category(session, server, category, request.position)
    return None


async def _reorder_channel(
    session: AsyncSession,
    server: Server,
    request: ReorderNavigationRequest,
) -> UUID | None:
    """Validate channel scope and bounds before applying one persisted move."""
    channel = await ordering_repository.find_channel_for_update(
        session, server.id, request.resource_id
    )
    if channel is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Channel not found")
    destination_id = request.category_id
    if destination_id is not None:
        category = await repository.find_category_by_id(session, server.id, destination_id)
        if category is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Category not found")
    destination_count = await ordering_repository.channel_count(session, server.id, destination_id)
    maximum_position = (
        destination_count - 1 if destination_id == channel.category_id else destination_count
    )
    if request.position > maximum_position:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Invalid navigation position",
        )
    if destination_id != channel.category_id:
        duplicate = await repository.find_channel_by_name(
            session, server.id, destination_id, channel.name
        )
        if duplicate is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Channel name already exists in this scope",
            )
    await ordering_repository.reorder_channel(
        session, server, channel, destination_id, request.position
    )
    return destination_id
