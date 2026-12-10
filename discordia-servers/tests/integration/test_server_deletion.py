"""PostgreSQL integration coverage for terminal administrative server deletion."""

import asyncio
from datetime import UTC, datetime
from uuid import uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy import func, select

from app.db.session import create_session_factory
from app.modules.community.administration import AdministrativeActor
from app.modules.community.administration_repository import SqlAlchemyAdministrativeServerRepository
from app.modules.community.models import (
    Category,
    Channel,
    CommunityOutbox,
    Invitation,
    Membership,
    MembershipRole,
    Role,
    RolePermission,
    Server,
    ServerDeletion,
)
from app.modules.community.repository import create_server_atomically, list_servers_for_member
from app.modules.community.schemas import CreateCategoryRequest
from app.modules.community.server_deletion import delete_server
from app.modules.community.server_deletion_repository import (
    SqlAlchemyServerDeletionRepository,
    record_server_purge_acknowledgement,
)
from app.modules.community.service import create_category

pytestmark = pytest.mark.integration


async def test_deletion_removes_owned_graph_and_closes_after_exact_receipts(
    runtime_engine, fixture_community_cleanup
) -> None:
    factory = create_session_factory(runtime_engine)
    owner, member, staff = uuid4(), uuid4(), uuid4()
    async with factory.begin() as session:
        created = await create_server_atomically(
            session,
            name="Terminal study group",
            icon_url="https://cdn.example/icon.png",
            user_id=owner,
            request_id=uuid4(),
        )
        server_id = created.server.id
        fixture_community_cleanup.add(server_id)
        category = Category(server_id=server_id, name="Archive", position=0)
        role = Role(server_id=server_id, name="Reviewer", hierarchy_position=1)
        membership = Membership(server_id=server_id, user_id=member)
        session.add_all([category, role, membership])
        await session.flush()
        session.add_all(
            [
                RolePermission(role_id=role.id, permission="view_channels"),
                MembershipRole(
                    server_id=server_id,
                    membership_id=membership.id,
                    role_id=role.id,
                ),
                Invitation(
                    server_id=server_id,
                    created_by_user_id=owner,
                    token_hash=uuid4().bytes + uuid4().bytes,
                ),
            ]
        )

    requested_at = datetime(2026, 10, 11, 16, tzinfo=UTC)
    async with factory() as session:
        response = await delete_server(
            SqlAlchemyServerDeletionRepository(session),
            AdministrativeActor(staff, True),
            server_id,
            "Terminal study group",
            clock=lambda: requested_at,
        )

    assert response.status == "pending"
    async with factory() as session:
        root = await session.get(Server, server_id)
        assert root.deleted_at == requested_at
        assert root.deleted_by_user_id == staff
        assert root.owner_membership_id is None
        assert root.default_role_id is None
        assert root.icon_url is None
        for model in (Channel, Category, Invitation, Membership, MembershipRole, Role):
            assert (
                await session.scalar(
                    select(func.count()).select_from(model).where(model.server_id == server_id)
                )
                == 0
            )
        assert (
            await session.scalar(
                select(func.count())
                .select_from(RolePermission)
                .join(Role, Role.id == RolePermission.role_id)
                .where(Role.server_id == server_id)
            )
            == 0
        )
        event = await session.get(CommunityOutbox, response.deletion_event_id)
        assert event.event_type == "servers.server_deleted.v1"
        assert event.payload == {
            "server_id": str(server_id),
            "access_version": response.access_version,
            "requested_by_user_id": str(staff),
            "requested_at": requested_at.isoformat(),
        }
        assert await list_servers_for_member(session, owner, 50, None) == []
        staff_results = await SqlAlchemyAdministrativeServerRepository(session).list_servers(
            50, "Terminal study group", None
        )
        assert server_id not in {summary.id for summary in staff_results}

    async with factory() as session:
        replay = await delete_server(
            SqlAlchemyServerDeletionRepository(session),
            AdministrativeActor(staff, True),
            server_id,
            "Terminal study group",
        )
    assert replay == response

    async with factory.begin() as session:
        first = await record_server_purge_acknowledgement(
            session, server_id, response.deletion_event_id, "communications"
        )
        assert first.completed_at is None
    async with factory.begin() as session:
        await record_server_purge_acknowledgement(
            session, server_id, response.deletion_event_id, "communications"
        )
    async with factory.begin() as session:
        completed = await record_server_purge_acknowledgement(
            session, server_id, response.deletion_event_id, "notifications"
        )
        assert completed.completed_at is not None
    async with factory() as session:
        assert (
            await session.scalar(
                select(func.count())
                .select_from(CommunityOutbox)
                .where(
                    CommunityOutbox.server_id == server_id,
                    CommunityOutbox.event_type == "servers.server_deleted.v1",
                )
            )
            == 1
        )


async def test_waiting_channel_mutation_cannot_recreate_data_after_deletion(
    runtime_engine, fixture_community_cleanup
) -> None:
    factory = create_session_factory(runtime_engine)
    owner, staff = uuid4(), uuid4()
    async with factory.begin() as session:
        created = await create_server_atomically(
            session,
            name="Concurrent deletion",
            icon_url=None,
            user_id=owner,
            request_id=uuid4(),
        )
        server_id = created.server.id
        fixture_community_cleanup.add(server_id)

    deletion_session = factory()
    repository = SqlAlchemyServerDeletionRepository(deletion_session)
    server = await repository.lock_active_server(server_id)
    assert server is not None

    async def create_waiting_category():
        async with factory() as session:
            return await create_category(
                session,
                owner,
                server_id,
                CreateCategoryRequest(name="Too late"),
            )

    contender = asyncio.create_task(create_waiting_category())
    done, _ = await asyncio.wait({contender}, timeout=0.1)
    assert not done
    await repository.start_deletion(
        server,
        staff,
        datetime(2026, 10, 11, 17, tzinfo=UTC),
    )
    await repository.commit()
    await deletion_session.close()

    with pytest.raises(HTTPException) as error:
        await contender
    assert error.value.status_code == 404
    async with factory() as session:
        assert (
            await session.scalar(
                select(func.count()).select_from(Category).where(Category.server_id == server_id)
            )
            == 0
        )
        deletion = await session.get(ServerDeletion, server_id)
        assert deletion is not None
