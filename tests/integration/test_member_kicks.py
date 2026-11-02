"""Exercise expulsion, reentry and the shared server fence against real PostgreSQL."""

import asyncio
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, patch
from urllib.parse import parse_qs, urlsplit
from uuid import UUID, uuid4

import pytest
from sqlalchemy import delete, select, update

from app.db.session import create_session_factory
from app.modules.community.models import (
    Channel,
    CommunityOutbox,
    MemberMute,
    Membership,
    MembershipRole,
    OwnershipTransfer,
    Role,
    RolePermission,
    Server,
    ServerBan,
    ServerMembershipDay,
)
from app.modules.community.moderation_repository import SqlAlchemyModerationRepository
from app.modules.community.repository import create_server_atomically

pytestmark = pytest.mark.integration


def identity(user):
    return {"X-Discordia-User-Id": str(user)}


async def kick(client, c, *, actor=None, membership=None):
    return await client.delete(
        f"/api/v1/servers/{c.server_id}/members/{membership or c.memberships[c.peer]}",
        headers=identity(actor or c.owner),
    )


async def state(engine, c):
    async with create_session_factory(engine)() as session:
        members = (
            await session.scalars(
                select(Membership.id)
                .where(Membership.server_id == c.server_id)
                .order_by(Membership.id)
            )
        ).all()
        bans = (
            await session.scalars(select(ServerBan.id).where(ServerBan.server_id == c.server_id))
        ).all()
        removals = (
            await session.scalars(
                select(CommunityOutbox).where(
                    CommunityOutbox.server_id == c.server_id,
                    CommunityOutbox.payload["present"].as_boolean().is_(False),
                )
            )
        ).all()
        version = await session.scalar(
            select(Server.access_version).where(Server.id == c.server_id)
        )
        count = await session.scalar(
            select(ServerMembershipDay.member_count).where(
                ServerMembershipDay.server_id == c.server_id
            )
        )
        return members, bans, [(e.id, e.payload) for e in removals], version, count


@pytest.mark.parametrize("authority", ["owner", "administrator", "ban_members"])
async def test_kick_commits_cascades_event_metric_and_access_denial(
    invitation_client, invitation_community, runtime_engine, authority
):
    c = invitation_community
    factory = create_session_factory(runtime_engine)
    actor = c.owner if authority == "owner" else c.administrator
    transfer_id = uuid4()
    async with factory.begin() as session:
        if authority == "ban_members":
            actor = c.inviter
            role = Role(server_id=c.server_id, name="Kick moderator", hierarchy_position=2)
            session.add(role)
            await session.flush()
            session.add(RolePermission(role_id=role.id, permission="ban_members"))
            session.add(
                MembershipRole(
                    server_id=c.server_id, membership_id=c.memberships[actor], role_id=role.id
                )
            )
        session.add(
            MemberMute(
                server_id=c.server_id,
                membership_id=c.memberships[c.peer],
                created_by_user_id=c.owner,
                request_id=uuid4(),
                created_at=datetime.now(UTC),
                expires_at=datetime.now(UTC) + timedelta(hours=1),
            )
        )
        session.add(
            OwnershipTransfer(
                id=transfer_id,
                server_id=c.server_id,
                from_user_id=c.owner,
                to_user_id=c.peer,
                target_membership_id=c.memberships[c.peer],
            )
        )
        channel_id = await session.scalar(
            select(Channel.id)
            .where(Channel.server_id == c.server_id, Channel.kind == "text")
            .limit(1)
        )
    response = await kick(invitation_client, c, actor=actor)
    assert response.status_code == 204 and response.content == b""
    assert response.headers["Cache-Control"] == "no-store"
    members, bans, events, version, count = await state(runtime_engine, c)
    assert c.memberships[c.peer] not in members and not bans
    assert len(members) == count == 4 and len(events) == 1 and version == 2
    payload = events[0][1]
    assert {key: value for key, value in payload.items() if key != "changed_at"} == {
        "server_id": str(c.server_id),
        "user_id": str(c.peer),
        "membership_id": str(c.memberships[c.peer]),
        "present": False,
        "access_version": 2,
        "actor_id": str(actor),
    }
    assert datetime.fromisoformat(payload["changed_at"]).tzinfo is not None
    async with factory() as session:
        proposal = await session.get(OwnershipTransfer, transfer_id)
        assert proposal.status == "cancelled" and proposal.resolved_at is not None
        assert (
            await session.scalar(
                select(MemberMute.id).where(MemberMute.membership_id == c.memberships[c.peer])
            )
            is None
        )
        assert (
            await session.scalar(
                select(MembershipRole.membership_id).where(
                    MembershipRole.membership_id == c.memberships[c.peer]
                )
            )
            is None
        )
    access = await invitation_client.post(
        "/internal/v1/channel-access-decisions",
        headers={"X-Test-Selection-Service": "selection-access-test-only"},
        json={"user_id": str(c.peer), "channel_id": str(channel_id)},
    )
    navigation = await invitation_client.get(
        f"/api/v1/servers/{c.server_id}", headers=identity(c.peer)
    )
    assert navigation.status_code == access.status_code == 404
    assert access.json() == {"allowed": False}


