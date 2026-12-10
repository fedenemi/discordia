"""Verify voluntary departure through real HTTP and committed PostgreSQL state."""

import asyncio
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import patch
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select, update

from app.db.session import create_session_factory
from app.modules.community.membership_repository import SqlAlchemyMembershipRepository
from app.modules.community.memberships import MembershipService, OwnerCannotLeaveError
from app.modules.community.models import (
    Channel,
    CommunityOutbox,
    Invitation,
    MemberMute,
    Membership,
    MembershipRole,
    OwnershipTransfer,
    Server,
    ServerBan,
)
from app.modules.community.ownership_transfer_repository import (
    SqlAlchemyOwnershipTransferRepository,
)
from app.modules.community.ownership_transfers import (
    OwnershipTransferNotActionableError,
    OwnershipTransferService,
)
from app.modules.community.repository import SqlAlchemyInvitationRepository
from tests.integration.test_invitation_concurrency import _wait_until_blocked
from tests.integration.test_invitation_redemption import create_invitation, redeem

pytestmark = pytest.mark.integration


def identity(user):
    return {"X-Discordia-User-Id": str(user)}


def path(c, membership_id=None):
    base = f"/api/v1/servers/{c.server_id}/membership"
    return base if membership_id is None else f"{base}/{membership_id}"


async def state(factory, c):
    """Observe only this fixture's membership effects from a separate transaction."""
    async with factory() as session:
        version = (await session.get(Server, c.server_id)).access_version
        members = set(
            await session.scalars(select(Membership.id).where(Membership.server_id == c.server_id))
        )
        events = list(
            await session.scalars(
                select(CommunityOutbox).where(
                    CommunityOutbox.server_id == c.server_id,
                    CommunityOutbox.payload["user_id"].as_string() == str(c.peer),
                )
            )
        )
        return version, members, events


async def seed_pending_and_mute(factory, c):
    """Retain a real pending ownership proposal plus a membership-scoped mute."""
    now = datetime.now(UTC)
    async with factory() as session:
        proposal, _ = await OwnershipTransferService(
            SqlAlchemyOwnershipTransferRepository(session)
        ).propose(c.server_id, c.owner, c.memberships[c.peer])
    async with factory.begin() as session:
        mute = MemberMute(
            server_id=c.server_id,
            membership_id=c.memberships[c.peer],
            created_by_user_id=c.owner,
            request_id=uuid4(),
            created_at=now,
            expires_at=now + timedelta(hours=1),
        )
        session.add(mute)
        await session.flush()
        mute_id = mute.id
    return proposal.id, mute_id


async def test_departure_commits_cleanup_event_and_fresh_access_denial(
    invitation_client, invitation_community, runtime_engine
):
    c, client = invitation_community, invitation_client
    factory = create_session_factory(runtime_engine)
    membership_id = c.memberships[c.peer]
    proposal_id, mute_id = await seed_pending_and_mute(factory, c)
    read = await client.get(path(c), headers=identity(c.peer))
    assert read.json() == {
        "server_id": str(c.server_id),
        "membership_id": str(membership_id),
        "is_owner": False,
    }
    async with factory() as session:
        channels = list(
            await session.scalars(select(Channel.id).where(Channel.server_id == c.server_id))
        )

    result = await client.delete(path(c, membership_id), headers=identity(c.peer))
    assert result.status_code == 204 and result.content == b""
    assert result.headers["Cache-Control"] == "no-store"
    version, members, events = await state(factory, c)
    assert version == 2 and membership_id not in members and len(events) == 1
    event = events[0]
    assert event.event_type == "servers.membership_changed.v1"
    assert event.access_version == version and event.published_at is None
    assert event.payload == {
        "server_id": str(c.server_id),
        "user_id": str(c.peer),
        "membership_id": str(membership_id),
        "present": False,
        "access_version": version,
        "actor_id": str(c.peer),
        "changed_at": event.payload["changed_at"],
    }
    async with factory() as session:
        assert await session.get(MemberMute, mute_id) is None
        assert await session.get(MembershipRole, (membership_id, c.default_role_id)) is None
        assert (await session.get(OwnershipTransfer, proposal_id)).status == "cancelled"
        assert not await session.scalar(
            select(ServerBan.id).where(ServerBan.server_id == c.server_id)
        )
        assert set(
            await session.scalars(select(Channel.id).where(Channel.server_id == c.server_id))
        ) == set(channels)
    assert (await client.get(path(c), headers=identity(c.peer))).status_code == 404
    assert (
        await client.get(f"/api/v1/servers/{c.server_id}", headers=identity(c.peer))
    ).status_code == 404
    navigation = await client.get("/api/v1/servers", headers=identity(c.peer))
    assert str(c.server_id) not in navigation.text
    for permission in ("view_channels", "send_messages", "connect_voice", "speak"):
        for channel_id in channels:
            denied = await client.post(
                "/internal/v1/channel-access-decisions",
                headers={"X-Test-Selection-Service": "selection-access-test-only"},
                json={
                    "user_id": str(c.peer),
                    "channel_id": str(channel_id),
                    "permission": permission,
                },
            )
            assert denied.status_code == 404 and denied.json() == {"allowed": False}
    assert (await client.get(path(c), headers=identity(c.owner))).json()["is_owner"] is True


