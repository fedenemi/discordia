"""Committed invitation fixtures for real transaction and HTTP boundary tests."""

from types import SimpleNamespace
from uuid import uuid4

import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from app.core.config import GatewayIngressSettings, InvitationSettings
from app.core.factory import create_app
from app.db.session import create_session_factory
from app.modules.community.models import Membership, MembershipRole, Role, RolePermission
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
