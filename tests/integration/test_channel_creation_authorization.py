"""HTTP and PostgreSQL coverage for channel creation authorization."""

from uuid import uuid4

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, insert, select
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession

from app.core.factory import create_app
from app.db.session import get_session
from app.modules.community.models import (
    Channel,
    Membership,
    MembershipRole,
    Role,
    RolePermission,
    Server,
)


@pytest.mark.integration
async def test_channel_creation_requires_owner_or_channel_management_grant(
    database_connection: AsyncConnection,
) -> None:
    server_id, owner_id, default_member_id, manager_id, administrator_id, outsider_id = [
        uuid4() for _ in range(6)
    ]
    owner_membership_id, default_membership_id, manager_membership_id, admin_membership_id = [
        uuid4() for _ in range(4)
    ]
    default_role_id, manager_role_id, admin_role_id = [uuid4() for _ in range(3)]

    await database_connection.execute(
        insert(Server).values(
            id=server_id,
            name="Channel authorization server",
            created_by_user_id=owner_id,
            creation_request_id=uuid4(),
            owner_membership_id=owner_membership_id,
            default_role_id=default_role_id,
        )
    )
    for membership_id, user_id in [
        (owner_membership_id, owner_id),
        (default_membership_id, default_member_id),
        (manager_membership_id, manager_id),
        (admin_membership_id, administrator_id),
    ]:
        await database_connection.execute(
            insert(Membership).values(id=membership_id, server_id=server_id, user_id=user_id)
        )
    for role_id, name, position in [
        (default_role_id, "Member", 0),
        (manager_role_id, "Channel manager", 1),
        (admin_role_id, "Administrator", 2),
    ]:
        await database_connection.execute(
            insert(Role).values(
                id=role_id, server_id=server_id, name=name, hierarchy_position=position
            )
        )
    for membership_id, role_id in [
        (default_membership_id, default_role_id),
        (manager_membership_id, manager_role_id),
        (admin_membership_id, admin_role_id),
    ]:
        await database_connection.execute(
            insert(MembershipRole).values(
                server_id=server_id, membership_id=membership_id, role_id=role_id
            )
        )
    for role_id, permission in [
        (manager_role_id, "manage_channels"),
        (admin_role_id, "administrator"),
    ]:
        await database_connection.execute(
            insert(RolePermission).values(role_id=role_id, permission=permission)
        )

    app = create_app()

    async def database_session():
        async with AsyncSession(bind=database_connection, expire_on_commit=False) as session:
            yield session

    app.dependency_overrides[get_session] = database_session
    url = f"/api/v1/servers/{server_id}/channels"
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        for user_id, name, kind in [
            (owner_id, "owner-text", "text"),
            (owner_id, "owner-voice", "voice"),
            (manager_id, "manager-text", "text"),
            (administrator_id, "admin-voice", "voice"),
        ]:
            response = await client.post(
                url,
                json={"name": name, "kind": kind},
                headers={"X-Discordia-User-Id": str(user_id)},
            )
            assert response.status_code == 201
            assert response.json()["name"] == name
            assert response.json()["kind"] == kind

        channel_count = (
            select(func.count()).select_from(Channel).where(Channel.server_id == server_id)
        )
        assert await database_connection.scalar(channel_count) == 4

        denied = await client.post(
            url,
            json={"name": "denied", "kind": "text"},
            headers={"X-Discordia-User-Id": str(default_member_id)},
        )
        assert denied.status_code == 403
        assert denied.json() == {"detail": "Missing required permission"}
        assert await database_connection.scalar(channel_count) == 4

        outsider = await client.post(
            url,
            json={"name": "outsider", "kind": "text"},
            headers={"X-Discordia-User-Id": str(outsider_id)},
        )
        assert outsider.status_code == 404
        assert outsider.json() == {"detail": "Server not found"}
        assert await database_connection.scalar(channel_count) == 4