async def test_owner_rejection_preserves_membership_pending_transfer_version_and_outbox(
    invitation_client, invitation_community, runtime_engine
):
    c, client = invitation_community, invitation_client
    factory = create_session_factory(runtime_engine)
    proposal_id, _ = await seed_pending_and_mute(factory, c)
    owner = await client.get(path(c), headers=identity(c.owner))
    before = await state(factory, c)
    result = await client.delete(path(c, owner.json()["membership_id"]), headers=identity(c.owner))
    assert result.status_code == 409
    assert result.json() == {"detail": "Transfer ownership or delete the server before leaving"}
    after = await state(factory, c)
    assert after[:2] == before[:2] and len(after[2]) == len(before[2]) == 0
    async with factory() as session:
        assert (await session.get(OwnershipTransfer, proposal_id)).status == "pending"


async def test_foreign_unknown_and_repeated_targets_are_private_noops(
    invitation_client, invitation_community, runtime_engine
):
    c, client = invitation_community, invitation_client
    factory = create_session_factory(runtime_engine)
    before = await state(factory, c)
    for target, actor in [
        (c.memberships[c.inviter], c.peer),
        (c.memberships[c.peer], uuid4()),
        (uuid4(), c.peer),
    ]:
        result = await client.delete(path(c, target), headers=identity(actor))
        assert result.status_code == 204
    result = await client.delete(
        f"/api/v1/servers/{uuid4()}/membership/{c.memberships[c.peer]}",
        headers=identity(c.peer),
    )
    assert result.status_code == 204
    assert (await state(factory, c))[:2] == before[:2]
    assert not (await state(factory, c))[2]
    assert (await client.get(path(c), headers=identity(uuid4()))).status_code == 404
    for _ in range(2):
        assert (
            await client.delete(path(c, c.memberships[c.peer]), headers=identity(c.peer))
        ).status_code == 204
    version, _, events = await state(factory, c)
    assert version == 2 and len(events) == 1


async def test_rejoin_has_new_id_and_delayed_departure_retry_cannot_remove_it(
    invitation_client, invitation_community, runtime_engine
):
    c, client = invitation_community, invitation_client
    factory = create_session_factory(runtime_engine)
    invitation_id, token = await create_invitation(client, c)
    old_id = c.memberships[c.peer]
    assert (await client.delete(path(c, old_id), headers=identity(c.peer))).status_code == 204
    joined = await redeem(client, c.peer, token)
    assert joined.status_code == 201
    new_id = UUID(joined.json()["membership_id"])
    assert new_id != old_id
    before = await state(factory, c)
    assert (await client.delete(path(c, old_id), headers=identity(c.peer))).status_code == 204
    after = await state(factory, c)
    assert before[:2] == after[:2] and len(after[2]) == len(before[2]) == 2
    assert new_id in after[1] and after[0] == 3
    async with factory() as session:
        assert (await session.get(Invitation, invitation_id)).use_count == 1
        assert await session.get(MembershipRole, (new_id, c.default_role_id)) is not None
    assert (
        await client.get(f"/api/v1/servers/{c.server_id}", headers=identity(c.peer))
    ).status_code == 200


async def test_suspension_does_not_trap_a_member_or_bypass_owner_guard(
    invitation_client, invitation_community, runtime_engine
):
    c, client = invitation_community, invitation_client
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        await session.execute(
            update(Server)
            .where(Server.id == c.server_id)
            .values(suspended_at=datetime.now(UTC), suspended_by_user_id=uuid4())
        )
    owner = (await client.get(path(c), headers=identity(c.owner))).json()
    assert owner["is_owner"] is True
    assert (
        await client.delete(path(c, owner["membership_id"]), headers=identity(c.owner))
    ).status_code == 409
    assert (await client.get(path(c), headers=identity(c.peer))).status_code == 200
    assert (
        await client.delete(path(c, c.memberships[c.peer]), headers=identity(c.peer))
    ).status_code == 204
    assert (await state(factory, c))[0] == 2


