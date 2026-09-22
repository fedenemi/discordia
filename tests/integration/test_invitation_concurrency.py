"""Exercise the shared revocation/redemption lock contract, not a join endpoint.

The redemption probe is deliberately test-only: the future join workflow also
owns bans, default access and events. These tests prove database ordering and the
shared eligibility rule without claiming that joining has been implemented.
"""

import asyncio
from datetime import UTC, datetime
from uuid import uuid4

import pytest
from sqlalchemy import func, select, update

from app.db.session import create_session_factory
from app.modules.community.invitations import InvitationService
from app.modules.community.models import Invitation, Membership, Server
from app.modules.community.repository import SqlAlchemyInvitationRepository

pytestmark = pytest.mark.integration


async def _redemption_probe(
    factory,
    community,
    invitation_id,
    *,
    locked=None,
    release=None,
    waiting_pid=None,
):
    async with factory() as session:
        repository = SqlAlchemyInvitationRepository(session)
        if waiting_pid is not None:
            waiting_pid.set_result(await session.scalar(select(func.pg_backend_pid())))
        await repository.lock_server(community.server_id)
        invitation = await repository.find_invitation(community.server_id, invitation_id, lock=True)
        if locked is not None:
            locked.set()
            await release.wait()
        if not invitation.is_active(datetime.now(UTC)):
            return False
        session.add(Membership(server_id=community.server_id, user_id=uuid4()))
        await session.execute(
            update(Invitation)
            .where(Invitation.id == invitation_id)
            .values(
                use_count=Invitation.use_count + 1,
            )
        )
        await session.commit()
        return True


async def _wait_until_blocked(factory, waiting_pid):
    """Observe an actual PostgreSQL lock wait before releasing the winning operation."""
    pid = await asyncio.wait_for(waiting_pid, timeout=5)
    async with factory() as observer:
        async with asyncio.timeout(5):
            while not await observer.scalar(select(func.pg_blocking_pids(pid))):
                await asyncio.sleep(0.01)


async def _create(factory, community):
    async with factory() as session:
        result = await InvitationService(
            SqlAlchemyInvitationRepository(session),
            "https://app.example/invite",
        ).create(community.server_id, community.owner, expires_at=None, max_uses=1)
        return result.invitation.id


async def test_two_last_use_contenders_cannot_both_create_membership(
    runtime_engine,
    invitation_community,
):
    factory = create_session_factory(runtime_engine)
    c = invitation_community
    invitation_id = await _create(factory, c)
    results = await asyncio.wait_for(
        asyncio.gather(
            _redemption_probe(factory, c, invitation_id),
            _redemption_probe(factory, c, invitation_id),
        ),
        timeout=10,
    )
    assert sum(results) == 1
    async with factory() as session:
        assert (await session.get(Invitation, invitation_id)).use_count == 1


async def test_committed_revocation_wins_against_a_waiting_redemption(
    runtime_engine,
    invitation_community,
):
    factory = create_session_factory(runtime_engine)
    c = invitation_community
    invitation_id = await _create(factory, c)
    staged, release = asyncio.Event(), asyncio.Event()
    waiting_pid = asyncio.get_running_loop().create_future()

    class PausedRevocation(SqlAlchemyInvitationRepository):
        async def revoke(self, invitation_id, revoked_at):
            await super().revoke(invitation_id, revoked_at)
            staged.set()
            await release.wait()

    async def revoke():
        async with factory() as session:
            await InvitationService(PausedRevocation(session), None).revoke(
                c.server_id,
                c.owner,
                invitation_id,
            )

    revocation = asyncio.create_task(revoke())
    try:
        await asyncio.wait_for(staged.wait(), timeout=5)
        redemption = asyncio.create_task(
            _redemption_probe(factory, c, invitation_id, waiting_pid=waiting_pid)
        )
        await _wait_until_blocked(factory, waiting_pid)
        release.set()
        _, joined = await asyncio.wait_for(asyncio.gather(revocation, redemption), timeout=10)
    finally:
        release.set()
        await asyncio.gather(revocation, return_exceptions=True)
    assert joined is False
    async with factory() as session:
        row = await session.get(Invitation, invitation_id)
        assert row.revoked_at is not None and row.use_count == 0
        assert (
            await session.scalar(
                select(func.count())
                .select_from(Membership)
                .where(
                    Membership.server_id == c.server_id,
                )
            )
            == 5
        )


async def test_join_ordered_first_remains_a_member_after_revocation(
    runtime_engine,
    invitation_community,
):
    factory = create_session_factory(runtime_engine)
    c = invitation_community
    invitation_id = await _create(factory, c)
    locked, release = asyncio.Event(), asyncio.Event()
    waiting_pid = asyncio.get_running_loop().create_future()
    redemption = asyncio.create_task(
        _redemption_probe(
            factory,
            c,
            invitation_id,
            locked=locked,
            release=release,
        )
    )

    async def revoke():
        async with factory() as session:
            waiting_pid.set_result(await session.scalar(select(func.pg_backend_pid())))
            await InvitationService(SqlAlchemyInvitationRepository(session), None).revoke(
                c.server_id,
                c.owner,
                invitation_id,
            )

    try:
        await asyncio.wait_for(locked.wait(), timeout=5)
        revocation = asyncio.create_task(revoke())
        await _wait_until_blocked(factory, waiting_pid)
        release.set()
        joined, _ = await asyncio.wait_for(asyncio.gather(redemption, revocation), timeout=10)
    finally:
        release.set()
        await asyncio.gather(redemption, return_exceptions=True)
    assert joined is True
    async with factory() as session:
        row = await session.get(Invitation, invitation_id)
        assert row.revoked_at is not None and row.use_count == 1
        assert (
            await session.scalar(
                select(func.count())
                .select_from(Membership)
                .where(
                    Membership.server_id == c.server_id,
                )
            )
            == 6
        )


async def test_authority_is_rechecked_after_waiting_for_the_server_lock(
    runtime_engine,
    invitation_community,
):
    from app.modules.community.invitations import InvitationUnavailableError
    from app.modules.community.models import RolePermission

    factory = create_session_factory(runtime_engine)
    c = invitation_community
    waiting_pid = asyncio.get_running_loop().create_future()

    async def create():
        async with factory() as session:
            waiting_pid.set_result(await session.scalar(select(func.pg_backend_pid())))
            return await InvitationService(
                SqlAlchemyInvitationRepository(session),
                "https://app.example/invite",
            ).create(c.server_id, c.inviter, expires_at=None, max_uses=1)

    async with factory.begin() as session:
        await session.scalar(select(Server.id).where(Server.id == c.server_id).with_for_update())
        await session.execute(
            update(RolePermission)
            .where(
                RolePermission.role_id == c.default_role_id,
                RolePermission.permission == "create_invites",
            )
            .values(permission="manage_channels")
        )
        contender = asyncio.create_task(create())
        await _wait_until_blocked(factory, waiting_pid)
    with pytest.raises(InvitationUnavailableError):
        await asyncio.wait_for(contender, timeout=10)
