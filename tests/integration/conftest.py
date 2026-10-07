"""Committed community fixtures for real transaction and HTTP boundary tests."""

from types import SimpleNamespace
from uuid import uuid4

import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select

from app.core.config import GatewayIngressSettings, InvitationSettings
from app.core.factory import create_app
from app.db.session import create_session_factory
from app.modules.community.models import (
    Channel,
    CommunityOutbox,
    Membership,
    MembershipRole,
    Role,
    RolePermission,
    Server,
)
from app.modules.community.repository import create_server_atomically


@pytest_asyncio.fixture
async def invitation_community(runtime_engine):
    factory = create_session_factory(runtime_engine)
    owner, inviter, peer, administrator, unprivileged = [uuid4() for _ in range(5)]
    async with factory.begin() as session:
        created = await create_server_atomically(
            session,
            name="Invitation study group",
            icon_url=None,
            user_id=owner,
            request_id=uuid4(),
        )
        server = created.server
        admin_role = Role(server_id=server.id, name="Admin", hierarchy_position=1)
        session.add(admin_role)
        await session.flush()
        session.add(RolePermission(role_id=admin_role.id, permission="administrator"))
        memberships = {}
        for user_id, role_id in [
            (inviter, server.default_role_id),
            (peer, server.default_role_id),
            (administrator, admin_role.id),
            (unprivileged, None),
        ]:
            membership = Membership(server_id=server.id, user_id=user_id)
            session.add(membership)
            await session.flush()
            memberships[user_id] = membership.id
            if role_id is not None:
                session.add(
                    MembershipRole(
                        server_id=server.id,
                        membership_id=membership.id,
                        role_id=role_id,
                    )
                )
    return SimpleNamespace(
        server_id=server.id,
        owner=owner,
        inviter=inviter,
        peer=peer,
        administrator=administrator,
        unprivileged=unprivileged,
        default_role_id=server.default_role_id,
        memberships=memberships,
    )


@pytest_asyncio.fixture
async def invitation_client(runtime_engine, integration_database):
    settings = integration_database.runtime.model_copy(
        update={
            "gateway": GatewayIngressSettings(service_credential="integration-only-gateway"),
            "invitations": InvitationSettings(
                landing_url="https://discordia-app.onrender.com/invite"
            ),
        }
    )
    app = create_app(settings=settings)
    app.state.settings = settings
    app.state.session_factory = create_session_factory(runtime_engine)
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
        headers={"X-Discordia-Gateway-Authorization": "integration-only-gateway"},
    ) as client:
        yield client


@pytest_asyncio.fixture
async def role_community(runtime_engine):
    """Commit split grants and position gaps so independent transactions can observe them."""
    factory = create_session_factory(runtime_engine)
    owner, member, manager, administrator, named_admin, channel_manager, outsider = (
        uuid4() for _ in range(7)
    )
    async with factory.begin() as session:
        created = await create_server_atomically(
            session, name="Role study group", icon_url=None, user_id=owner, request_id=uuid4()
        )
        server = created.server
        definitions = [
            ("Manager", 1, ["manage_roles"]),
            ("Voice", 3, ["speak", "connect_voice"]),
            ("Text", 7, ["view_channels", "send_messages", "create_invites"]),
            ("Operations", 12, ["administrator"]),
            ("Admin", 15, []),
            ("Channels", 18, ["manage_channels"]),
        ]
        roles = {}
        for name, position, grants in definitions:
            role = Role(server_id=server.id, name=name, hierarchy_position=position)
            session.add(role)
            await session.flush([role])
            roles[name] = role.id
            session.add_all([RolePermission(role_id=role.id, permission=grant) for grant in grants])
        memberships = {owner: server.owner_membership_id}
        for actor, assigned in [
            (member, [server.default_role_id]),
            (manager, [roles["Manager"], roles["Voice"], roles["Text"]]),
            (administrator, [roles["Operations"]]),
            (named_admin, [roles["Admin"]]),
            (channel_manager, [roles["Channels"]]),
        ]:
            membership = Membership(server_id=server.id, user_id=actor)
            session.add(membership)
            await session.flush([membership])
            memberships[actor] = membership.id
            session.add_all(
                [
                    MembershipRole(
                        server_id=server.id, membership_id=membership.id, role_id=role_id
                    )
                    for role_id in assigned
                ]
            )
    return SimpleNamespace(
        server_id=server.id,
        default_role_id=server.default_role_id,
        owner=owner,
        member=member,
        manager=manager,
        administrator=administrator,
        named_admin=named_admin,
        channel_manager=channel_manager,
        outsider=outsider,
        memberships=memberships,
        roles=roles,
    )


