"""Verify committed bans, invitation fencing and membership removal in PostgreSQL."""

import asyncio
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, patch
from urllib.parse import parse_qs, urlsplit
from uuid import UUID, uuid4

import pytest
from sqlalchemy import delete, func, select, update

from app.db.session import create_session_factory
from app.modules.community.models import (
    Channel,
    CommunityOutbox,
    Invitation,
    MemberMute,
    Membership,
    MembershipRole,
    Role,
    RolePermission,
    Server,
    ServerBan,
)
from app.modules.community.moderation_repository import SqlAlchemyModerationRepository
from app.modules.community.repository import SqlAlchemyInvitationRepository

pytestmark = pytest.mark.integration


def identity(user):
    return {"X-Discordia-User-Id": str(user)}


async def ban(client, community, *, actor=None, user=None, body=None):
    return await client.post(
        f"/api/v1/servers/{community.server_id}/bans",
        headers=identity(actor or community.owner),
        json=body or {"user_id": str(user or community.peer), "request_id": str(uuid4())},
    )


async def invitation(client, community):
    response = await client.post(
        f"/api/v1/servers/{community.server_id}/invitations",
        headers=identity(community.owner),
        json={"max_uses": 2},
    )
    assert response.status_code == 201
    token = parse_qs(urlsplit(response.json()["invite_url"]).fragment)["token"][0]
    return UUID(response.json()["invitation"]["id"]), token


async def redeem(client, community, token):
    return await client.post(
        "/api/v1/servers/invitations/redeem",
        headers=identity(community.peer),
        json={"token": token},
    )


async def state(engine, community):
    async with create_session_factory(engine)() as session:
        bans = (
            await session.scalars(
                select(ServerBan).where(ServerBan.server_id == community.server_id)
            )
        ).all()
        removals = (
            await session.scalars(
                select(CommunityOutbox).where(
                    CommunityOutbox.server_id == community.server_id,
                    CommunityOutbox.payload["present"].as_boolean().is_(False),
                )
            )
        ).all()
        member = await session.scalar(
            select(Membership.id).where(
                Membership.server_id == community.server_id, Membership.user_id == community.peer
            )
        )
        version = (await session.get(Server, community.server_id)).access_version
        return bans, removals, member, version


@pytest.mark.parametrize("actor_kind", ["owner", "administrator", "moderator"])
async def test_ban_removes_access_retains_audit_and_has_one_event(
    invitation_client, invitation_community, runtime_engine, actor_kind
):
    c = invitation_community
    factory = create_session_factory(runtime_engine)
    actor = c.inviter if actor_kind == "moderator" else getattr(c, actor_kind)
    async with factory.begin() as session:
        if actor_kind == "moderator":
            role = Role(server_id=c.server_id, name="Moderator", hierarchy_position=2)
            session.add(role)
            await session.flush([role])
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
    invitation_id, token = await invitation(invitation_client, c)
    body = {"user_id": str(c.peer), "request_id": str(uuid4()), "reason": " Disruption "}
    created = await ban(invitation_client, c, actor=actor, body=body)
    repeated = await ban(invitation_client, c, actor=actor, body=body)
    assert [created.status_code, repeated.status_code] == [201, 200]
    assert repeated.json() == created.json()
    assert created.json()["reason"] == "Disruption"
    current = await invitation_client.get(
        f"/api/v1/servers/{c.server_id}/bans/{c.peer}/current", headers=identity(actor)
    )
    assert current.status_code == 200 and current.json() == created.json()
    assert current.headers["Cache-Control"] == "no-store"
    denied = await redeem(invitation_client, c, token)
    assert denied.status_code == 404 and denied.json() == {"detail": "Invitation unavailable"}
    bans, events, member, version = await state(runtime_engine, c)
    assert len(bans) == len(events) == 1 and member is None and version == 2
    assert events[0].payload == {
        "server_id": str(c.server_id),
        "user_id": str(c.peer),
        "membership_id": str(c.memberships[c.peer]),
        "present": False,
        "access_version": 2,
        "actor_id": str(actor),
        "changed_at": bans[0].created_at.isoformat(),
    }
    async with factory() as session:
        assert (await session.get(Invitation, invitation_id)).use_count == 0
        assert (
            await session.scalar(
                select(MembershipRole.membership_id).where(
                    MembershipRole.membership_id == c.memberships[c.peer]
                )
            )
            is None
        )
        assert (
            await session.scalar(
                select(MemberMute.id).where(MemberMute.membership_id == c.memberships[c.peer])
            )
            is None
        )
        channel_id = await session.scalar(
            select(Channel.id)
            .where(Channel.server_id == c.server_id, Channel.kind == "text")
            .limit(1)
        )
    access = await invitation_client.post(
        "/internal/v1/channel-access-decisions",
        headers={"X-Test-Selection-Service": "selection-access-test-only"},
        json={"user_id": str(c.peer), "channel_id": str(channel_id)},
    )
    navigation = await invitation_client.get(
        f"/api/v1/servers/{c.server_id}", headers=identity(c.peer)
    )
    assert access.status_code == navigation.status_code == 404
    assert access.json() == {"allowed": False}


