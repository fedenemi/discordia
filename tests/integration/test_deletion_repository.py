"""PostgreSQL integration tests for channel deletion repository operations."""

from uuid import uuid4

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession

from app.modules.community.models import (
    Channel,
    CommunityOutbox,
    Membership,
    MembershipRole,
    Role,
    RolePermission,
    Server,
)
from app.modules.community.repository import (
    delete_channel_with_tombstone,
    find_channel_by_id,
    get_effective_permissions,
    record_purge_acknowledgement,
)

pytestmark = pytest.mark.integration


async def _seed_server_with_member(session: AsyncSession) -> dict:
    """Create a minimal server with owner membership and default role."""
    from uuid import uuid4

    server_id = uuid4()
    membership_id = uuid4()
    role_id = uuid4()
    user_id = uuid4()

    server = Server(
        id=server_id,
        name="Test Server",
        created_by_user_id=user_id,
        creation_request_id=uuid4(),
        owner_membership_id=membership_id,
        default_role_id=role_id,
    )
    session.add(server)
    await session.flush([server])

    membership = Membership(id=membership_id, server_id=server_id, user_id=user_id)
    role = Role(id=role_id, server_id=server_id, name="Member", hierarchy_position=0)
    session.add(membership)
    session.add(role)
    await session.flush([membership, role])

    session.add(
        MembershipRole(
            server_id=server_id,
            membership_id=membership_id,
            role_id=role_id,
        )
    )
    session.add(RolePermission(role_id=role_id, permission="view_channels"))
    session.add(RolePermission(role_id=role_id, permission="manage_channels"))

    channel = Channel(
        id=uuid4(),
        server_id=server_id,
        name="general",
        kind="text",
        position=0,
    )
    session.add(channel)
    await session.flush()

    return {
        "server": server,
        "membership": membership,
        "role": role,
        "channel": channel,
        "user_id": user_id,
    }


async def test_effective_permissions_returns_union(
    database_connection: AsyncConnection,
) -> None:
    """Verify that permission query returns the correct union of role grants."""
    async with AsyncSession(bind=database_connection, expire_on_commit=False) as session:
        seed = await _seed_server_with_member(session)

        is_owner, permissions = await get_effective_permissions(
            session, seed["server"].id, seed["user_id"]
        )

        assert is_owner is True
        assert "view_channels" in permissions
        assert "manage_channels" in permissions


async def test_delete_channel_creates_tombstone_and_outbox(
    database_connection: AsyncConnection,
) -> None:
    """Verify atomic delete creates tombstone and outbox event."""
    async with AsyncSession(bind=database_connection, expire_on_commit=False) as session:
        seed = await _seed_server_with_member(session)
        channel = seed["channel"]
        server = seed["server"]

        tombstone = await delete_channel_with_tombstone(
            session,
            channel=channel,
            server=server,
            user_id=seed["user_id"],
        )

        assert tombstone.channel_id == channel.id
        assert tombstone.server_id == server.id
        assert tombstone.messages_purged_at is None
        assert tombstone.notifications_purged_at is None

        # Channel row should be gone.
        found = await find_channel_by_id(session, server.id, channel.id)
        assert found is None

        # Outbox event should exist.
        outbox_result = await session.execute(
            select(CommunityOutbox).where(
                CommunityOutbox.server_id == server.id,
                CommunityOutbox.event_type == "servers.channel_deleted.v1",
            )
        )
        outbox = outbox_result.scalar_one()
        assert outbox.payload["channel_id"] == str(channel.id)


async def test_purge_acknowledgement_is_idempotent(
    database_connection: AsyncConnection,
) -> None:
    """Verify that recording the same ack twice preserves the first timestamp."""
    async with AsyncSession(bind=database_connection, expire_on_commit=False) as session:
        seed = await _seed_server_with_member(session)
        channel = seed["channel"]

        await delete_channel_with_tombstone(
            session,
            channel=channel,
            server=seed["server"],
            user_id=seed["user_id"],
        )
        source_id = await session.scalar(
            select(CommunityOutbox.id).where(
                CommunityOutbox.event_type == "servers.channel_deleted.v1"
            )
        )
        assert source_id is not None

        first = await record_purge_acknowledgement(
            session, channel.id, seed["server"].id, source_id, "communications"
        )
        assert first is not None
        first_time = first.messages_purged_at

        second = await record_purge_acknowledgement(
            session, channel.id, seed["server"].id, source_id, "communications"
        )
        assert second.messages_purged_at == first_time

        with pytest.raises(ValueError):
            await record_purge_acknowledgement(
                session, channel.id, seed["server"].id, uuid4(), "notifications"
            )
        assert second.notifications_purged_at is None
