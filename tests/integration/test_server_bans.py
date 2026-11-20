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
    OwnershipTransfer,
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


async def test_ban_cancels_only_the_pending_transfer_for_the_removed_membership(
    invitation_client,
    invitation_community,
    runtime_engine,
    fixture_community_cleanup,
):
    c = invitation_community
    other = await invitation_client.post(
        "/api/v1/servers",
        headers=identity(c.owner),
        json={"name": "Independent transfer", "request_id": str(uuid4())},
    )
    assert other.status_code == 201
    other_server_id = UUID(other.json()["server"]["id"])
    fixture_community_cleanup.add(other_server_id)
    local_transfer_id, foreign_transfer_id = uuid4(), uuid4()
    foreign_user_id, foreign_membership_id = uuid4(), uuid4()
    async with create_session_factory(runtime_engine).begin() as session:
        session.add(
            Membership(
                id=foreign_membership_id,
                server_id=other_server_id,
                user_id=foreign_user_id,
            )
        )
        session.add_all(
            [
                OwnershipTransfer(
                    id=local_transfer_id,
                    server_id=c.server_id,
                    from_user_id=c.owner,
                    to_user_id=c.peer,
                    target_membership_id=c.memberships[c.peer],
                ),
                OwnershipTransfer(
                    id=foreign_transfer_id,
                    server_id=other_server_id,
                    from_user_id=c.owner,
                    to_user_id=foreign_user_id,
                    target_membership_id=foreign_membership_id,
                ),
            ]
        )

    response = await ban(invitation_client, c, user=c.peer)

    assert response.status_code == 201
    async with create_session_factory(runtime_engine)() as session:
        local = await session.get(OwnershipTransfer, local_transfer_id)
        foreign = await session.get(OwnershipTransfer, foreign_transfer_id)
        assert local.status == "cancelled" and local.resolved_at is not None
        assert foreign.status == "pending" and foreign.resolved_at is None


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
    method = "_add_membership_removed_event" if failure == "flush" else "commit"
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


async def revoke(client, community, ban_id, *, actor=None, server=None):
    return await client.delete(
        f"/api/v1/servers/{server or community.server_id}/bans/{ban_id}",
        headers=identity(actor or community.owner),
    )


async def access_state(engine, community):
    """Capture committed access-bearing state separately from retained ban audit."""
    async with create_session_factory(engine)() as session:
        counts = [
            await session.scalar(
                select(func.count())
                .select_from(model)
                .where(model.server_id == community.server_id)
            )
            for model in (Membership, MembershipRole, MemberMute)
        ]
        # Live events repeat a change for connected clients and bear no access;
        # only business events belong to this access-bearing snapshot.
        counts.append(
            await session.scalar(
                select(func.count())
                .select_from(CommunityOutbox)
                .where(
                    CommunityOutbox.server_id == community.server_id,
                    CommunityOutbox.event_type != "servers.live_dispatch.v1",
                )
            )
        )
        uses = await session.scalar(
            select(func.coalesce(func.sum(Invitation.use_count), 0)).where(
                Invitation.server_id == community.server_id
            )
        )
        version = (await session.get(Server, community.server_id)).access_version
        return counts, uses, version


