"""Committed community fixtures for real transaction and HTTP boundary tests."""

from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy import delete, select, text
from sqlalchemy.ext.asyncio import create_async_engine

from app.core.config import GatewayIngressSettings, InternalServiceSettings, InvitationSettings
from app.core.factory import create_app
from app.db.session import create_session_factory
from app.modules.community.community_events import LIVE_DISPATCH_EVENT
from app.modules.community.models import (
    Category,
    Channel,
    ChannelDeletion,
    CommunityOutbox,
    CustomEmoji,
    ForbiddenWord,
    Invitation,
    Membership,
    MembershipRole,
    ModerationAuditEntry,
    ModerationReport,
    OwnershipTransfer,
    Role,
    RolePermission,
    Server,
    ServerBan,
    ServerDeletion,
    ServerFirstJoin,
    ServerMembershipDay,
)
from app.modules.community.repository import create_server_atomically


@pytest_asyncio.fixture(autouse=True)
async def legacy_migration_snapshot_isolation(request, integration_database):
    """Keep older-schema fixtures from retaining guarded new history.

    These tests intentionally migrate legacy synthetic roots back and forth.
    Upgrade now seeds snapshots and moderation audit rows even for their raw-SQL
    roots. Clear only this disposable database's derived fixtures before/after
    older migration cases, so a later case can reach the older guard it actually
    tests. Feature-owned tests retain their rows while they assert each real
    downgrade refusal.
    """
    name = request.module.__name__.rsplit(".", 1)[-1]
    legacy = name.endswith("_migration") or name in {
        "test_community_schema",
        "test_member_mute_schema",
    }
    if not legacy:
        yield
        return
    engine = create_async_engine(integration_database.migration.url)

    async def clear_snapshots():
        async with engine.begin() as connection:
            if await connection.scalar(text("SELECT to_regclass('public.server_membership_days')")):
                await connection.execute(delete(ServerMembershipDay))
            if await connection.scalar(
                text("SELECT to_regclass('public.moderation_audit_entries')")
            ):
                await connection.execute(text("DELETE FROM moderation_audit_entries"))

    try:
        await clear_snapshots()
        yield
    finally:
        await clear_snapshots()
        await engine.dispose()


async def _remove_fixture_community(factory, server_id):
    """Remove one registered disposable community after requests and contenders finish.

    The server fence also covers suspended fixture rows. Child rows are removed
    explicitly before their restricted parents; the root's owner/default FKs are
    already deferred, so removing membership, role and root in one transaction
    preserves the real constraints. Only this exact fixture UUID is affected.
    """
    async with factory.begin() as session:
        await session.scalar(select(Server.id).where(Server.id == server_id).with_for_update())
        for model in (
            CustomEmoji,
            ForbiddenWord,
            CommunityOutbox,
            ModerationAuditEntry,
            ServerFirstJoin,
            ServerMembershipDay,
            ServerDeletion,
            ChannelDeletion,
            ModerationReport,
            OwnershipTransfer,
            ServerBan,
            Invitation,
            MembershipRole,
            Channel,
            Category,
        ):
            await session.execute(delete(model).where(model.server_id == server_id))
        role_ids = select(Role.id).where(Role.server_id == server_id)
        await session.execute(delete(RolePermission).where(RolePermission.role_id.in_(role_ids)))
        await session.execute(delete(Role).where(Role.server_id == server_id))
        await session.execute(delete(Membership).where(Membership.server_id == server_id))
        await session.execute(delete(Server).where(Server.id == server_id))


@pytest_asyncio.fixture
async def fixture_community_cleanup(runtime_engine):
    """Own exact community UUIDs until all test assertions and task draining finish.

    Register bootstrap UUIDs before seeding and candidates before their API calls,
    so subsequent setup failures also reach teardown. Deleting these communities
    removes suspension and moderation grants before later migration tests,
    without erasing other tests' committed state.
    """
    factory = create_session_factory(runtime_engine)
    server_ids = set()
    try:
        yield server_ids
    finally:
        for server_id in sorted(server_ids):
            await _remove_fixture_community(factory, server_id)