async def test_departure_does_not_revoke_the_members_previously_created_invitation(
    invitation_client, invitation_community, runtime_engine
):
    c, client = invitation_community, invitation_client
    creator = SimpleNamespace(**(vars(c) | {"owner": c.peer}))
    invitation_id, token = await create_invitation(client, creator)
    assert (
        await client.delete(path(c, c.memberships[c.peer]), headers=identity(c.peer))
    ).status_code == 204
    assert (await redeem(client, uuid4(), token)).status_code == 201
    async with create_session_factory(runtime_engine)() as session:
        invitation = await session.get(Invitation, invitation_id)
        assert invitation.revoked_at is None and invitation.use_count == 1


async def test_completed_transfer_allows_old_owner_to_leave_and_protects_new_owner(
    invitation_client, invitation_community, runtime_engine
):
    c, client = invitation_community, invitation_client
    factory = create_session_factory(runtime_engine)
    old_owner_id = (await client.get(path(c), headers=identity(c.owner))).json()["membership_id"]
    proposal_id, _ = await seed_pending_and_mute(factory, c)
    async with factory() as session:
        await OwnershipTransferService(SqlAlchemyOwnershipTransferRepository(session)).resolve(
            c.server_id, c.peer, proposal_id, "accepted"
        )
    assert (
        await client.delete(path(c, old_owner_id), headers=identity(c.owner))
    ).status_code == 204
    assert (
        await client.delete(path(c, c.memberships[c.peer]), headers=identity(c.peer))
    ).status_code == 409
    async with factory() as session:
        assert (await session.get(Server, c.server_id)).owner_membership_id == c.memberships[c.peer]


async def test_terminal_server_is_invisible_and_delayed_departure_is_a_noop(
    invitation_client, invitation_community, runtime_engine
):
    c, client = invitation_community, invitation_client
    result = await client.request(
        "DELETE",
        f"/api/v1/servers/{c.server_id}",
        headers=identity(c.owner) | {"X-Discordia-Is-Staff": "true"},
        json={"confirm_server_name": "Invitation study group"},
    )
    assert result.status_code == 202
    factory = create_session_factory(runtime_engine)
    before = await state(factory, c)
    assert (await client.get(path(c), headers=identity(c.peer))).status_code == 404
    assert (
        await client.delete(path(c, c.memberships[c.peer]), headers=identity(c.peer))
    ).status_code == 204
    assert (await state(factory, c))[:2] == before[:2]


async def test_failure_after_event_staging_rolls_back_every_departure_effect(
    invitation_client, invitation_community, runtime_engine
):
    c, client = invitation_community, invitation_client
    factory = create_session_factory(runtime_engine)
    proposal_id, mute_id = await seed_pending_and_mute(factory, c)
    original = SqlAlchemyMembershipRepository._record_departure

    async def fail_after_staging(self, *args):
        await original(self, *args)
        raise RuntimeError("simulated departure persistence failure")

    with (
        patch.object(SqlAlchemyMembershipRepository, "_record_departure", fail_after_staging),
        pytest.raises(RuntimeError, match="simulated departure persistence failure"),
    ):
        await client.delete(path(c, c.memberships[c.peer]), headers=identity(c.peer))
    version, members, events = await state(factory, c)
    assert version == 1 and c.memberships[c.peer] in members and not events
    async with factory() as session:
        assert await session.get(MemberMute, mute_id) is not None
        assert (
            await session.get(MembershipRole, (c.memberships[c.peer], c.default_role_id))
            is not None
        )
        assert (await session.get(OwnershipTransfer, proposal_id)).status == "pending"


async def test_concurrent_departures_commit_only_one_version_and_event(
    invitation_client, invitation_community, runtime_engine
):
    c, client = invitation_community, invitation_client
    results = await asyncio.wait_for(
        asyncio.gather(
            *[
                client.delete(path(c, c.memberships[c.peer]), headers=identity(c.peer))
                for _ in range(2)
            ]
        ),
        timeout=10,
    )
    assert all(r.status_code == 204 for r in results)
    version, members, events = await state(create_session_factory(runtime_engine), c)
    assert version == 2 and len(events) == 1 and c.memberships[c.peer] not in members


