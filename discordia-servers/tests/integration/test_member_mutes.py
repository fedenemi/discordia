"""PostgreSQL-backed temporary mute lifecycle, isolation, and concurrency tests."""

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, patch
from uuid import UUID, uuid4

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.config import GatewayIngressSettings
from app.core.factory import create_app
from app.db.session import create_session_factory
from app.modules.community.models import (
    CommunityOutbox,
    MemberMute,
    Membership,
    MembershipRole,
    Role,
    RolePermission,
    Server,
)
from app.modules.community.repository import create_server_atomically

pytestmark = pytest.mark.integration


@dataclass(frozen=True)
class ModerationFixture:
    """Identify committed actors and memberships for hierarchy tests."""

    server_id: UUID
    owner_user_id: UUID
    owner_membership_id: UUID
    moderator_user_id: UUID
    moderator_membership_id: UUID
    administrator_user_id: UUID
    administrator_membership_id: UUID
    target_user_id: UUID
    target_membership_id: UUID
    equal_user_id: UUID
    equal_membership_id: UUID
    higher_user_id: UUID
    higher_membership_id: UUID
    base_user_id: UUID
    base_membership_id: UUID
    unprivileged_user_id: UUID
    unprivileged_membership_id: UUID


async def _seed_moderation_fixture(engine: AsyncEngine, cleanup) -> ModerationFixture:
    """Create one community whose role positions exercise the documented ordering."""
    identifiers = {
        name: uuid4()
        for name in (
            "owner",
            "moderator",
            "administrator",
            "target",
            "equal",
            "higher",
            "base",
            "unprivileged",
        )
    }
    factory = create_session_factory(engine)
    async with factory.begin() as session:
        created = await create_server_atomically(
            session,
            name=f"Moderation {uuid4()}",
            icon_url=None,
            user_id=identifiers["owner"],
            request_id=uuid4(),
        )
        cleanup.add(created.server.id)
        server = created.server
        roles = {
            "higher": Role(server_id=server.id, name="Higher", hierarchy_position=1),
            "moderator": Role(
                server_id=server.id,
                name="Moderator",
                hierarchy_position=2,
            ),
            "equal": Role(server_id=server.id, name="Equal", hierarchy_position=3),
            "administrator": Role(
                server_id=server.id,
                name="Administrator",
                hierarchy_position=4,
            ),
            "target": Role(server_id=server.id, name="Target", hierarchy_position=5),
        }
        session.add_all(roles.values())
        await session.flush()
        session.add_all(
            [
                RolePermission(role_id=roles["moderator"].id, permission="ban_members"),
                RolePermission(
                    role_id=roles["administrator"].id,
                    permission="administrator",
                ),
            ]
        )

        membership_ids = {"owner": server.owner_membership_id}
        for name in (
            "moderator",
            "administrator",
            "target",
            "equal",
            "higher",
            "base",
            "unprivileged",
        ):
            membership = Membership(server_id=server.id, user_id=identifiers[name])
            session.add(membership)
            await session.flush()
            membership_ids[name] = membership.id

        for member_name, role_name in (
            ("moderator", "moderator"),
            ("administrator", "administrator"),
            ("target", "target"),
            ("equal", "moderator"),
            ("higher", "higher"),
            ("base", "base"),
            ("unprivileged", "base"),
        ):
            role_id = server.default_role_id if role_name == "base" else roles[role_name].id
            session.add(
                MembershipRole(
                    server_id=server.id,
                    membership_id=membership_ids[member_name],
                    role_id=role_id,
                    assigned_by_user_id=identifiers["owner"],
                )
            )

    return ModerationFixture(
        server_id=server.id,
        owner_user_id=identifiers["owner"],
        owner_membership_id=membership_ids["owner"],
        moderator_user_id=identifiers["moderator"],
        moderator_membership_id=membership_ids["moderator"],
        administrator_user_id=identifiers["administrator"],
        administrator_membership_id=membership_ids["administrator"],
        target_user_id=identifiers["target"],
        target_membership_id=membership_ids["target"],
        equal_user_id=identifiers["equal"],
        equal_membership_id=membership_ids["equal"],
        higher_user_id=identifiers["higher"],
        higher_membership_id=membership_ids["higher"],
        base_user_id=identifiers["base"],
        base_membership_id=membership_ids["base"],
        unprivileged_user_id=identifiers["unprivileged"],
        unprivileged_membership_id=membership_ids["unprivileged"],
    )