@pytest.mark.parametrize(
    "case,status",
    [
        ("permission", 403),
        ("nonmember", 404),
        ("absent", 404),
        ("self", 403),
        ("owner", 403),
        ("suspended", 404),
        ("equal", 403),
        ("higher", 403),
    ],
)
async def test_rejected_commands_leave_all_state_unchanged(
    invitation_client, invitation_community, runtime_engine, case, status
):
    c = invitation_community
    actor, target = c.administrator, c.peer
    if case == "permission":
        actor = c.unprivileged
    if case == "nonmember":
        actor = uuid4()
    if case == "absent":
        target = uuid4()
    if case == "self":
        target = actor
    if case == "owner":
        target = c.owner
    async with create_session_factory(runtime_engine).begin() as session:
        if case == "suspended":
            await session.execute(
                update(Server)
                .where(Server.id == c.server_id)
                .values(suspended_at=datetime.now(UTC), suspended_by_user_id=c.owner)
            )
        if case in {"equal", "higher"}:
            role = Role(server_id=c.server_id, name="Target hierarchy", hierarchy_position=2)
            session.add(role)
            await session.flush([role])
            session.add(
                MembershipRole(
                    server_id=c.server_id, membership_id=c.memberships[c.peer], role_id=role.id
                )
            )
            if case == "equal":
                await session.execute(
                    update(Role).where(Role.id == role.id).values(hierarchy_position=3)
                )
                role.hierarchy_position = 3
                session.add(
                    MembershipRole(
                        server_id=c.server_id,
                        membership_id=c.memberships[c.administrator],
                        role_id=role.id,
                    )
                )
                # Both also have position 1; this makes the target equal to the actor.
                admin_role = await session.scalar(
                    select(MembershipRole.role_id).where(
                        MembershipRole.membership_id == c.memberships[c.administrator],
                        MembershipRole.role_id != role.id,
                    )
                )
                session.add(
                    MembershipRole(
                        server_id=c.server_id,
                        membership_id=c.memberships[c.peer],
                        role_id=admin_role,
                    )
                )
            else:
                # Actor's strongest role is position 1; move it below the target.
                await session.execute(
                    update(Role)
                    .where(Role.server_id == c.server_id, Role.hierarchy_position == 1)
                    .values(hierarchy_position=4)
                )
    response = await ban(invitation_client, c, actor=actor, user=target)
    assert response.status_code == status and response.headers["Cache-Control"] == "no-store"
    bans, events, member, version = await state(runtime_engine, c)
    assert not bans and not events and member == c.memberships[c.peer] and version == 1


@pytest.mark.parametrize("identical", [False, True])
async def test_concurrent_commands_create_exactly_one_transition(
    invitation_client, invitation_community, runtime_engine, identical
):
    c = invitation_community
    body = {"user_id": str(c.peer), "request_id": str(uuid4())}
    bodies = [body, body if identical else body | {"request_id": str(uuid4())}]
    results = await asyncio.wait_for(
        asyncio.gather(*[ban(invitation_client, c, body=value) for value in bodies]), timeout=10
    )
    assert sorted(result.status_code for result in results) == (
        [200, 201] if identical else [201, 409]
    )
    bans, events, member, version = await state(runtime_engine, c)
    assert len(bans) == len(events) == 1 and member is None and version == 2


