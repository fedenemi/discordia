"""Integration tests for channel mention decisions against real PostgreSQL."""

import asyncio
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy import delete, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import InternalServiceSettings
from app.core.factory import create_app
from app.db.session import create_session_factory
from app.modules.community.models import (
    Channel,
    ChannelRoleOverride,
    MemberMute,
    Membership,
    MembershipRole,
    Role,
    RolePermission,
    ServerFirstJoin,
    ServerMembershipDay,
)
from app.modules.community.repository import create_server_atomically

pytestmark = pytest.mark.integration
AUTH = {"X-Service-Authorization": "mention-decisions-test-only"}
ENDPOINT = "/internal/v1/channel-mention-decisions"


@pytest_asyncio.fixture
async def client(runtime_engine, integration_database):
    settings = integration_database.runtime.model_copy(
        update={
            "internal": InternalServiceSettings(service_credential=AUTH["X-Service-Authorization"]),
        }
    )
    app = create_app(settings)
    app.state.settings = settings
    app.state.session_factory = create_session_factory(runtime_engine)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        yield client


@pytest_asyncio.fixture
async def community_setup(runtime_engine, fixture_community_cleanup):
    """Create a test server with owner, roles, and members."""
    factory = create_session_factory(runtime_engine)
    owner = uuid4()
    author_regular = uuid4()
    author_admin = uuid4()
    author_mentioner = uuid4()
    recipient_user = uuid4()
    role_member = uuid4()

    async with factory.begin() as session:
        created = await create_server_atomically(
            session,
            name="Mention integration community",
            icon_url=None,
            user_id=owner,
            request_id=uuid4(),
        )
        server = created.server
        fixture_community_cleanup.add(server.id)

        # Remove metric rows to keep fixture clean
        await session.execute(delete(ServerFirstJoin).where(ServerFirstJoin.server_id == server.id))
        await session.execute(
            delete(ServerMembershipDay).where(ServerMembershipDay.server_id == server.id)
        )

        # Admin role
        admin_role = Role(server_id=server.id, name="Admin", hierarchy_position=1)
        session.add(admin_role)
        await session.flush()
        session.add(RolePermission(role_id=admin_role.id, permission="administrator"))

        # Mentioner role (explicit mention_everyone grant)
        mention_role = Role(server_id=server.id, name="Mentioner", hierarchy_position=2)
        session.add(mention_role)
        await session.flush()
        session.add(RolePermission(role_id=mention_role.id, permission="mention_everyone"))

        # Target role (Engineers)
        engineer_role = Role(server_id=server.id, name="Engineers", hierarchy_position=3)
        session.add(engineer_role)
        await session.flush()
        session.add(RolePermission(role_id=engineer_role.id, permission="view_channels"))

        memberships: dict[UUID, UUID] = {owner: server.owner_membership_id}
        for u, extra_role in [
            (author_regular, None),
            (author_admin, admin_role.id),
            (author_mentioner, mention_role.id),
            (recipient_user, None),
            (role_member, engineer_role.id),
        ]:
            m = Membership(server_id=server.id, user_id=u)
            session.add(m)
            await session.flush()
            memberships[u] = m.id
            session.add(
                MembershipRole(
                    membership_id=m.id,
                    server_id=server.id,
                    role_id=server.default_role_id,
                )
            )
            if extra_role is not None:
                session.add(
                    MembershipRole(
                        membership_id=m.id,
                        server_id=server.id,
                        role_id=extra_role,
                    )
                )

        channel = (
            await session.scalars(
                select(Channel).where(Channel.server_id == server.id, Channel.kind == "text")
            )
        ).first()

    return {
        "server_id": server.id,
        "channel_id": channel.id,
        "default_role_id": server.default_role_id,
        "admin_role_id": admin_role.id,
        "mention_role_id": mention_role.id,
        "engineer_role_id": engineer_role.id,
        "owner": owner,
        "author_regular": author_regular,
        "author_admin": author_admin,
        "author_mentioner": author_mentioner,
        "recipient_user": recipient_user,
        "role_member": role_member,
        "memberships": memberships,
    }