@asynccontextmanager
async def _moderation_client(
    engine: AsyncEngine,
    integration_database,
) -> AsyncIterator[AsyncClient]:
    """Serve public routes with committed operation-scoped PostgreSQL sessions."""
    settings = integration_database.runtime.model_copy(
        update={"gateway": GatewayIngressSettings(service_credential="integration-only-gateway")}
    )
    application = create_app(settings=settings)
    application.state.settings = settings
    application.state.session_factory = create_session_factory(engine)
    async with AsyncClient(
        transport=ASGITransport(app=application),
        base_url="http://test",
        headers={"X-Discordia-Gateway-Authorization": "integration-only-gateway"},
    ) as client:
        yield client


def _path(fixture: ModerationFixture, membership_id: UUID) -> str:
    return f"/api/v1/servers/{fixture.server_id}/members/{membership_id}/mutes"


def _identity(user_id: UUID) -> dict[str, str]:
    return {"X-Discordia-User-Id": str(user_id)}


def _request(*, request_id: UUID | None = None, minutes: int = 30) -> dict[str, str]:
    return {
        "request_id": str(request_id or uuid4()),
        "expires_at": (datetime.now(UTC) + timedelta(minutes=minutes)).isoformat(),
        "reason": "Repeated disruption",
    }


async def test_apply_replay_revoke_are_atomic_versioned_and_idempotent(
    runtime_engine: AsyncEngine,
    integration_database,
    fixture_community_cleanup,
) -> None:
    fixture = await _seed_moderation_fixture(runtime_engine, fixture_community_cleanup)
    request_id = uuid4()
    request = _request(request_id=request_id)
    path = _path(fixture, fixture.target_membership_id)

    async with _moderation_client(runtime_engine, integration_database) as client:
        created = await client.post(
            path,
            headers=_identity(fixture.owner_user_id),
            json=request,
        )
        replayed = await client.post(
            path,
            headers=_identity(fixture.owner_user_id),
            json=request,
        )

    assert created.status_code == 201
    assert replayed.status_code == 200
    assert created.json()["id"] == replayed.json()["id"]
    assert created.json()["reason"] == "Repeated disruption"
    assert created.headers["Cache-Control"] == "no-store"

    factory = create_session_factory(runtime_engine)
    async with factory() as session:
        stored = (
            await session.execute(select(MemberMute).where(MemberMute.request_id == request_id))
        ).scalar_one()
        version = await session.scalar(
            select(Server.access_version).where(Server.id == fixture.server_id)
        )
        events = (
            (
                await session.execute(
                    select(CommunityOutbox)
                    .where(
                        CommunityOutbox.server_id == fixture.server_id,
                        CommunityOutbox.event_type == "servers.permissions_changed.v1",
                    )
                    .order_by(CommunityOutbox.created_at, CommunityOutbox.id)
                )
            )
            .scalars()
            .all()
        )

    assert stored.membership_id == fixture.target_membership_id
    assert stored.created_by_user_id == fixture.owner_user_id
    assert stored.reason == "Repeated disruption"
    assert stored.revoked_at is None
    assert version == 2
    assert len(events) == 1
    assert events[0].access_version == 2
    assert events[0].payload == {
        "server_id": str(fixture.server_id),
        "user_id": str(fixture.target_user_id),
        "membership_id": str(fixture.target_membership_id),
        "access_version": 2,
        "permissions": ["send_messages", "speak"],
        "restricted": True,
        "effective_until": stored.expires_at.isoformat(),
        "actor_id": str(fixture.owner_user_id),
        "changed_at": stored.created_at.isoformat(),
    }

    mute_id = UUID(created.json()["id"])
    async with _moderation_client(runtime_engine, integration_database) as client:
        first = await client.delete(f"{path}/{mute_id}", headers=_identity(fixture.owner_user_id))
        second = await client.delete(f"{path}/{mute_id}", headers=_identity(fixture.owner_user_id))

    assert first.status_code == 204
    assert second.status_code == 204
    async with factory() as session:
        stored = await session.get(MemberMute, mute_id)
        version = await session.scalar(
            select(Server.access_version).where(Server.id == fixture.server_id)
        )
        events = (
            (
                await session.execute(
                    select(CommunityOutbox)
                    .where(
                        CommunityOutbox.server_id == fixture.server_id,
                        CommunityOutbox.event_type == "servers.permissions_changed.v1",
                    )
                    .order_by(CommunityOutbox.access_version)
                )
            )
            .scalars()
            .all()
        )

    assert stored.revoked_at is not None
    assert stored.revoked_by_user_id == fixture.owner_user_id
    assert version == 3
    assert [event.access_version for event in events] == [2, 3]
    assert events[-1].payload["restricted"] is False
    assert events[-1].payload["effective_until"] is None