@pytest.mark.parametrize("failure", ["flush", "commit"])
async def test_failed_transaction_rolls_back_ban_deletion_version_and_event(
    invitation_client, invitation_community, runtime_engine, failure
):
    c = invitation_community
    method = "_add_ban_event" if failure == "flush" else "commit"
    replacement = (
        AsyncMock(side_effect=RuntimeError("test rollback")) if failure == "commit" else None
    )
    with (
        patch.object(
            SqlAlchemyModerationRepository,
            method,
            **(
                {"new": replacement}
                if replacement
                else {"side_effect": RuntimeError("test rollback")}
            ),
        ),
        pytest.raises(RuntimeError, match="test rollback"),
    ):
        await ban(invitation_client, c)
    bans, events, member, version = await state(runtime_engine, c)
    assert not bans and not events and member == c.memberships[c.peer] and version == 1


async def test_ban_targets_rejoined_membership_and_replay_rechecks_authority(
    invitation_client, invitation_community, runtime_engine
):
    c = invitation_community
    _, token = await invitation(invitation_client, c)
    async with create_session_factory(runtime_engine).begin() as session:
        await session.execute(delete(Membership).where(Membership.id == c.memberships[c.peer]))
    joined = await redeem(invitation_client, c, token)
    assert joined.status_code == 201
    replacement_id = UUID(joined.json()["membership_id"])
    assert replacement_id != c.memberships[c.peer]
    body = {"user_id": str(c.peer), "request_id": str(uuid4())}
    assert (await ban(invitation_client, c, actor=c.administrator, body=body)).status_code == 201
    _, events, member, _ = await state(runtime_engine, c)
    assert member is None and events[0].payload["membership_id"] == str(replacement_id)
    assert (
        await ban(invitation_client, c, actor=c.administrator, body=body | {"reason": "Changed"})
    ).status_code == 409
    async with create_session_factory(runtime_engine).begin() as session:
        await session.execute(
            delete(MembershipRole).where(
                MembershipRole.membership_id == c.memberships[c.administrator]
            )
        )
    assert (await ban(invitation_client, c, actor=c.administrator, body=body)).status_code == 403


async def wait_for_block(factory, pid_future):
    pid = await asyncio.wait_for(pid_future, timeout=5)
    async with factory() as session, asyncio.timeout(5):
        while not await session.scalar(select(func.pg_blocking_pids(pid))):
            await asyncio.sleep(0.01)


@pytest.mark.parametrize("ban_first", [True, False])
async def test_real_ban_and_redemption_observe_both_server_lock_orderings(
    invitation_client, invitation_community, runtime_engine, ban_first
):
    c = invitation_community
    invitation_id, token = await invitation(invitation_client, c)
    held, release = asyncio.Event(), asyncio.Event()
    pid = asyncio.get_running_loop().create_future()
    winning_adapter = (
        SqlAlchemyModerationRepository if ban_first else SqlAlchemyInvitationRepository
    )
    losing_adapter = SqlAlchemyInvitationRepository if ban_first else SqlAlchemyModerationRepository
    original_win, original_lose = winning_adapter.lock_server, losing_adapter.lock_server

    async def hold_winner(self, *args, **kwargs):
        result = await original_win(self, *args, **kwargs)
        held.set()
        await release.wait()
        return result

    async def observe_loser(self, *args, **kwargs):
        pid.set_result(await self._session.scalar(select(func.pg_backend_pid())))
        return await original_lose(self, *args, **kwargs)

    tasks = []
    with (
        patch.object(winning_adapter, "lock_server", hold_winner),
        patch.object(losing_adapter, "lock_server", observe_loser),
    ):
        tasks.append(
            asyncio.create_task(
                ban(invitation_client, c) if ban_first else redeem(invitation_client, c, token)
            )
        )
        try:
            await asyncio.wait_for(held.wait(), timeout=5)
            tasks.append(
                asyncio.create_task(
                    redeem(invitation_client, c, token) if ban_first else ban(invitation_client, c)
                )
            )
            await wait_for_block(create_session_factory(runtime_engine), pid)
        finally:
            release.set()
            results = await asyncio.wait_for(asyncio.gather(*tasks), timeout=10)
    assert [result.status_code for result in results] == ([201, 404] if ban_first else [200, 201])
    bans, events, member, version = await state(runtime_engine, c)
    assert len(bans) == len(events) == 1 and member is None and version == 2
    async with create_session_factory(runtime_engine)() as session:
        assert (await session.get(Invitation, invitation_id)).use_count == 0