async def test_new_invitation_rejoins_and_old_or_foreign_id_retry_preserves_new_membership(
    invitation_client, invitation_community, runtime_engine, fixture_community_cleanup
):
    c = invitation_community
    assert (await kick(invitation_client, c)).status_code == 204
    invite = await invitation_client.post(
        f"/api/v1/servers/{c.server_id}/invitations",
        headers=identity(c.owner),
        json={"max_uses": 1},
    )
    assert invite.status_code == 201
    token = parse_qs(urlsplit(invite.json()["invite_url"]).fragment)["token"][0]
    joined = await invitation_client.post(
        "/api/v1/servers/invitations/redeem", headers=identity(c.peer), json={"token": token}
    )
    assert joined.status_code == 201
    new_membership = UUID(joined.json()["membership_id"])
    assert new_membership != c.memberships[c.peer]
    before = await state(runtime_engine, c)
    async with create_session_factory(runtime_engine).begin() as session:
        other = await create_server_atomically(
            session, name="Other kick fixture", icon_url=None, user_id=uuid4(), request_id=uuid4()
        )
        fixture_community_cleanup.add(other.server.id)
        foreign_id = await session.scalar(
            select(Membership.id).where(Membership.server_id == other.server.id)
        )
    for old_id in [c.memberships[c.peer], foreign_id, uuid4()]:
        assert (await kick(invitation_client, c, membership=old_id)).status_code == 204
        assert await state(runtime_engine, c) == before
    assert new_membership in before[0] and not before[1]
    assert (
        await invitation_client.get(f"/api/v1/servers/{c.server_id}", headers=identity(c.peer))
    ).status_code == 200


@pytest.mark.parametrize(
    "case,status",
    [
        ("permission", 403),
        ("nonmember", 404),
        ("suspended", 404),
        ("self", 403),
        ("owner", 403),
        ("equal", 403),
        ("higher", 403),
    ],
)
async def test_policy_denials_leave_membership_event_version_and_metric_unchanged(
    invitation_client, invitation_community, runtime_engine, case, status
):
    c = invitation_community
    actor = c.administrator
    membership = c.memberships[c.peer]
    async with create_session_factory(runtime_engine).begin() as session:
        if case == "permission":
            actor = c.unprivileged
        elif case == "nonmember":
            actor = uuid4()
        elif case == "self":
            membership = c.memberships[actor]
        elif case == "owner":
            membership = await session.scalar(
                select(Membership.id).where(
                    Membership.server_id == c.server_id, Membership.user_id == c.owner
                )
            )
        elif case == "suspended":
            await session.execute(
                update(Server)
                .where(Server.id == c.server_id)
                .values(
                    suspended_at=datetime.now(UTC),
                    suspended_by_user_id=c.owner,
                    suspension_reason="test",
                )
            )
        else:
            await session.execute(
                update(Role)
                .where(Role.server_id == c.server_id, Role.hierarchy_position == 1)
                .values(hierarchy_position=3)
            )
            role = Role(
                server_id=c.server_id,
                name="Protected kick target",
                hierarchy_position=1 if case == "higher" else 2,
            )
            session.add(role)
            await session.flush()
            if case == "equal":
                session.add(
                    MembershipRole(
                        server_id=c.server_id, membership_id=c.memberships[actor], role_id=role.id
                    )
                )
                # Give actor and target the same strongest position
                # without duplicate role positions.
                await session.execute(
                    delete(RolePermission).where(
                        RolePermission.permission == "administrator",
                        RolePermission.role_id.in_(
                            select(Role.id).where(Role.server_id == c.server_id)
                        ),
                    )
                )
                session.add(RolePermission(role_id=role.id, permission="ban_members"))
            session.add(
                MembershipRole(server_id=c.server_id, membership_id=membership, role_id=role.id)
            )
    before = await state(runtime_engine, c)
    response = await kick(invitation_client, c, actor=actor, membership=membership)
    assert response.status_code == status
    assert await state(runtime_engine, c) == before


