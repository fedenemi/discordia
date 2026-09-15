"""PostgreSQL coverage for member-scoped server navigation reads."""

from uuid import UUID, uuid4

import pytest
from sqlalchemy import insert
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession

from app.modules.community.models import Channel, Membership, Role, Server
from app.modules.community.repository import find_server_for_member


async def _seed_server_with_member(
    connection: AsyncConnection,
) -> tuple[UUID, UUID, UUID, UUID]:
    """Create one server with an owner, a member, and a navigation channel."""
    server_id = uuid4()
    owner_user_id = uuid4()
    owner_membership_id = uuid4()
    default_role_id = uuid4()
    member_user_id = uuid4()
    outsider_user_id = uuid4()

    await connection.execute(
        insert(Server).values(
            id=server_id,
            name="Navigation Server",
            created_by_user_id=owner_user_id,
            creation_request_id=uuid4(),
            owner_membership_id=owner_membership_id,
            default_role_id=default_role_id,
        )
    )
    await connection.execute(
        insert(Membership).values(
            id=owner_membership_id,
            server_id=server_id,
            user_id=owner_user_id,
        )
    )
    await connection.execute(
        insert(Role).values(
            id=default_role_id,
            server_id=server_id,
            name="Member",
            hierarchy_position=0,
        )
    )
    await connection.execute(
        insert(Membership).values(
            id=uuid4(),
            server_id=server_id,
            user_id=member_user_id,
        )
    )
    await connection.execute(
        insert(Channel).values(
            id=uuid4(),
            server_id=server_id,
            category_id=None,
            name="general",
            kind="text",
        )
    )

    return server_id, owner_user_id, member_user_id, outsider_user_id


@pytest.mark.integration
async def test_member_scoped_server_lookup_allows_members_and_hides_outsiders(
    database_connection: AsyncConnection,
) -> None:
    server_id, owner_user_id, member_user_id, outsider_user_id = await _seed_server_with_member(
        database_connection
    )

    async with AsyncSession(bind=database_connection, expire_on_commit=False) as session:
        owner_server = await find_server_for_member(session, owner_user_id, server_id)
        member_server = await find_server_for_member(session, member_user_id, server_id)
        outsider_server = await find_server_for_member(session, outsider_user_id, server_id)

    assert owner_server is not None
    assert owner_server.id == server_id
    assert member_server is not None
    assert member_server.id == server_id
    assert outsider_server is None