@pytest.mark.parametrize(
    ("actor_field", "target_field", "expected_status"),
    [
        ("owner_user_id", "target_membership_id", 201),
        ("administrator_user_id", "target_membership_id", 201),
        ("moderator_user_id", "target_membership_id", 201),
        ("moderator_user_id", "base_membership_id", 201),
        ("unprivileged_user_id", "target_membership_id", 403),
        ("moderator_user_id", "moderator_membership_id", 403),
        ("moderator_user_id", "owner_membership_id", 403),
        ("moderator_user_id", "equal_membership_id", 403),
        ("moderator_user_id", "higher_membership_id", 403),
    ],
)
async def test_current_authority_hierarchy_and_self_protection(
    runtime_engine: AsyncEngine,
    integration_database,
    actor_field: str,
    target_field: str,
    expected_status: int,
    fixture_community_cleanup,
) -> None:
    fixture = await _seed_moderation_fixture(runtime_engine, fixture_community_cleanup)
    async with _moderation_client(runtime_engine, integration_database) as client:
        response = await client.post(
            _path(fixture, getattr(fixture, target_field)),
            headers=_identity(getattr(fixture, actor_field)),
            json=_request(),
        )

    assert response.status_code == expected_status
    if expected_status == 403:
        assert response.json() == {"detail": "Missing required permission"}


async def test_member_projection_uses_current_hierarchy_and_hides_audit_fields(
    runtime_engine: AsyncEngine,
    integration_database,
    fixture_community_cleanup,
) -> None:
    fixture = await _seed_moderation_fixture(runtime_engine, fixture_community_cleanup)
    async with _moderation_client(runtime_engine, integration_database) as client:
        active = await client.post(
            _path(fixture, fixture.target_membership_id),
            headers=_identity(fixture.owner_user_id),
            json=_request(),
        )
        revoked = await client.post(
            _path(fixture, fixture.base_membership_id),
            headers=_identity(fixture.owner_user_id),
            json=_request(),
        )
        await client.delete(
            f"{_path(fixture, fixture.base_membership_id)}/{revoked.json()['id']}",
            headers=_identity(fixture.owner_user_id),
        )
        expired = await client.post(
            _path(fixture, fixture.unprivileged_membership_id),
            headers=_identity(fixture.owner_user_id),
            json=_request(),
        )

    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        expired_row = await session.get(MemberMute, UUID(expired.json()["id"]))
        expired_row.created_at = datetime.now(UTC) - timedelta(hours=2)
        expired_row.expires_at = datetime.now(UTC) - timedelta(hours=1)

    async with _moderation_client(runtime_engine, integration_database) as client:
        response = await client.get(
            f"/api/v1/servers/{fixture.server_id}/moderation/members?limit=100",
            headers=_identity(fixture.moderator_user_id),
        )
        denied = await client.get(
            f"/api/v1/servers/{fixture.server_id}/moderation/members?limit=100",
            headers=_identity(fixture.unprivileged_user_id),
        )
        hidden = await client.get(
            f"/api/v1/servers/{fixture.server_id}/moderation/members?limit=100",
            headers=_identity(uuid4()),
        )

    assert active.status_code == 201
    assert revoked.status_code == 201
    assert expired.status_code == 201
    assert response.status_code == 200
    assert denied.status_code == 403
    assert denied.json() == {"detail": "Missing required permission"}
    assert hidden.status_code == 404
    assert hidden.json() == {"detail": "Member mute unavailable"}
    payload = response.json()
    assert payload["server_id"] == str(fixture.server_id)
    assert int(payload["access_version"]) > 0
    by_membership = {member["membership_id"]: member for member in payload["members"]}
    assert str(fixture.owner_membership_id) not in by_membership
    assert str(fixture.moderator_membership_id) not in by_membership
    assert str(fixture.equal_membership_id) not in by_membership
    assert str(fixture.higher_membership_id) not in by_membership
    assert (
        by_membership[str(fixture.target_membership_id)]["current_mute"]["id"]
        == (active.json()["id"])
    )
    assert by_membership[str(fixture.base_membership_id)]["current_mute"] is None
    assert by_membership[str(fixture.unprivileged_membership_id)]["current_mute"] is None
    assert "reason" not in str(payload)
    assert "created_by_user_id" not in str(payload)


