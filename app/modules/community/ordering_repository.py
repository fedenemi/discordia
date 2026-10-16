"""Persist dense navigation order behind the server-wide mutation fence.

Application services own membership, permission, target, and optimistic-version
policy. This adapter owns PostgreSQL row locks and set-based position shifts.
Every writer locks the active server first, which serializes tail allocation and
multi-row moves without holding a lock beyond the caller-owned transaction.
"""

from uuid import UUID

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.community.models import Category, Channel, Server


async def lock_active_server(session: AsyncSession, server_id: UUID) -> Server | None:
    """Lock and refresh the active server that fences every ordering mutation.

    Refreshing matters after a wait: a competing mutation may have advanced
    ``order_version`` before this transaction acquired the row. The caller must
    recheck membership, grants, and any client revision while holding this lock,
    then commit or roll back the same transaction.
    """
    result = await session.execute(
        select(Server)
        .where(
            Server.id == server_id,
            Server.suspended_at.is_(None),
            Server.deleted_at.is_(None),
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return result.scalar_one_or_none()


async def find_category_for_update(
    session: AsyncSession, server_id: UUID, category_id: UUID
) -> Category | None:
    """Lock one category after the server fence without crossing server scope."""
    result = await session.execute(
        select(Category)
        .where(Category.server_id == server_id, Category.id == category_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return result.scalar_one_or_none()


async def find_channel_for_update(
    session: AsyncSession, server_id: UUID, channel_id: UUID
) -> Channel | None:
    """Lock one channel after the server fence and refresh its current placement."""
    result = await session.execute(
        select(Channel)
        .where(Channel.server_id == server_id, Channel.id == channel_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return result.scalar_one_or_none()


async def next_category_position(session: AsyncSession, server_id: UUID) -> int:
    """Return the append position while the caller holds the server lock."""
    maximum = await session.scalar(
        select(func.max(Category.position)).where(Category.server_id == server_id)
    )
    return 0 if maximum is None else maximum + 1


async def next_channel_position(
    session: AsyncSession, server_id: UUID, category_id: UUID | None
) -> int:
    """Return the append position inside one category or synthetic General group."""
    statement = select(func.max(Channel.position)).where(Channel.server_id == server_id)
    statement = (
        statement.where(Channel.category_id.is_(None))
        if category_id is None
        else statement.where(Channel.category_id == category_id)
    )
    maximum = await session.scalar(statement)
    return 0 if maximum is None else maximum + 1


async def category_count(session: AsyncSession, server_id: UUID) -> int:
    """Count categories only for validating one bounded target index."""
    return int(
        await session.scalar(select(func.count(Category.id)).where(Category.server_id == server_id))
        or 0
    )


async def channel_count(session: AsyncSession, server_id: UUID, category_id: UUID | None) -> int:
    """Count channels in one real or synthetic group for target validation."""
    statement = select(func.count(Channel.id)).where(Channel.server_id == server_id)
    statement = (
        statement.where(Channel.category_id.is_(None))
        if category_id is None
        else statement.where(Channel.category_id == category_id)
    )
    return int(await session.scalar(statement) or 0)


def advance_order_version(server: Server) -> int:
    """Advance the locked server revision once for one visible ordering change."""
    server.order_version += 1
    return server.order_version


async def reorder_category(
    session: AsyncSession,
    server: Server,
    category: Category,
    target_position: int,
) -> bool:
    """Move one category with set-based shifts and one revision increment.

    The deferred unique position constraint permits intermediate collisions while
    the range and target exchange indexes; commit still rejects a non-unique final
    state. A request for the current position is a checked no-op.
    """
    current_position = category.position
    if target_position == current_position:
        return False
    if target_position < current_position:
        condition = (Category.position >= target_position) & (Category.position < current_position)
        shift = Category.position + 1
    else:
        condition = (Category.position > current_position) & (Category.position <= target_position)
        shift = Category.position - 1
    await session.execute(
        update(Category)
        .where(Category.server_id == server.id, condition)
        .values(position=shift)
        .execution_options(synchronize_session=False)
    )
    category.position = target_position
    advance_order_version(server)
    await session.flush()
    return True


def _channel_group(channel_category, category_id: UUID | None):
    """Build the nullable category predicate shared by position updates."""
    return channel_category.is_(None) if category_id is None else channel_category == category_id


async def _close_channel_gap(
    session: AsyncSession,
    server_id: UUID,
    category_id: UUID | None,
    removed_position: int,
) -> None:
    """Shift later peers left after one channel leaves a group."""
    await session.execute(
        update(Channel)
        .where(
            Channel.server_id == server_id,
            _channel_group(Channel.category_id, category_id),
            Channel.position > removed_position,
        )
        .values(position=Channel.position - 1)
        .execution_options(synchronize_session=False)
    )


async def reorder_channel(
    session: AsyncSession,
    server: Server,
    channel: Channel,
    destination_category_id: UUID | None,
    target_position: int,
) -> bool:
    """Move one channel within or across groups under the locked server revision.

    Same-group moves shift only the intervening range. Cross-group moves close
    the source gap and open the requested destination slot. Only a category
    change advances the channel metadata version; all ordering concurrency uses
    the separate server ``order_version``.
    """
    source_category_id = channel.category_id
    source_position = channel.position
    if source_category_id == destination_category_id:
        if source_position == target_position:
            return False
        await _shift_channel_group(
            session,
            server.id,
            source_category_id,
            source_position,
            target_position,
        )
    else:
        await _move_channel_between_groups(
            session,
            server.id,
            channel,
            destination_category_id,
            target_position,
        )
    channel.position = target_position
    advance_order_version(server)
    await session.flush()
    return True


async def _shift_channel_group(
    session: AsyncSession,
    server_id: UUID,
    category_id: UUID | None,
    source_position: int,
    target_position: int,
) -> None:
    """Shift only the peers crossed by one same-group channel move."""
    if target_position < source_position:
        condition = (Channel.position >= target_position) & (Channel.position < source_position)
        shift = Channel.position + 1
    else:
        condition = (Channel.position > source_position) & (Channel.position <= target_position)
        shift = Channel.position - 1
    await session.execute(
        update(Channel)
        .where(
            Channel.server_id == server_id,
            _channel_group(Channel.category_id, category_id),
            condition,
        )
        .values(position=shift)
        .execution_options(synchronize_session=False)
    )


async def _move_channel_between_groups(
    session: AsyncSession,
    server_id: UUID,
    channel: Channel,
    destination_category_id: UUID | None,
    target_position: int,
) -> None:
    """Close the source gap, open the destination slot, and change placement."""
    await _close_channel_gap(session, server_id, channel.category_id, channel.position)
    await session.execute(
        update(Channel)
        .where(
            Channel.server_id == server_id,
            _channel_group(Channel.category_id, destination_category_id),
            Channel.position >= target_position,
        )
        .values(position=Channel.position + 1)
        .execution_options(synchronize_session=False)
    )
    channel.category_id = destination_category_id
    channel.version += 1


async def update_channel(
    session: AsyncSession,
    server: Server,
    channel: Channel,
    *,
    name: str | None,
    topic: str | None,
    category_was_provided: bool,
    category_id: UUID | None,
) -> Channel:
    """Apply one locked metadata update and append a cross-group move atomically.

    A category change closes the old group and appends to the current destination
    tail. It advances both revisions once because the channel placement and the
    server order changed. Name/topic-only updates retain the order revision.
    """
    if category_was_provided and category_id != channel.category_id:
        target_position = await next_channel_position(session, server.id, category_id)
        await _close_channel_gap(session, server.id, channel.category_id, channel.position)
        channel.category_id = category_id
        channel.position = target_position
        advance_order_version(server)
    if name is not None:
        channel.name = name
    if topic is not None:
        channel.topic = topic
    channel.version += 1
    await session.flush()
    return channel


async def remove_channel_from_order(
    session: AsyncSession, server: Server, channel: Channel
) -> None:
    """Close the deleted channel's group and advance order in the same transaction."""
    await _close_channel_gap(session, server.id, channel.category_id, channel.position)
    advance_order_version(server)
    await session.flush()