@pytest.mark.parametrize("winner", ["departure", "acceptance"])
async def test_transfer_acceptance_and_departure_observe_one_server_lock_winner(
    invitation_community, runtime_engine, winner
):
    c = invitation_community
    factory = create_session_factory(runtime_engine)
    proposal_id, _ = await seed_pending_and_mute(factory, c)
    staged, release = asyncio.Event(), asyncio.Event()
    waiting_pid = asyncio.get_running_loop().create_future()

    class PausedDeparture(SqlAlchemyMembershipRepository):
        async def remove_membership(self, *args):
            await super().remove_membership(*args)
            staged.set()
            await release.wait()

    class PausedAcceptance(SqlAlchemyOwnershipTransferRepository):
        async def accept_transfer(self, *args, **kwargs):
            result = await super().accept_transfer(*args, **kwargs)
            staged.set()
            await release.wait()
            return result

    async def departure(paused):
        async with factory() as session:
            if not paused:
                waiting_pid.set_result(await session.scalar(select(func.pg_backend_pid())))
            adapter = (
                PausedDeparture(session) if paused else SqlAlchemyMembershipRepository(session)
            )
            await MembershipService(adapter).leave(c.server_id, c.peer, c.memberships[c.peer])

    async def acceptance(paused):
        async with factory() as session:
            if not paused:
                waiting_pid.set_result(await session.scalar(select(func.pg_backend_pid())))
            adapter = (
                PausedAcceptance(session)
                if paused
                else SqlAlchemyOwnershipTransferRepository(session)
            )
            return await OwnershipTransferService(adapter).resolve(
                c.server_id, c.peer, proposal_id, "accepted"
            )

    first = asyncio.create_task(departure(True) if winner == "departure" else acceptance(True))
    second = None
    try:
        await asyncio.wait_for(staged.wait(), timeout=5)
        second = asyncio.create_task(
            acceptance(False) if winner == "departure" else departure(False)
        )
        await _wait_until_blocked(factory, waiting_pid)
        release.set()
        results = await asyncio.wait_for(
            asyncio.gather(first, second, return_exceptions=True), timeout=10
        )
    finally:
        release.set()
        await asyncio.gather(*[t for t in (first, second) if t is not None], return_exceptions=True)
    assert results[0] is None or not isinstance(results[0], BaseException)
    async with factory() as session:
        transfer = await session.get(OwnershipTransfer, proposal_id)
        server = await session.get(Server, c.server_id)
        membership = await session.get(Membership, c.memberships[c.peer])
        if winner == "departure":
            assert isinstance(results[1], OwnershipTransferNotActionableError)
            assert transfer.status == "cancelled" and membership is None
        else:
            assert isinstance(results[1], OwnerCannotLeaveError)
            assert transfer.status == "accepted" and membership is not None
            assert server.owner_membership_id == membership.id
        assert server.access_version == 2


@pytest.mark.parametrize("winner", ["departure", "redemption"])
async def test_departure_and_redemption_recheck_membership_after_real_lock_wait(
    invitation_client, invitation_community, runtime_engine, winner
):
    c, client = invitation_community, invitation_client
    factory = create_session_factory(runtime_engine)
    _, token = await create_invitation(client, c)
    acquired, release = asyncio.Event(), asyncio.Event()
    waiting_pid = asyncio.get_running_loop().create_future()
    old_id = c.memberships[c.peer]
    original_departure = SqlAlchemyMembershipRepository.lock_server
    original_redemption = SqlAlchemyInvitationRepository.lock_server

    async def controlled_lock(adapter, server_id, operation, original):
        if operation != winner:
            waiting_pid.set_result(await adapter._session.scalar(select(func.pg_backend_pid())))
        locked = await original(adapter, server_id)
        if operation == winner:
            acquired.set()
            await release.wait()
        return locked

    async def departure_lock(adapter, server_id):
        return await controlled_lock(adapter, server_id, "departure", original_departure)

    async def redemption_lock(adapter, server_id):
        return await controlled_lock(adapter, server_id, "redemption", original_redemption)

    async def departure():
        return await client.delete(path(c, old_id), headers=identity(c.peer))

    async def redemption():
        return await redeem(client, c.peer, token)

    with (
        patch.object(SqlAlchemyMembershipRepository, "lock_server", departure_lock),
        patch.object(SqlAlchemyInvitationRepository, "lock_server", redemption_lock),
    ):
        first = asyncio.create_task(departure() if winner == "departure" else redemption())
        second = None
        try:
            await asyncio.wait_for(acquired.wait(), timeout=5)
            second = asyncio.create_task(redemption() if winner == "departure" else departure())
            await _wait_until_blocked(factory, waiting_pid)
            release.set()
            results = await asyncio.wait_for(asyncio.gather(first, second), timeout=10)
        finally:
            release.set()
            await asyncio.gather(
                *[t for t in (first, second) if t is not None], return_exceptions=True
            )
    joined = results[1] if winner == "departure" else results[0]
    departure_result = results[0] if winner == "departure" else results[1]
    assert departure_result.status_code == 204
    version, members, events = await state(factory, c)
    if winner == "departure":
        new_id = UUID(joined.json()["membership_id"])
        assert joined.status_code == 201 and new_id != old_id and new_id in members
        assert version == 3 and len(events) == 2
    else:
        assert joined.status_code == 200 and joined.json()["membership_id"] == str(old_id)
        assert old_id not in members and version == 2 and len(events) == 1
