"""Verify owner deletion against real membership, receipts and server row fences."""

import asyncio
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy import delete, func, select

from app.db.session import create_session_factory
from app.modules.community.administration import AdministrativeActor
from app.modules.community.models import (
    CommunityOutbox,
    Membership,
    MembershipRole,
    Server,
    ServerDeletion,
)
from app.modules.community.ownership_transfer_repository import (
    SqlAlchemyOwnershipTransferRepository,
)
from app.modules.community.ownership_transfers import (
    OwnershipTransferNotFoundError,
    OwnershipTransferService,
)
from app.modules.community.repository import lock_server_for_member
from app.modules.community.server_deletion import (
    delete_server,
    delete_server_as_owner,
    get_server_deletion,
)
from app.modules.community.server_deletion_repository import (
    SqlAlchemyServerDeletionRepository,
    record_server_purge_acknowledgement,
)

pytestmark = pytest.mark.integration


def identity(user_id, staff=False):
    return {"X-Discordia-User-Id": str(user_id), "X-Discordia-Is-Staff": str(staff).lower()}


def path(c):
    return f"/api/v1/servers/{c.server_id}/deletion"


@pytest.mark.parametrize(
    "actor,expected", [("administrator", 403), ("manager", 403), ("member", 403), ("outsider", 404)]
)
async def test_real_role_grants_never_replace_current_ownership(
    invitation_client, role_community, actor, expected
):
    c = role_community
    response = await invitation_client.post(
        path(c), headers=identity(getattr(c, actor), True), json={"confirm_server_name": "wrong"}
    )
    assert response.status_code == expected
    assert response.json() == {
        "detail": "Current owner required" if expected == 403 else "Server not found"
    }
    assert response.headers["cache-control"] == "no-store"


async def test_zero_grant_owner_recovery_and_terminal_privacy(
    invitation_client, role_community, runtime_engine
):
    c = role_community
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        await session.execute(
            delete(MembershipRole).where(MembershipRole.membership_id == c.memberships[c.owner])
        )
        server = await session.get(Server, c.server_id)
        server.access_version = 9007199254740992
    response = await invitation_client.post(
        path(c), headers=identity(c.owner), json={"confirm_server_name": " Role study group "}
    )
    assert response.status_code == 202
    operation = response.json()
    assert operation["access_version"] == "9007199254740993"
    assert operation["status"] == "pending"
    assert (await invitation_client.get(path(c), headers=identity(c.owner))).json() == operation
    assert (
        await invitation_client.get(path(c), headers=identity(c.outsider, True))
    ).json() == operation
    for actor in (c.member, c.administrator, c.outsider):
        for method in ("GET", "POST"):
            result = await invitation_client.request(
                method,
                path(c),
                headers=identity(actor),
                **({"json": {"confirm_server_name": "wrong"}} if method == "POST" else {}),
            )
            assert result.status_code == 404
            assert result.json() == {"detail": "Server deletion not found"}
    async with factory() as session:
        assert (
            await session.scalar(
                select(func.count())
                .select_from(Membership)
                .where(Membership.server_id == c.server_id)
            )
            == 0
        )
        retained = await session.get(ServerDeletion, c.server_id)
        assert retained.requested_by_user_id == c.owner
        event = await session.get(CommunityOutbox, UUID(operation["deletion_event_id"]))
        assert event.payload["access_version"] == 9007199254740993


async def test_suspended_owner_denied_but_staff_command_still_accepts(
    invitation_client, role_community
):
    c = role_community
    result = await invitation_client.post(
        f"/api/v1/servers/{c.server_id}/suspension",
        headers=identity(c.outsider, True),
        json={"reason": "Review"},
    )
    assert result.status_code == 200
    denied = await invitation_client.post(
        path(c), headers=identity(c.owner), json={"confirm_server_name": "Role study group"}
    )
    assert denied.status_code == 404
    accepted = await invitation_client.request(
        "DELETE",
        f"/api/v1/servers/{c.server_id}",
        headers=identity(c.outsider, True),
        json={"confirm_server_name": "Role study group"},
    )
    assert accepted.status_code == 202
    assert isinstance(accepted.json()["access_version"], int)
    assert (
        await invitation_client.post(
            path(c), headers=identity(c.owner), json={"confirm_server_name": "Role study group"}
        )
    ).status_code == 404
    replay = await invitation_client.post(
        path(c), headers=identity(c.outsider), json={"confirm_server_name": "Role study group"}
    )
    assert replay.status_code == 202
    assert replay.json()["deletion_event_id"] == accepted.json()["deletion_event_id"]