async def test_three_mention_types_with_authorized_author(client, community_setup):
    """An author with mention_everyone can use @user, @role, and @everyone."""
    c = community_setup
    payload = {
        "user_id": str(c["author_mentioner"]),
        "server_id": str(c["server_id"]),
        "channel_id": str(c["channel_id"]),
        "targets": [
            {"kind": "user", "target_id": str(c["recipient_user"])},
            {"kind": "role", "target_id": str(c["engineer_role_id"])},
            {"kind": "everyone"},
        ],
    }
    response = await client.post(ENDPOINT, headers=AUTH, json=payload)
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "no-store"
    data = response.json()
    assert len(data["targets"]) == 3
    assert data["targets"][0] == {
        "kind": "user",
        "target_id": str(c["recipient_user"]),
        "decision": "allowed",
    }
    assert data["targets"][1] == {
        "kind": "role",
        "target_id": str(c["engineer_role_id"]),
        "decision": "allowed",
    }
    assert data["targets"][2] == {
        "kind": "everyone",
        "target_id": None,
        "decision": "allowed",
    }
    recipients = {r["user_id"] for r in data["recipients"]}
    assert all(
        r["membership_id"] == str(c["memberships"][UUID(r["user_id"])]) for r in data["recipients"]
    )
    assert str(c["recipient_user"]) in recipients
    assert str(c["role_member"]) in recipients
    assert str(c["owner"]) in recipients


async def test_author_without_mention_everyone_cannot_mass_mention(client, community_setup):
    """An ordinary member without mention_everyone gets plain_text for @role and @everyone."""
    c = community_setup
    payload = {
        "user_id": str(c["author_regular"]),
        "server_id": str(c["server_id"]),
        "channel_id": str(c["channel_id"]),
        "targets": [
            {"kind": "user", "target_id": str(c["recipient_user"])},
            {"kind": "role", "target_id": str(c["engineer_role_id"])},
            {"kind": "everyone"},
        ],
    }
    response = await client.post(ENDPOINT, headers=AUTH, json=payload)
    assert response.status_code == 200
    data = response.json()
    assert data["targets"][0]["decision"] == "allowed"
    assert data["targets"][1]["decision"] == "plain_text"
    assert data["targets"][2]["decision"] == "plain_text"
    assert [r["user_id"] for r in data["recipients"]] == [str(c["recipient_user"])]


async def test_owner_and_administrator_bypass_explicit_grant(client, community_setup):
    """Owner and administrator can mass-mention without the explicit mention_everyone role."""
    c = community_setup
    for author_id in (c["owner"], c["author_admin"]):
        payload = {
            "user_id": str(author_id),
            "server_id": str(c["server_id"]),
            "channel_id": str(c["channel_id"]),
            "targets": [
                {"kind": "role", "target_id": str(c["engineer_role_id"])},
                {"kind": "everyone"},
            ],
        }
        response = await client.post(ENDPOINT, headers=AUTH, json=payload)
        assert response.status_code == 200
        data = response.json()
        assert data["targets"][0]["decision"] == "allowed"
        assert data["targets"][1]["decision"] == "allowed"


async def test_silenced_author_returns_404(client, community_setup, runtime_engine):
    """An author with an active mute cannot send messages and receives 404 {"allowed": false}."""
    c = community_setup
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        session.add(
            MemberMute(
                server_id=c["server_id"],
                membership_id=c["memberships"][c["author_mentioner"]],
                created_by_user_id=c["owner"],
                request_id=uuid4(),
                reason="Temporary test mute",
                expires_at=datetime.now(UTC) + timedelta(minutes=15),
            )
        )

    payload = {
        "user_id": str(c["author_mentioner"]),
        "server_id": str(c["server_id"]),
        "channel_id": str(c["channel_id"]),
        "targets": [{"kind": "everyone"}],
    }
    response = await client.post(ENDPOINT, headers=AUTH, json=payload)
    assert response.status_code == 404
    assert response.json() == {"allowed": False}


async def test_silenced_recipient_retains_visibility_and_receives_mention(
    client, community_setup, runtime_engine
):
    """A recipient with an active mute is still visible and receives mentions."""
    c = community_setup
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        session.add(
            MemberMute(
                server_id=c["server_id"],
                membership_id=c["memberships"][c["recipient_user"]],
                created_by_user_id=c["owner"],
                request_id=uuid4(),
                reason="Recipient test mute",
                expires_at=datetime.now(UTC) + timedelta(minutes=15),
            )
        )

    payload = {
        "user_id": str(c["owner"]),
        "server_id": str(c["server_id"]),
        "channel_id": str(c["channel_id"]),
        "targets": [{"kind": "user", "target_id": str(c["recipient_user"])}],
    }
    response = await client.post(ENDPOINT, headers=AUTH, json=payload)
    assert response.status_code == 200
    data = response.json()
    assert data["targets"][0]["decision"] == "allowed"
    assert [r["user_id"] for r in data["recipients"]] == [str(c["recipient_user"])]