@pytest_asyncio.fixture
async def invitation_community(runtime_engine, fixture_community_cleanup):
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
        fixture_community_cleanup.add(server.id)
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
            "internal": InternalServiceSettings(
                service_auth_header="X-Test-Selection-Service",
                service_credential="selection-access-test-only",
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
async def role_community(runtime_engine, fixture_community_cleanup):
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
        fixture_community_cleanup.add(server.id)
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
async def live_events(runtime_engine):
    """Read a server's sequenced client-facing live events in sequence order.

    Events addressed to one user's own devices (``server.joined``, ``server.left``)
    carry no server sequence and are not returned here.

    The state snapshots below hold only business events (membership, permission
    and deletion intent), so their exact-content assertions keep describing those
    contracts. Live events repeat the same change for connected clients and are
    asserted through this reader instead.
    """
    factory = create_session_factory(runtime_engine)

    async def read(server_id):
        async with factory() as session:
            rows = (
                await session.execute(
                    select(
                        CommunityOutbox.payload,
                        CommunityOutbox.published_at,
                        CommunityOutbox.failed_at,
                    ).where(
                        CommunityOutbox.server_id == server_id,
                        CommunityOutbox.event_type == LIVE_DISPATCH_EVENT,
                    )
                )
            ).all()
        sequenced = [row for row in rows if "seq" in row.payload]
        return sorted(sequenced, key=lambda row: int(row.payload["seq"]))

    return read


@pytest_asyncio.fixture
async def role_state(runtime_engine):
    """Read persisted state from a separate transaction, including protected side effects.

    ``outbox`` holds business events only; see ``live_events`` for the others.
    """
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
                    select(
                        CommunityOutbox.id,
                        CommunityOutbox.event_type,
                        CommunityOutbox.payload,
                        CommunityOutbox.server_id,
                        CommunityOutbox.access_version,
                        CommunityOutbox.created_at,
                        CommunityOutbox.published_at,
                        CommunityOutbox.failed_at,
                    )
                    .where(
                        CommunityOutbox.server_id == server_id,
                        CommunityOutbox.event_type != LIVE_DISPATCH_EVENT,
                    )
                    .order_by(CommunityOutbox.id)
                )
            ).all()
            memberships = (
                await session.execute(
                    select(Membership.id, Membership.user_id, Membership.joined_at)
                    .where(Membership.server_id == server_id)
                    .order_by(Membership.id)
                )
            ).all()
            channels = (
                await session.execute(
                    select(
                        Channel.id, Channel.name, Channel.kind, Channel.version, Channel.category_id
                    )
                    .where(Channel.server_id == server_id)
                    .order_by(Channel.id)
                )
            ).all()
            invitations = (
                await session.execute(
                    select(Invitation.id, Invitation.use_count, Invitation.revoked_at)
                    .where(Invitation.server_id == server_id)
                    .order_by(Invitation.id)
                )
            ).all()
            return {
                "server_id": server.id,
                "owner_membership_id": server.owner_membership_id,
                "suspended_at": server.suspended_at,
                "default_role_id": server.default_role_id,
                "access_version": server.access_version,
                "roles": roles,
                "permissions": permissions,
                "assignments": assignments,
                "outbox": outbox,
                "memberships": memberships,
                "channels": channels,
                "invitations": invitations,
            }

    return snapshot


@pytest_asyncio.fixture
async def default_role_candidate(invitation_client, runtime_engine, fixture_community_cleanup):
    """Create through the catalog API, then seed distinguishable disposable grants.

    Fixture-only replacement gives selection tests an unassigned target whose
    grants differ from bootstrap; permission-edit behavior has focused tests.
    The shared community teardown owns candidates and any later join assignments,
    even if grant seeding or a test fails after the catalog API commits the role.
    """
    factory = create_session_factory(runtime_engine)

    async def candidate(community, permissions=("manage_messages", "view_channels")):
        fixture_community_cleanup.add(community.server_id)
        response = await invitation_client.post(
            f"/api/v1/servers/{community.server_id}/roles",
            headers={"X-Discordia-User-Id": str(community.owner)},
            json={"name": "Selected newcomer"},
        )
        assert response.status_code == 201
        role_id = UUID(response.json()["id"])
        async with factory.begin() as session:
            await session.execute(delete(RolePermission).where(RolePermission.role_id == role_id))
            session.add_all(
                RolePermission(role_id=role_id, permission=permission) for permission in permissions
            )
        return role_id

    return candidate