@pytest_asyncio.fixture
async def role_state(runtime_engine):
    """Read persisted state from a separate transaction, including protected side effects."""
    factory = create_session_factory(runtime_engine)

    async def snapshot(server_id):
        async with factory() as session:
            server = await session.get(Server, server_id)
            roles = (
                await session.execute(
                    select(Role.id, Role.name, Role.hierarchy_position, Role.version)
                    .where(Role.server_id == server_id)
                    .order_by(Role.hierarchy_position, Role.id)
                )
            ).all()
            permissions = (
                await session.execute(
                    select(RolePermission.role_id, RolePermission.permission)
                    .join(Role, Role.id == RolePermission.role_id)
                    .where(Role.server_id == server_id)
                    .order_by(RolePermission.role_id, RolePermission.permission)
                )
            ).all()
            assignments = (
                await session.execute(
                    select(
                        MembershipRole.membership_id,
                        MembershipRole.role_id,
                        MembershipRole.assigned_by_user_id,
                        MembershipRole.assigned_at,
                    )
                    .where(MembershipRole.server_id == server_id)
                    .order_by(MembershipRole.membership_id, MembershipRole.role_id)
                )
            ).all()
            outbox = (
                await session.execute(
                    select(CommunityOutbox.id, CommunityOutbox.event_type, CommunityOutbox.payload)
                    .where(CommunityOutbox.server_id == server_id)
                    .order_by(CommunityOutbox.id)
                )
            ).all()
            return {
                "default_role_id": server.default_role_id,
                "access_version": server.access_version,
                "roles": roles,
                "permissions": permissions,
                "assignments": assignments,
                "outbox": outbox,
            }

    return snapshot


@pytest_asyncio.fixture
async def role_edit_community(runtime_engine, role_community):
    """Add a second current assignee without inventing assignment HTTP behavior."""
    c = role_community
    factory = create_session_factory(runtime_engine)
    peer = uuid4()
    async with factory.begin() as session:
        membership = Membership(server_id=c.server_id, user_id=peer)
        session.add(membership)
        await session.flush([membership])
        session.add(
            MembershipRole(
                server_id=c.server_id, membership_id=membership.id, role_id=c.default_role_id
            )
        )
        channels = (
            await session.execute(
                select(Channel.id, Channel.kind).where(Channel.server_id == c.server_id)
            )
        ).all()
    c.peer = peer
    c.memberships[peer] = membership.id
    c.text_channel = next(row.id for row in channels if row.kind == "text")
    c.voice_channel = next(row.id for row in channels if row.kind == "voice")
    return c


@pytest_asyncio.fixture
async def role_edit_state(runtime_engine, role_state):
    """Include audit and row identity so no-op and rollback cannot hide a rewrite."""
    factory = create_session_factory(runtime_engine)

    async def snapshot(server_id):
        state = await role_state(server_id)
        async with factory() as session:
            state["role_audit"] = (
                await session.execute(
                    select(Role.id, Role.created_at, Role.updated_at)
                    .where(Role.server_id == server_id)
                    .order_by(Role.id)
                )
            ).all()
            state["memberships"] = (
                await session.execute(
                    select(Membership.id, Membership.user_id, Membership.joined_at)
                    .where(Membership.server_id == server_id)
                    .order_by(Membership.id)
                )
            ).all()
            state["event_rows"] = (
                await session.execute(
                    select(
                        CommunityOutbox.id,
                        CommunityOutbox.server_id,
                        CommunityOutbox.access_version,
                        CommunityOutbox.event_type,
                        CommunityOutbox.payload,
                        CommunityOutbox.created_at,
                        CommunityOutbox.published_at,
                    )
                    .where(CommunityOutbox.server_id == server_id)
                    .order_by(CommunityOutbox.id)
                )
            ).all()
        return state

    return snapshot