class WaitingRepository(SqlAlchemyServerDeletionRepository):
    """Signal lock entry at the real adapter without adding production test hooks."""

    def __init__(self, session, entered):
        super().__init__(session)
        self.entered = entered

    async def lock_active_server(self, server_id):
        self.entered.set()
        return await super().lock_active_server(server_id)


async def waiting_command(factory, c, actor, staff, entered):
    async with factory() as session:
        repo = WaitingRepository(session, entered)
        if staff:
            return await delete_server(
                repo, AdministrativeActor(actor, True), c.server_id, "Role study group"
            )
        return await delete_server_as_owner(repo, actor, c.server_id, "Role study group")


@pytest.mark.parametrize("winner", ["owner", "staff"])
async def test_owner_staff_race_keeps_one_operation_and_winner_privacy(
    runtime_engine, role_community, winner
):
    c = role_community
    factory = create_session_factory(runtime_engine)
    entered = asyncio.Event()
    async with factory() as session:
        repo = SqlAlchemyServerDeletionRepository(session)
        await repo.lock_active_server(c.server_id)
        task = asyncio.create_task(
            waiting_command(
                factory, c, c.outsider if winner == "owner" else c.owner, winner == "owner", entered
            )
        )
        try:
            await asyncio.wait_for(entered.wait(), 5)
            done, _ = await asyncio.wait({task}, timeout=0.1)
            assert not done
            if winner == "owner":
                accepted = await delete_server_as_owner(
                    repo, c.owner, c.server_id, "Role study group"
                )
                other = await asyncio.wait_for(task, 5)
                assert other.deletion_event_id == accepted.deletion_event_id
            else:
                accepted = await delete_server(
                    repo, AdministrativeActor(c.outsider, True), c.server_id, "Role study group"
                )
                with pytest.raises(HTTPException) as error:
                    await asyncio.wait_for(task, 5)
                assert error.value.detail == "Server deletion not found"
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
    async with factory() as session:
        events = (
            await session.scalars(
                select(CommunityOutbox).where(CommunityOutbox.server_id == c.server_id)
            )
        ).all()
        assert len(events) == 1 and events[0].id == accepted.deletion_event_id


async def test_concurrent_owner_duplicates_commit_one_uuid(invitation_client, role_community):
    c = role_community
    results = await asyncio.wait_for(
        asyncio.gather(
            *[
                invitation_client.post(
                    path(c),
                    headers=identity(c.owner),
                    json={"confirm_server_name": "Role study group"},
                )
                for _ in range(2)
            ]
        ),
        10,
    )
    assert [response.status_code for response in results] == [202, 202]
    assert results[0].json() == results[1].json()


async def test_deletion_winner_fences_a_later_rename(runtime_engine, role_community):
    c = role_community
    factory = create_session_factory(runtime_engine)
    async with factory() as session:
        await delete_server_as_owner(
            SqlAlchemyServerDeletionRepository(session), c.owner, c.server_id, "Role study group"
        )
    async with factory() as session:
        assert await lock_server_for_member(session, c.owner, c.server_id) is None
        server = await session.get(Server, c.server_id)
        assert server.name == "Role study group" and server.deleted_at is not None