async def test_channel_role_overrides_filter_recipients(client, community_setup, runtime_engine):
    """Overrides denying view_channels prevent members from receiving mentions."""
    c = community_setup
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        # Deny view_channels to the default role on this channel
        session.add(
            ChannelRoleOverride(
                server_id=c["server_id"],
                channel_id=c["channel_id"],
                role_id=c["default_role_id"],
                permission="view_channels",
                effect="deny",
            )
        )
        # Allow view_channels specifically to engineer_role
        session.add(
            ChannelRoleOverride(
                server_id=c["server_id"],
                channel_id=c["channel_id"],
                role_id=c["engineer_role_id"],
                permission="view_channels",
                effect="allow",
            )
        )

    # Owner mentions recipient_user (who only has default_role)
    payload = {
        "user_id": str(c["owner"]),
        "server_id": str(c["server_id"]),
        "channel_id": str(c["channel_id"]),
        "targets": [
            {"kind": "user", "target_id": str(c["recipient_user"])},
            {"kind": "user", "target_id": str(c["role_member"])},
        ],
    }
    response = await client.post(ENDPOINT, headers=AUTH, json=payload)
    assert response.status_code == 200
    data = response.json()
    # recipient_user cannot view channel -> plain_text
    assert data["targets"][0]["decision"] == "plain_text"
    # role_member has engineer_role override allow -> allowed
    assert data["targets"][1]["decision"] == "allowed"
    assert [r["user_id"] for r in data["recipients"]] == [str(c["role_member"])]


async def test_removed_membership_returns_plain_text(client, community_setup, runtime_engine):
    """A user whose membership was deleted returns plain_text."""
    c = community_setup
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        # Delete recipient membership
        await session.execute(
            delete(Membership).where(
                Membership.server_id == c["server_id"],
                Membership.user_id == c["recipient_user"],
            )
        )

    payload = {
        "user_id": str(c["owner"]),
        "server_id": str(c["server_id"]),
        "channel_id": str(c["channel_id"]),
        "targets": [{"kind": "user", "target_id": str(c["recipient_user"])}],
    }
    response = await client.post(ENDPOINT, headers=AUTH, json=payload)
    assert response.status_code == 200
    data = response.json()
    assert data["targets"][0]["decision"] == "plain_text"
    assert [r["user_id"] for r in data["recipients"]] == []


async def test_foreign_role_and_user_return_plain_text(
    client, community_setup, runtime_engine, fixture_community_cleanup
):
    """Targets from another server are rejected as plain_text."""
    c = community_setup
    foreign_user = uuid4()
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        other_created = await create_server_atomically(
            session,
            name="Other community",
            icon_url=None,
            user_id=foreign_user,
            request_id=uuid4(),
        )
        fixture_community_cleanup.add(other_created.server.id)
        other_role_id = other_created.server.default_role_id

    payload = {
        "user_id": str(c["owner"]),
        "server_id": str(c["server_id"]),
        "channel_id": str(c["channel_id"]),
        "targets": [
            {"kind": "user", "target_id": str(foreign_user)},
            {"kind": "role", "target_id": str(other_role_id)},
        ],
    }
    response = await client.post(ENDPOINT, headers=AUTH, json=payload)
    assert response.status_code == 200
    data = response.json()
    assert data["targets"][0]["decision"] == "plain_text"
    assert data["targets"][1]["decision"] == "plain_text"
    assert [r["user_id"] for r in data["recipients"]] == []


async def test_request_deduplication(client, community_setup):
    """Deduplicated targets preserve their first appearance."""
    c = community_setup
    payload = {
        "user_id": str(c["owner"]),
        "server_id": str(c["server_id"]),
        "channel_id": str(c["channel_id"]),
        "targets": [
            {"kind": "user", "target_id": str(c["recipient_user"])},
            {"kind": "everyone"},
            {"kind": "user", "target_id": str(c["recipient_user"])},
            {"kind": "everyone"},
        ],
    }
    response = await client.post(ENDPOINT, headers=AUTH, json=payload)
    assert response.status_code == 200
    data = response.json()
    assert len(data["targets"]) == 2
    assert data["targets"][0]["kind"] == "user"
    assert data["targets"][1]["kind"] == "everyone"


async def test_1001_candidate_detection_marks_mass_mention_as_plain_text(
    client, community_setup, runtime_engine
):
    """When a mass mention audience reaches 1,001 candidates, it degrades to plain_text."""
    c = community_setup
    factory = create_session_factory(runtime_engine)
    # Insert 1001 members into community
    new_users = [uuid4() for _ in range(1001)]
    async with factory.begin() as session:
        memberships_to_add = [
            Membership(server_id=c["server_id"], user_id=uid) for uid in new_users
        ]
        session.add_all(memberships_to_add)
        await session.flush()
        # Assign them all to engineer_role
        session.add_all(
            [
                MembershipRole(
                    membership_id=m.id,
                    server_id=c["server_id"],
                    role_id=c["engineer_role_id"],
                )
                for m in memberships_to_add
            ]
        )

    payload = {
        "user_id": str(c["owner"]),
        "server_id": str(c["server_id"]),
        "channel_id": str(c["channel_id"]),
        "targets": [
            {"kind": "user", "target_id": str(c["recipient_user"])},
            {"kind": "role", "target_id": str(c["engineer_role_id"])},
        ],
    }
    response = await client.post(ENDPOINT, headers=AUTH, json=payload)
    assert response.status_code == 200
    data = response.json()
    # Individual mention takes priority and succeeds
    assert data["targets"][0]["decision"] == "allowed"
    # Mass mention hit >= 1001 candidates and degraded to plain_text
    assert data["targets"][1]["decision"] == "plain_text"
    assert [r["user_id"] for r in data["recipients"]] == [str(c["recipient_user"])]