@pytest.mark.parametrize("authority", ["owner", "administrator", "moderator"])
async def test_revoke_retains_audit_without_access_effects_and_allows_new_join(
    invitation_client, invitation_community, runtime_engine, authority
):
    c = invitation_community
    actor = c.inviter if authority == "moderator" else getattr(c, authority)
    factory = create_session_factory(runtime_engine)
    if authority == "moderator":
        async with factory.begin() as session:
            role = Role(server_id=c.server_id, name="Revoker", hierarchy_position=99)
            session.add(role)
            await session.flush([role])
            session.add(RolePermission(role_id=role.id, permission="ban_members"))
            session.add(
                MembershipRole(
                    server_id=c.server_id, membership_id=c.memberships[actor], role_id=role.id
                )
            )
    async with factory.begin() as session:
        previous_role = Role(server_id=c.server_id, name="Previous role", hierarchy_position=3)
        session.add(previous_role)
        await session.flush([previous_role])
        session.add(
            MembershipRole(
                server_id=c.server_id, membership_id=c.memberships[c.peer], role_id=previous_role.id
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
    created = await ban(invitation_client, c)
    assert created.status_code == 201
    original = created.json()
    before = await access_state(runtime_engine, c)
    first = await revoke(invitation_client, c, original["id"], actor=actor)
    second = await revoke(invitation_client, c, original["id"], actor=c.administrator)
    assert first.status_code == second.status_code == 200 and first.json() == second.json()
    assert first.headers["Cache-Control"] == second.headers["Cache-Control"] == "no-store"
    revoked = first.json()
    assert revoked["revoked_by_user_id"] == str(actor)
    assert datetime.fromisoformat(revoked["revoked_at"]) >= datetime.fromisoformat(
        original["created_at"]
    )
    assert {k: v for k, v in revoked.items() if not k.startswith("revoked_")} == {
        k: v for k, v in original.items() if not k.startswith("revoked_")
    }
    assert await access_state(runtime_engine, c) == before
    current = await invitation_client.get(
        f"/api/v1/servers/{c.server_id}/bans/{c.peer}/current", headers=identity(c.owner)
    )
    assert current.status_code == 404
    joined = await redeem(invitation_client, c, token)
    assert joined.status_code == 201
    new_membership = UUID(joined.json()["membership_id"])
    assert new_membership != c.memberships[c.peer]
    async with factory() as session:
        assert (await session.get(Invitation, invitation_id)).use_count == 1
        assignments = (
            await session.scalars(
                select(MembershipRole.role_id).where(MembershipRole.membership_id == new_membership)
            )
        ).all()
        assert assignments == [c.default_role_id]
        assert (
            await session.scalar(
                select(func.count())
                .select_from(MemberMute)
                .where(MemberMute.server_id == c.server_id)
            )
            == 0
        )
        events = (
            await session.scalars(
                select(CommunityOutbox).where(
                    CommunityOutbox.server_id == c.server_id,
                    CommunityOutbox.payload["user_id"].as_string() == str(c.peer),
                )
            )
        ).all()
        assert len(events) == 2 and {e.payload["present"] for e in events} == {False, True}
        assert (await session.get(Server, c.server_id)).access_version == before[2] + 1


@pytest.mark.parametrize(
    "case,status",
    [
        ("permission", 403),
        ("outsider", 404),
        ("missing", 404),
        ("foreign", 404),
        ("suspended", 404),
    ],
)
async def test_revoke_denials_conceal_ban_and_leave_audit_untouched(
    invitation_client, invitation_community, runtime_engine, fixture_community_cleanup, case, status
):
    c = invitation_community
    created = (await ban(invitation_client, c)).json()
    actor, ban_id, server = c.owner, created["id"], c.server_id
    if case == "permission":
        actor = c.unprivileged
    if case == "outsider":
        actor = uuid4()
    if case == "missing":
        ban_id = uuid4()
    if case == "foreign":
        other = await invitation_client.post(
            "/api/v1/servers",
            headers=identity(c.owner),
            json={"name": "Other server", "request_id": str(uuid4())},
        )
        assert other.status_code == 201
        server = UUID(other.json()["server"]["id"])
        fixture_community_cleanup.add(server)
    if case == "suspended":
        async with create_session_factory(runtime_engine).begin() as session:
            await session.execute(
                update(Server)
                .where(Server.id == c.server_id)
                .values(suspended_at=datetime.now(UTC), suspended_by_user_id=c.owner)
            )
    before = await access_state(runtime_engine, c)
    response = await revoke(invitation_client, c, ban_id, actor=actor, server=server)
    assert response.status_code == status and response.headers["Cache-Control"] == "no-store"
    assert response.json() == {
        "detail": "Missing required permission" if status == 403 else "Server ban unavailable"
    }
    assert await access_state(runtime_engine, c) == before
    async with create_session_factory(runtime_engine)() as session:
        retained = await session.get(ServerBan, UUID(created["id"]))
        assert retained.revoked_at is None and retained.revoked_by_user_id is None


async def test_old_revoke_and_create_retries_do_not_change_new_membership_or_ban(
    invitation_client, invitation_community, runtime_engine
):
    c = invitation_community
    _, token = await invitation(invitation_client, c)
    body = {"user_id": str(c.peer), "request_id": str(uuid4()), "reason": "Original"}
    original = (await ban(invitation_client, c, body=body)).json()
    revoked = (await revoke(invitation_client, c, original["id"])).json()
    assert (await redeem(invitation_client, c, token)).status_code == 201
    before = await access_state(runtime_engine, c)
    replay = await ban(invitation_client, c, body=body)
    assert replay.status_code == 200 and replay.json() == revoked
    assert await access_state(runtime_engine, c) == before
    newer = await ban(invitation_client, c)
    assert newer.status_code == 201 and newer.json()["id"] != original["id"]
    before = await access_state(runtime_engine, c)
    repeat = await revoke(invitation_client, c, original["id"], actor=c.administrator)
    assert repeat.status_code == 200 and repeat.json() == revoked
    assert await access_state(runtime_engine, c) == before
    current = await invitation_client.get(
        f"/api/v1/servers/{c.server_id}/bans/{c.peer}/current", headers=identity(c.owner)
    )
    assert current.json() == newer.json()
    assert (await redeem(invitation_client, c, token)).status_code == 404


async def test_concurrent_revokers_preserve_one_audit_transition(
    invitation_client, invitation_community, runtime_engine
):
    c = invitation_community
    created = (await ban(invitation_client, c)).json()
    before = await access_state(runtime_engine, c)
    results = await asyncio.wait_for(
        asyncio.gather(
            revoke(invitation_client, c, created["id"]),
            revoke(invitation_client, c, created["id"], actor=c.administrator),
        ),
        timeout=10,
    )
    assert all(result.status_code == 200 for result in results)
    assert results[0].json() == results[1].json()
    assert results[0].json()["revoked_by_user_id"] in {str(c.owner), str(c.administrator)}
    assert await access_state(runtime_engine, c) == before


@pytest.mark.parametrize("failure", ["write", "commit"])
async def test_failed_revocation_rolls_back_both_audit_fields(
    invitation_client, invitation_community, runtime_engine, failure
):
    c = invitation_community
    created = (await ban(invitation_client, c)).json()
    before = await access_state(runtime_engine, c)
    original = SqlAlchemyModerationRepository.revoke_ban

    async def write_then_fail(self, **kwargs):
        await original(self, **kwargs)
        raise RuntimeError("test revocation rollback")

    method = "revoke_ban" if failure == "write" else "commit"
    replacement = (
        write_then_fail
        if failure == "write"
        else AsyncMock(side_effect=RuntimeError("test revocation rollback"))
    )
    with (
        patch.object(SqlAlchemyModerationRepository, method, replacement),
        pytest.raises(RuntimeError, match="test revocation rollback"),
    ):
        await revoke(invitation_client, c, created["id"])
    assert await access_state(runtime_engine, c) == before
    async with create_session_factory(runtime_engine)() as session:
        retained = await session.get(ServerBan, UUID(created["id"]))
        assert retained.revoked_at is None and retained.revoked_by_user_id is None


@pytest.mark.parametrize("revoke_first", [True, False])
async def test_real_revocation_and_redemption_observe_both_lock_orderings(
    invitation_client, invitation_community, runtime_engine, revoke_first
):
    c = invitation_community
    invitation_id, token = await invitation(invitation_client, c)
    ban_id = (await ban(invitation_client, c)).json()["id"]
    held, release = asyncio.Event(), asyncio.Event()
    pid = asyncio.get_running_loop().create_future()
    winning = SqlAlchemyModerationRepository if revoke_first else SqlAlchemyInvitationRepository
    losing = SqlAlchemyInvitationRepository if revoke_first else SqlAlchemyModerationRepository
    original_win, original_lose = winning.lock_server, losing.lock_server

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
        patch.object(winning, "lock_server", hold_winner),
        patch.object(losing, "lock_server", observe_loser),
    ):
        tasks.append(
            asyncio.create_task(
                revoke(invitation_client, c, ban_id)
                if revoke_first
                else redeem(invitation_client, c, token)
            )
        )
        try:
            await asyncio.wait_for(held.wait(), timeout=5)
            tasks.append(
                asyncio.create_task(
                    redeem(invitation_client, c, token)
                    if revoke_first
                    else revoke(invitation_client, c, ban_id)
                )
            )
            await wait_for_block(create_session_factory(runtime_engine), pid)
        finally:
            release.set()
            results = await asyncio.wait_for(asyncio.gather(*tasks), timeout=10)
    assert [r.status_code for r in results] == ([200, 201] if revoke_first else [404, 200])
    async with create_session_factory(runtime_engine)() as session:
        assert (await session.get(Invitation, invitation_id)).use_count == int(revoke_first)
        assert (await session.get(ServerBan, UUID(ban_id))).revoked_at is not None


@pytest.mark.parametrize(
    "change,status", [("permission", 403), ("membership", 404), ("suspension", 404)]
)
async def test_waiting_revocation_rechecks_current_authority(
    invitation_client, invitation_community, runtime_engine, change, status
):
    c = invitation_community
    ban_id = (await ban(invitation_client, c)).json()["id"]
    factory = create_session_factory(runtime_engine)
    pid = asyncio.get_running_loop().create_future()
    original = SqlAlchemyModerationRepository.lock_server

    async def observe(self, *args, **kwargs):
        pid.set_result(await self._session.scalar(select(func.pg_backend_pid())))
        return await original(self, *args, **kwargs)

    task = None
    with patch.object(SqlAlchemyModerationRepository, "lock_server", observe):
        try:
            async with factory.begin() as session:
                await session.scalar(
                    select(Server.id).where(Server.id == c.server_id).with_for_update()
                )
                task = asyncio.create_task(
                    revoke(invitation_client, c, ban_id, actor=c.administrator)
                )
                await wait_for_block(factory, pid)
                if change == "permission":
                    await session.execute(
                        delete(MembershipRole).where(
                            MembershipRole.membership_id == c.memberships[c.administrator]
                        )
                    )
                elif change == "membership":
                    await session.execute(
                        delete(Membership).where(Membership.id == c.memberships[c.administrator])
                    )
                else:
                    await session.execute(
                        update(Server)
                        .where(Server.id == c.server_id)
                        .values(suspended_at=datetime.now(UTC), suspended_by_user_id=c.owner)
                    )
        finally:
            if task is not None:
                response = await asyncio.wait_for(task, timeout=10)
    assert response.status_code == status
    async with factory() as session:
        assert (await session.get(ServerBan, UUID(ban_id))).revoked_at is None


async def test_active_ban_catalog_pages_ties_and_continues_after_anchor_revocation(
    invitation_client, invitation_community, runtime_engine, fixture_community_cleanup
):
    c = invitation_community
    path = f"/api/v1/servers/{c.server_id}/bans"
    empty = await invitation_client.get(path, headers=identity(c.owner))
    assert empty.status_code == 200 and empty.json() == {
        "server_id": str(c.server_id),
        "bans": [],
        "next_cursor": None,
    }
    other = await invitation_client.post(
        "/api/v1/servers",
        headers=identity(c.owner),
        json={"name": "Foreign catalog", "request_id": str(uuid4())},
    )
    assert other.status_code == 201
    other_id = UUID(other.json()["server"]["id"])
    fixture_community_cleanup.add(other_id)
    timestamp = datetime.now(UTC)
    rows = [
        ServerBan(
            id=uuid4(),
            server_id=c.server_id,
            user_id=uuid4(),
            created_by_user_id=c.owner,
            request_id=uuid4(),
            created_at=timestamp,
            reason=None,
        )
        for _ in range(4)
    ]
    rows[0].created_at = timestamp - timedelta(days=1)
    rows[1].revoked_at, rows[1].revoked_by_user_id = timestamp, c.owner
    foreign = ServerBan(
        server_id=other_id,
        user_id=uuid4(),
        created_by_user_id=c.owner,
        request_id=uuid4(),
        created_at=timestamp,
        reason=None,
    )
    async with create_session_factory(runtime_engine).begin() as session:
        session.add_all([*rows, foreign])
    expected = sorted(
        [row for row in rows if row.revoked_at is None],
        key=lambda row: (row.created_at, row.id.int),
        reverse=True,
    )
    before = await access_state(runtime_engine, c)
    first = await invitation_client.get(path, headers=identity(c.owner), params={"limit": 1})
    assert first.status_code == 200 and first.headers["Cache-Control"] == "no-store"
    assert [row["id"] for row in first.json()["bans"]] == [str(expected[0].id)]
    cursor = first.json()["next_cursor"]
    assert cursor == str(expected[0].id)
    assert await access_state(runtime_engine, c) == before
    assert (await revoke(invitation_client, c, cursor)).status_code == 200
    second = await invitation_client.get(
        path, headers=identity(c.owner), params={"limit": 1, "cursor": cursor}
    )
    assert second.status_code == 200
    assert [row["id"] for row in second.json()["bans"]] == [str(expected[1].id)]
    last = await invitation_client.get(
        path,
        headers=identity(c.owner),
        params={"limit": 1, "cursor": second.json()["next_cursor"]},
    )
    assert last.status_code == 200 and last.json()["next_cursor"] is None
    assert [row["id"] for row in last.json()["bans"]] == [str(expected[2].id)]
    fresh = await invitation_client.get(path, headers=identity(c.owner))
    assert [row["id"] for row in fresh.json()["bans"]] == [str(row.id) for row in expected[1:]]
    for invalid in (uuid4(), foreign.id):
        denied = await invitation_client.get(
            path, headers=identity(c.owner), params={"cursor": str(invalid)}
        )
        assert denied.status_code == 422 and denied.json() == {
            "detail": "Invalid server ban list cursor"
        }
        assert denied.headers["Cache-Control"] == "no-store"
    assert await access_state(runtime_engine, c) == before


@pytest.mark.parametrize(
    "actor_kind,status",
    [
        ("owner", 200),
        ("administrator", 200),
        ("moderator", 200),
        ("role_only", 403),
        ("unprivileged", 403),
        ("outsider", 404),
        ("suspended", 404),
        ("missing", 404),
    ],
)
async def test_active_ban_catalog_rechecks_server_membership_and_current_grants(
    invitation_client, invitation_community, runtime_engine, actor_kind, status
):
    c = invitation_community
    created = (await ban(invitation_client, c)).json()
    actor, server = c.owner, c.server_id
    factory = create_session_factory(runtime_engine)
    if actor_kind in {"administrator", "unprivileged"}:
        actor = getattr(c, actor_kind)
    elif actor_kind == "outsider":
        actor = uuid4()
    elif actor_kind == "missing":
        server = uuid4()
    async with factory.begin() as session:
        if actor_kind in {"moderator", "role_only"}:
            actor = c.inviter
            role = Role(server_id=c.server_id, name="Catalog reader", hierarchy_position=2)
            session.add(role)
            await session.flush()
            session.add(
                RolePermission(
                    role_id=role.id,
                    permission="ban_members" if actor_kind == "moderator" else "manage_roles",
                )
            )
            session.add(
                MembershipRole(
                    server_id=c.server_id,
                    membership_id=c.memberships[actor],
                    role_id=role.id,
                )
            )
        elif actor_kind == "suspended":
            await session.execute(
                update(Server)
                .where(Server.id == server)
                .values(
                    suspended_at=datetime.now(UTC),
                    suspended_by_user_id=c.owner,
                )
            )
    before = await access_state(runtime_engine, c)
    path = f"/api/v1/servers/{server}/bans"
    response = await invitation_client.get(path, headers=identity(actor))
    assert response.status_code == status and response.headers["Cache-Control"] == "no-store"
    if status == 200:
        assert response.json()["bans"] == [created] and response.json()["next_cursor"] is None
    else:
        assert response.json() == {
            "detail": ("Missing required permission" if status == 403 else "Server ban unavailable")
        }
    if actor_kind == "moderator":
        async with factory.begin() as session:
            await session.execute(delete(RolePermission).where(RolePermission.role_id == role.id))
        denied = await invitation_client.get(
            path, headers=identity(actor), params={"cursor": created["id"]}
        )
        assert denied.status_code == 403 and denied.headers["Cache-Control"] == "no-store"
    # Catalog reads and denied continuations preserve the committed ban and access state.
    assert await access_state(runtime_engine, c) == before
    async with factory() as session:
        retained = await session.get(ServerBan, UUID(created["id"]))
        assert retained.revoked_at is None and retained.revoked_by_user_id is None