async def test_concurrent_duplicates_remove_once(
    invitation_client, invitation_community, runtime_engine
):
    c = invitation_community
    responses = await asyncio.wait_for(
        asyncio.gather(kick(invitation_client, c), kick(invitation_client, c)), timeout=10
    )
    assert [r.status_code for r in responses] == [204, 204]
    members, bans, events, version, count = await state(runtime_engine, c)
    assert len(events) == 1 and version == 2 and len(members) == count == 4 and not bans


@pytest.mark.parametrize("failure", ["event", "commit"])
async def test_failure_rolls_back_membership_version_event_and_metric(
    invitation_client, invitation_community, runtime_engine, failure
):
    c = invitation_community
    before = await state(runtime_engine, c)
    method = "_add_membership_removed_event" if failure == "event" else "commit"
    replacement = {"side_effect": RuntimeError("kick rollback")}
    if failure == "commit":
        replacement = {"new": AsyncMock(side_effect=RuntimeError("kick rollback"))}
    with (
        patch.object(SqlAlchemyModerationRepository, method, **replacement),
        pytest.raises(RuntimeError, match="kick rollback"),
    ):
        await kick(invitation_client, c)
    assert await state(runtime_engine, c) == before


@pytest.mark.parametrize("change", ["permission", "hierarchy"])
async def test_waiting_kick_rechecks_authority_after_server_fenced_change(
    invitation_client, invitation_community, runtime_engine, change
):
    c = invitation_community
    started = asyncio.Event()
    original = SqlAlchemyModerationRepository.lock_server

    async def entering(repository, *args, **kwargs):
        started.set()
        return await original(repository, *args, **kwargs)

    with patch.object(SqlAlchemyModerationRepository, "lock_server", entering):
        async with create_session_factory(runtime_engine).begin() as session:
            await session.scalar(
                select(Server.id).where(Server.id == c.server_id).with_for_update()
            )
            task = asyncio.create_task(kick(invitation_client, c, actor=c.administrator))
            await asyncio.wait_for(started.wait(), timeout=5)
            if change == "permission":
                await session.execute(
                    delete(RolePermission).where(
                        RolePermission.role_id.in_(
                            select(Role.id).where(Role.server_id == c.server_id)
                        ),
                        RolePermission.permission == "administrator",
                    )
                )
            else:
                await session.execute(
                    update(Role)
                    .where(Role.server_id == c.server_id, Role.hierarchy_position == 1)
                    .values(hierarchy_position=3)
                )
                role = Role(server_id=c.server_id, name="Promoted target", hierarchy_position=2)
                session.add(role)
                await session.flush()
                session.add(
                    MembershipRole(
                        server_id=c.server_id, membership_id=c.memberships[c.peer], role_id=role.id
                    )
                )

        response = await asyncio.wait_for(task, timeout=10)
    assert response.status_code == 403
    assert c.memberships[c.peer] in (await state(runtime_engine, c))[0]