async def test_member_projection_pages_past_more_than_three_limits_of_ineligible_rows(
    runtime_engine: AsyncEngine,
    integration_database,
    fixture_community_cleanup,
) -> None:
    fixture = await _seed_moderation_fixture(runtime_engine, fixture_community_cleanup)
    cursor = UUID(int=(1 << 128) - 100)
    ineligible_ids = [UUID(int=cursor.int + offset) for offset in range(1, 6)]
    eligible_ids = [UUID(int=cursor.int + 90), UUID(int=cursor.int + 91)]
    eligible_users = [uuid4(), uuid4()]
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        higher_role_id = await session.scalar(
            select(Role.id).where(
                Role.server_id == fixture.server_id,
                Role.name == "Higher",
            )
        )
        default_role_id = await session.scalar(
            select(Server.default_role_id).where(Server.id == fixture.server_id)
        )
        for membership_id in ineligible_ids:
            member = Membership(
                id=membership_id,
                server_id=fixture.server_id,
                user_id=uuid4(),
            )
            session.add(member)
            session.add(
                MembershipRole(
                    server_id=fixture.server_id,
                    membership_id=membership_id,
                    role_id=higher_role_id,
                    assigned_by_user_id=fixture.owner_user_id,
                )
            )
        for membership_id, user_id in zip(eligible_ids, eligible_users, strict=True):
            member = Membership(
                id=membership_id,
                server_id=fixture.server_id,
                user_id=user_id,
            )
            session.add(member)
            session.add(
                MembershipRole(
                    server_id=fixture.server_id,
                    membership_id=membership_id,
                    role_id=default_role_id,
                    assigned_by_user_id=fixture.owner_user_id,
                )
            )

    path = f"/api/v1/servers/{fixture.server_id}/moderation/members?limit=1"
    async with _moderation_client(runtime_engine, integration_database) as client:
        first = await client.get(
            f"{path}&cursor={cursor}",
            headers=_identity(fixture.moderator_user_id),
        )
        second = await client.get(
            f"{path}&cursor={first.json()['next_cursor']}",
            headers=_identity(fixture.moderator_user_id),
        )

    assert first.status_code == 200
    assert first.json() == {
        "server_id": str(fixture.server_id),
        "access_version": "1",
        "members": [
            {
                "membership_id": str(eligible_ids[0]),
                "user_id": str(eligible_users[0]),
                "current_mute": None,
            }
        ],
        "next_cursor": str(eligible_ids[0]),
    }
    assert second.status_code == 200
    assert second.json() == {
        "server_id": str(fixture.server_id),
        "access_version": "1",
        "members": [
            {
                "membership_id": str(eligible_ids[1]),
                "user_id": str(eligible_users[1]),
                "current_mute": None,
            }
        ],
        "next_cursor": None,
    }