@pytest_asyncio.fixture
async def assignment_community(runtime_engine, role_community):
    """Own committed assignment data until assertions and contender draining finish.

    The child fixture owns this uniquely identified community, including test
    mutations and roles created through HTTP. Teardown runs on failures too,
    removing only recorded fixture servers and their children. Owner/default
    references are deferred, so child rows and their server can be deleted in
    the same transaction without changing constraints. This removes suspension
    and moderation residue before unrelated migration regressions run.
    """
    c = role_community
    factory = create_session_factory(runtime_engine)
    c.cleanup_server_ids = {c.server_id}
    try:
        async with factory.begin() as session:
            for name, position, grants in [
                ("Moderation", 19, ["manage_messages"]),
                ("Visible", 20, ["view_channels"]),
            ]:
                role = Role(server_id=c.server_id, name=name, hierarchy_position=position)
                session.add(role)
                await session.flush([role])
                c.roles[name] = role.id
                session.add_all(RolePermission(role_id=role.id, permission=p) for p in grants)
            c.channels = {}
            for position, kind in enumerate(("text", "voice"), start=2):
                channel = Channel(
                    server_id=c.server_id,
                    name=f"assignment {kind}",
                    kind=kind,
                    position=position,
                )
                session.add(channel)
                await session.flush([channel])
                c.channels[kind] = channel.id
        yield c
    finally:
        for server_id in sorted(c.cleanup_server_ids):
            await _remove_fixture_community(factory, server_id)


@pytest.fixture
def assignment_internal_settings():
    """Share disposable provider authentication between the fixture app and its caller."""
    return InternalServiceSettings(
        service_auth_header="X-Assignment-Service-Authorization",
        service_credential=str(uuid4()),
    )


@pytest_asyncio.fixture
async def assignment_client(runtime_engine, integration_database, assignment_internal_settings):
    """Serve committed HTTP operations and the authenticated internal decision boundary."""
    settings = integration_database.runtime.model_copy(
        update={
            "gateway": GatewayIngressSettings(service_credential="assignment-integration-only"),
            "internal": assignment_internal_settings,
        }
    )
    app = create_app(settings=settings)
    app.state.settings = settings
    app.state.session_factory = create_session_factory(runtime_engine)
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
        headers={"X-Discordia-Gateway-Authorization": "assignment-integration-only"},
    ) as client:
        yield client


@pytest_asyncio.fixture
async def assignment_state(runtime_engine, role_state):
    """Observe committed memberships and full intent metadata in independent sessions."""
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
            state["intents"] = (
                await session.execute(
                    select(
                        CommunityOutbox.id,
                        CommunityOutbox.server_id,
                        CommunityOutbox.access_version,
                        CommunityOutbox.payload,
                        CommunityOutbox.created_at,
                        CommunityOutbox.published_at,
                        CommunityOutbox.failed_at,
                        CommunityOutbox.attempt_count,
                    )
                    .where(
                        CommunityOutbox.server_id == server_id,
                        CommunityOutbox.event_type == "servers.permissions_changed.v1",
                    )
                    .order_by(CommunityOutbox.access_version, CommunityOutbox.id)
                )
            ).all()
        return state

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
                    .where(
                        CommunityOutbox.server_id == server_id,
                        CommunityOutbox.event_type != LIVE_DISPATCH_EVENT,
                    )
                    .order_by(CommunityOutbox.id)
                )
            ).all()
        return state

    return snapshot