async def test_channel_mention_decisions_executes_in_repeatable_read_snapshot(
    runtime_engine,
    community_setup,
):
    """Channel mention decisions run in a repeatable-read read-only snapshot.

    Mutations committed concurrently after the first query do not leak into
    subsequent queries within the same decision.
    """
    c = community_setup
    reached = asyncio.Event()
    resume = asyncio.Event()
    observed = {}

    class SnapshotPausedSession(AsyncSession):
        async def execute(self, statement, *args, **kwargs):
            result = await super().execute(statement, *args, **kwargs)
            sql = str(statement).lower()
            if not reached.is_set() and ("memberships" in sql or "server_id" in sql):
                observed["isolation"] = await super().scalar(text("SHOW transaction_isolation"))
                observed["read_only"] = await super().scalar(text("SHOW transaction_read_only"))
                reached.set()
                await resume.wait()
            return result

    from app.modules.community.channel_mention_schemas import (
        ChannelMentionDecisionRequest,
        ChannelMentionTarget,
    )
    from app.modules.community.service import get_channel_mention_decisions

    req = ChannelMentionDecisionRequest(
        user_id=c["author_mentioner"],
        server_id=c["server_id"],
        channel_id=c["channel_id"],
        targets=[
            ChannelMentionTarget(kind="role", target_id=c["engineer_role_id"]),
            ChannelMentionTarget(kind="user", target_id=c["recipient_user"]),
        ],
    )

    async def run_decision():
        async with SnapshotPausedSession(runtime_engine, expire_on_commit=False) as session:
            res = await get_channel_mention_decisions(session, req)
            assert not session.in_transaction()
            return res

    decision_task = asyncio.create_task(run_decision())
    await reached.wait()

    assert observed.get("isolation") == "repeatable read"
    assert observed.get("read_only") == "on"

    # Concurrently revoke mention_everyone from mention_role in an independent committed transaction
    factory = create_session_factory(runtime_engine)
    async with factory() as session, session.begin():
        await session.execute(
            delete(RolePermission).where(
                RolePermission.role_id == c["mention_role_id"],
                RolePermission.permission == "mention_everyone",
            )
        )

    # Let the mention evaluation continue
    resume.set()
    decision = await decision_task

    # In repeatable read, author authority and role candidates are evaluated against
    # the single transaction snapshot, so the concurrent revocation does not alter
    # the in-flight decision.
    assert decision is not None
    assert decision.targets[0].decision == "allowed"


async def test_recipient_identity_changes_after_departure_and_rejoin(
    client, community_setup, runtime_engine
):
    """An event audience remains bound to the membership that authorized that particular send."""
    c = community_setup
    payload = {
        "user_id": str(c["owner"]),
        "server_id": str(c["server_id"]),
        "channel_id": str(c["channel_id"]),
        "targets": [{"kind": "user", "target_id": str(c["recipient_user"])}],
    }
    before = await client.post(ENDPOINT, headers=AUTH, json=payload)
    assert before.status_code == 200
    original = before.json()["recipients"]
    assert original == [
        {
            "user_id": str(c["recipient_user"]),
            "membership_id": str(c["memberships"][c["recipient_user"]]),
        }
    ]
    rejoined = uuid4()
    async with create_session_factory(runtime_engine).begin() as session:
        await session.execute(
            delete(Membership).where(Membership.id == c["memberships"][c["recipient_user"]])
        )
        session.add(Membership(id=rejoined, server_id=c["server_id"], user_id=c["recipient_user"]))
        await session.flush()
        session.add(
            MembershipRole(
                membership_id=rejoined, server_id=c["server_id"], role_id=c["default_role_id"]
            )
        )
    after = await client.post(ENDPOINT, headers=AUTH, json=payload)
    assert after.status_code == 200
    assert after.json()["recipients"] == [
        {"user_id": str(c["recipient_user"]), "membership_id": str(rejoined)}
    ]
    assert original[0]["membership_id"] != str(rejoined)