async def test_non_member_and_foreign_membership_remain_non_discoverable(
    runtime_engine: AsyncEngine,
    integration_database,
    fixture_community_cleanup,
) -> None:
    fixture = await _seed_moderation_fixture(runtime_engine, fixture_community_cleanup)
    outsider = uuid4()
    async with _moderation_client(runtime_engine, integration_database) as client:
        non_member = await client.post(
            _path(fixture, fixture.target_membership_id),
            headers=_identity(outsider),
            json=_request(),
        )
        missing_target = await client.post(
            _path(fixture, uuid4()),
            headers=_identity(fixture.owner_user_id),
            json=_request(),
        )

    assert non_member.status_code == 404
    assert missing_target.status_code == 404
    assert non_member.json() == missing_target.json() == {"detail": "Member mute unavailable"}


@pytest.mark.parametrize(
    "invalid_body",
    [
        {"request_id": str(uuid4()), "expires_at": "2026-10-04T12:00:00"},
        {
            "request_id": str(uuid4()),
            "expires_at": "2000-01-01T00:00:00Z",
        },
        {
            "request_id": str(uuid4()),
            "expires_at": "2099-01-01T00:00:00Z",
            "reason": "x" * 501,
        },
    ],
)
async def test_invalid_expiry_or_reason_never_changes_version_or_outbox(
    runtime_engine: AsyncEngine,
    integration_database,
    invalid_body: dict[str, str],
    fixture_community_cleanup,
) -> None:
    fixture = await _seed_moderation_fixture(runtime_engine, fixture_community_cleanup)
    async with _moderation_client(runtime_engine, integration_database) as client:
        response = await client.post(
            _path(fixture, fixture.target_membership_id),
            headers=_identity(fixture.owner_user_id),
            json=invalid_body,
        )

    assert response.status_code == 422
    factory = create_session_factory(runtime_engine)
    async with factory() as session:
        assert (
            await session.scalar(
                select(func.count())
                .select_from(MemberMute)
                .where(MemberMute.server_id == fixture.server_id)
            )
            == 0
        )
        assert (
            await session.scalar(
                select(func.count())
                .select_from(CommunityOutbox)
                .where(
                    CommunityOutbox.server_id == fixture.server_id,
                    CommunityOutbox.event_type == "servers.permissions_changed.v1",
                )
            )
            == 0
        )
        assert (
            await session.scalar(
                select(Server.access_version).where(Server.id == fixture.server_id)
            )
            == 1
        )


async def test_current_read_expires_without_cleanup_and_allows_a_new_mute(
    runtime_engine: AsyncEngine,
    integration_database,
    fixture_community_cleanup,
) -> None:
    fixture = await _seed_moderation_fixture(runtime_engine, fixture_community_cleanup)
    path = _path(fixture, fixture.target_membership_id)
    async with _moderation_client(runtime_engine, integration_database) as client:
        created = await client.post(
            path,
            headers=_identity(fixture.owner_user_id),
            json=_request(),
        )
        current = await client.get(
            f"{path}/current",
            headers=_identity(fixture.owner_user_id),
        )

    assert created.status_code == 201
    assert current.status_code == 200
    assert current.headers["Cache-Control"] == "no-store"

    mute_id = UUID(created.json()["id"])
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        stored = await session.get(MemberMute, mute_id)
        stored.created_at = datetime.now(UTC) - timedelta(hours=2)
        stored.expires_at = datetime.now(UTC) - timedelta(hours=1)

    async with _moderation_client(runtime_engine, integration_database) as client:
        expired = await client.get(
            f"{path}/current",
            headers=_identity(fixture.owner_user_id),
        )

    async with factory() as session:
        assert (
            await session.scalar(
                select(Server.access_version).where(Server.id == fixture.server_id)
            )
            == 2
        )
        assert (
            await session.scalar(
                select(func.count())
                .select_from(CommunityOutbox)
                .where(
                    CommunityOutbox.server_id == fixture.server_id,
                    CommunityOutbox.event_type == "servers.permissions_changed.v1",
                )
            )
            == 1
        )

    async with _moderation_client(runtime_engine, integration_database) as client:
        replacement = await client.post(
            path,
            headers=_identity(fixture.owner_user_id),
            json=_request(),
        )

    assert expired.status_code == 404
    assert replacement.status_code == 201
    assert replacement.json()["id"] != str(mute_id)