@pytest.mark.parametrize("change", ["rename", "transfer"])
async def test_waiting_owner_rechecks_name_and_transfer_winner(
    runtime_engine, role_community, change
):
    c = role_community
    factory = create_session_factory(runtime_engine)
    if change == "transfer":
        async with factory() as session:
            transfer, _ = await OwnershipTransferService(
                SqlAlchemyOwnershipTransferRepository(session)
            ).propose(c.server_id, c.owner, c.memberships[c.member])
    entered = asyncio.Event()
    async with factory() as session:
        server = await SqlAlchemyServerDeletionRepository(session).lock_active_server(c.server_id)
        task = asyncio.create_task(waiting_command(factory, c, c.owner, False, entered))
        try:
            await asyncio.wait_for(entered.wait(), 5)
            done, _ = await asyncio.wait({task}, timeout=0.1)
            assert not done
            if change == "rename":
                server.name = "Renamed group"
                await session.commit()
            else:
                await OwnershipTransferService(
                    SqlAlchemyOwnershipTransferRepository(session)
                ).resolve(c.server_id, c.member, transfer.id, "accepted")
            with pytest.raises(HTTPException) as error:
                await asyncio.wait_for(task, 5)
            assert error.value.status_code == (409 if change == "rename" else 403)
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
    async with factory() as session:
        assert await session.get(ServerDeletion, c.server_id) is None


async def test_deletion_winner_prevents_pending_transfer_acceptance(runtime_engine, role_community):
    c = role_community
    factory = create_session_factory(runtime_engine)
    async with factory() as session:
        transfer, _ = await OwnershipTransferService(
            SqlAlchemyOwnershipTransferRepository(session)
        ).propose(c.server_id, c.owner, c.memberships[c.member])
    entered = asyncio.Event()

    class WaitingTransferRepository(SqlAlchemyOwnershipTransferRepository):
        async def lock_server(self, server_id):
            entered.set()
            return await super().lock_server(server_id)

    async def accept():
        async with factory() as session:
            return await OwnershipTransferService(WaitingTransferRepository(session)).resolve(
                c.server_id, c.member, transfer.id, "accepted"
            )

    async with factory() as session:
        repo = SqlAlchemyServerDeletionRepository(session)
        await repo.lock_active_server(c.server_id)
        task = asyncio.create_task(accept())
        try:
            await asyncio.wait_for(entered.wait(), 5)
            done, _ = await asyncio.wait({task}, timeout=0.1)
            assert not done
            await delete_server_as_owner(repo, c.owner, c.server_id, "Role study group")
            with pytest.raises(OwnershipTransferNotFoundError):
                await asyncio.wait_for(task, 5)
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)


@pytest.mark.parametrize("first", ["communications", "notifications"])
async def test_both_receipt_orders_recovery_and_completed_replay(
    runtime_engine, role_community, first
):
    c = role_community
    factory = create_session_factory(runtime_engine)
    async with factory() as session:
        accepted = await delete_server_as_owner(
            SqlAlchemyServerDeletionRepository(session), c.owner, c.server_id, "Role study group"
        )
    async with factory.begin() as session:
        with pytest.raises(ValueError):
            await record_server_purge_acknowledgement(session, c.server_id, uuid4(), first)
        await record_server_purge_acknowledgement(
            session, c.server_id, accepted.deletion_event_id, first
        )
    async with factory() as session:
        pending = await get_server_deletion(
            SqlAlchemyServerDeletionRepository(session),
            AdministrativeActor(c.owner, False),
            c.server_id,
        )
        assert pending.status == "pending" and pending.completed_at is None
    second = "notifications" if first == "communications" else "communications"
    async with factory.begin() as session:
        deletion = await record_server_purge_acknowledgement(
            session, c.server_id, accepted.deletion_event_id, second
        )
        completed_at = deletion.completed_at
        first_at = getattr(deletion, f"{first}_acknowledged_at")
    async with factory.begin() as session:
        deletion = await record_server_purge_acknowledgement(
            session, c.server_id, accepted.deletion_event_id, first
        )
        assert deletion.completed_at == completed_at
        assert getattr(deletion, f"{first}_acknowledged_at") == first_at
    async with factory() as session:
        replay = await delete_server_as_owner(
            SqlAlchemyServerDeletionRepository(session), c.owner, c.server_id, "Role study group"
        )
        assert replay.status == "completed" and replay.completed_at == completed_at
        assert replay.deletion_event_id == accepted.deletion_event_id
        assert (
            await session.scalar(
                select(func.count())
                .select_from(CommunityOutbox)
                .where(CommunityOutbox.server_id == c.server_id)
            )
            == 1
        )