async def test_concurrent_different_requests_create_at_most_one_effective_mute(
    runtime_engine: AsyncEngine,
    integration_database,
    fixture_community_cleanup,
) -> None:
    fixture = await _seed_moderation_fixture(runtime_engine, fixture_community_cleanup)
    path = _path(fixture, fixture.target_membership_id)
    async with _moderation_client(runtime_engine, integration_database) as client:
        responses = await asyncio.gather(
            client.post(
                path,
                headers=_identity(fixture.owner_user_id),
                json=_request(),
            ),
            client.post(
                path,
                headers=_identity(fixture.owner_user_id),
                json=_request(),
            ),
        )

    assert sorted(response.status_code for response in responses) == [201, 409]
    factory = create_session_factory(runtime_engine)
    async with factory() as session:
        effective_count = await session.scalar(
            select(func.count())
            .select_from(MemberMute)
            .where(
                MemberMute.server_id == fixture.server_id,
                MemberMute.membership_id == fixture.target_membership_id,
                MemberMute.revoked_at.is_(None),
                MemberMute.expires_at > func.now(),
            )
        )
        event_count = await session.scalar(
            select(func.count())
            .select_from(CommunityOutbox)
            .where(
                CommunityOutbox.server_id == fixture.server_id,
                CommunityOutbox.event_type == "servers.permissions_changed.v1",
            )
        )
    assert effective_count == 1
    assert event_count == 1


async def test_commit_failure_rolls_back_mute_version_and_event(
    runtime_engine: AsyncEngine,
    integration_database,
    fixture_community_cleanup,
) -> None:
    fixture = await _seed_moderation_fixture(runtime_engine, fixture_community_cleanup)
    with patch(
        "app.modules.community.moderation_repository.SqlAlchemyModerationRepository.commit",
        new_callable=AsyncMock,
        side_effect=RuntimeError("commit failed"),
    ):
        async with _moderation_client(runtime_engine, integration_database) as client:
            with pytest.raises(RuntimeError, match="commit failed"):
                await client.post(
                    _path(fixture, fixture.target_membership_id),
                    headers=_identity(fixture.owner_user_id),
                    json=_request(),
                )

    factory = create_session_factory(runtime_engine)
    async with factory() as session:
        assert (
            await session.scalar(
                select(func.count())
                .select_from(MemberMute)
                .where(MemberMute.server_id == fixture.server_id)
            )
            == 0
        )
        assert (
            await session.scalar(
                select(func.count())
                .select_from(CommunityOutbox)
                .where(
                    CommunityOutbox.server_id == fixture.server_id,
                    CommunityOutbox.event_type == "servers.permissions_changed.v1",
                )
            )
            == 0
        )
        assert (
            await session.scalar(
                select(Server.access_version).where(Server.id == fixture.server_id)
            )
            == 1
        )


async def test_cross_server_membership_is_rejected_and_membership_deletion_cascades(
    runtime_engine: AsyncEngine,
    integration_database,
    fixture_community_cleanup,
) -> None:
    first = await _seed_moderation_fixture(runtime_engine, fixture_community_cleanup)
    second = await _seed_moderation_fixture(runtime_engine, fixture_community_cleanup)
    factory = create_session_factory(runtime_engine)
    with pytest.raises(IntegrityError) as caught:
        async with factory.begin() as session:
            session.add(
                MemberMute(
                    server_id=first.server_id,
                    membership_id=second.target_membership_id,
                    created_by_user_id=first.owner_user_id,
                    request_id=uuid4(),
                    reason=None,
                    created_at=datetime.now(UTC),
                    expires_at=datetime.now(UTC) + timedelta(hours=1),
                )
            )
    assert caught.value.orig.sqlstate == "23503"

    async with _moderation_client(runtime_engine, integration_database) as client:
        created = await client.post(
            _path(first, first.target_membership_id),
            headers=_identity(first.owner_user_id),
            json=_request(),
        )
    assert created.status_code == 201
    mute_id = UUID(created.json()["id"])

    async with factory.begin() as session:
        await session.execute(delete(Membership).where(Membership.id == first.target_membership_id))
    async with factory() as session:
        assert await session.get(MemberMute, mute_id) is None
