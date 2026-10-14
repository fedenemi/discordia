"""Verify ownership transfer audit, roles, versions and races in PostgreSQL."""

import asyncio
from datetime import datetime
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from sqlalchemy import delete, func, select, update

from app.db.session import create_session_factory
from app.modules.community.models import (
    Channel,
    CommunityOutbox,
    Membership,
    MembershipRole,
    OwnershipTransfer,
    Role,
    RolePermission,
    Server,
)

pytestmark = pytest.mark.integration


def identity(user_id):
    return {"X-Discordia-User-Id": str(user_id)}


def base_path(community):
    return f"/api/v1/servers/{community.server_id}/ownership-transfers"


async def propose(client, community, target_user=None):
    target_user = target_user or community.member
    return await client.post(
        base_path(community),
        headers=identity(community.owner),
        json={"target_membership_id": str(community.memberships[target_user])},
    )


async def resolve(client, community, transfer_id, decision, actor=None):
    return await client.put(
        f"{base_path(community)}/{transfer_id}",
        headers=identity(actor or community.member),
        json={"decision": decision},
    )


@pytest_asyncio.fixture
async def ownership_community(runtime_engine, role_community):
    """Give both participants distinguishable explicit roles around the base role."""
    c = role_community
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        outgoing = Role(server_id=c.server_id, name="Outgoing owner power", hierarchy_position=30)
        recipient = Role(server_id=c.server_id, name="Recipient role", hierarchy_position=31)
        session.add_all([outgoing, recipient])
        await session.flush([outgoing, recipient])
        session.add_all(
            [
                RolePermission(role_id=outgoing.id, permission="manage_roles"),
                RolePermission(role_id=recipient.id, permission="manage_channels"),
                MembershipRole(
                    server_id=c.server_id,
                    membership_id=c.memberships[c.owner],
                    role_id=outgoing.id,
                ),
                MembershipRole(
                    server_id=c.server_id,
                    membership_id=c.memberships[c.member],
                    role_id=recipient.id,
                ),
            ]
        )
    return SimpleNamespace(
        **vars(c),
        outgoing_role_id=outgoing.id,
        recipient_role_id=recipient.id,
    )


async def snapshot(engine, community):
    async with create_session_factory(engine)() as session:
        server = await session.get(Server, community.server_id)
        transfers = (
            await session.scalars(
                select(OwnershipTransfer)
                .where(OwnershipTransfer.server_id == community.server_id)
                .order_by(OwnershipTransfer.created_at, OwnershipTransfer.id)
            )
        ).all()
        assignments = (
            await session.execute(
                select(MembershipRole.membership_id, MembershipRole.role_id)
                .where(MembershipRole.server_id == community.server_id)
                .order_by(MembershipRole.membership_id, MembershipRole.role_id)
            )
        ).all()
        events = (
            await session.scalars(
                select(CommunityOutbox).where(
                    CommunityOutbox.server_id == community.server_id,
                    CommunityOutbox.event_type == "servers.permissions_changed.v1",
                )
            )
        ).all()
        return SimpleNamespace(
            owner_membership_id=server.owner_membership_id,
            access_version=server.access_version,
            transfers=transfers,
            assignments=set(assignments),
            events=events,
        )


async def test_proposal_is_audited_visible_only_to_participants_and_rejects_without_side_effects(
    invitation_client,
    ownership_community,
    runtime_engine,
) -> None:
    c = ownership_community
    before = await snapshot(runtime_engine, c)

    created = await propose(invitation_client, c)
    replay = await propose(invitation_client, c)

    assert [created.status_code, replay.status_code] == [201, 200]
    assert created.json() == replay.json()
    transfer = created.json()
    assert transfer["from_user_id"] == str(c.owner)
    assert transfer["to_user_id"] == str(c.member)
    assert transfer["target_membership_id"] == str(c.memberships[c.member])
    assert transfer["status"] == "pending" and transfer["resolved_at"] is None
    for participant in (c.owner, c.member):
        visible = await invitation_client.get(
            f"{base_path(c)}/pending", headers=identity(participant)
        )
        assert visible.status_code == 200 and visible.json() == transfer
        assert visible.headers["Cache-Control"] == "no-store"
    for third_party in (c.channel_manager, c.outsider):
        hidden = await invitation_client.get(
            f"{base_path(c)}/pending", headers=identity(third_party)
        )
        assert hidden.status_code == 404
        assert hidden.json() == {"detail": "Ownership transfer not found"}

    rejected = await resolve(invitation_client, c, transfer["id"], "rejected")
    repeated = await resolve(invitation_client, c, transfer["id"], "rejected")
    opposite = await resolve(invitation_client, c, transfer["id"], "accepted")
    assert rejected.status_code == repeated.status_code == 200
    assert rejected.json() == repeated.json()
    assert rejected.json()["status"] == "rejected"
    assert opposite.status_code == 409
    assert opposite.json() == {"detail": "Ownership transfer already resolved"}

    after = await snapshot(runtime_engine, c)
    assert len(after.transfers) == 1
    assert after.transfers[0].status == "rejected"
    assert after.transfers[0].resolved_at is not None
    assert after.owner_membership_id == before.owner_membership_id
    assert after.access_version == before.access_version
    assert after.assignments == before.assignments
    assert after.events == before.events == []


async def test_acceptance_changes_owner_once_preserves_recipient_and_demotes_outgoing_owner(
    invitation_client,
    ownership_community,
    runtime_engine,
) -> None:
    c = ownership_community
    before = await snapshot(runtime_engine, c)
    async with create_session_factory(runtime_engine)() as session:
        text_channel_id = await session.scalar(
            select(Channel.id).where(Channel.server_id == c.server_id, Channel.kind == "text")
        )
    decision_body = {
        "user_id": str(c.member),
        "channel_id": str(text_channel_id),
        "permission": "manage_messages",
    }
    before_decision = await invitation_client.post(
        "/internal/v1/channel-access-decisions",
        headers={"X-Test-Selection-Service": "selection-access-test-only"},
        json=decision_body,
    )
    assert before_decision.status_code == 404
    transfer = (await propose(invitation_client, c)).json()

    accepted = await resolve(invitation_client, c, transfer["id"], "accepted")
    replay = await resolve(invitation_client, c, transfer["id"], "accepted")

    assert accepted.status_code == replay.status_code == 200
    assert accepted.json() == replay.json()
    assert accepted.json()["status"] == "accepted"
    after = await snapshot(runtime_engine, c)
    assert after.owner_membership_id == c.memberships[c.member]
    assert after.access_version == before.access_version + 1
    outgoing_roles = {
        role_id
        for membership_id, role_id in after.assignments
        if membership_id == c.memberships[c.owner]
    }
    recipient_roles = {
        role_id
        for membership_id, role_id in after.assignments
        if membership_id == c.memberships[c.member]
    }
    assert outgoing_roles == {c.default_role_id}
    assert c.outgoing_role_id not in outgoing_roles
    assert recipient_roles == {
        role_id
        for membership_id, role_id in before.assignments
        if membership_id == c.memberships[c.member]
    }
    assert c.recipient_role_id in recipient_roles
    assert len(after.events) == 1
    event = after.events[0]
    assert event.access_version == after.access_version
    assert set(event.payload) == {"server_id", "access_version", "actor_id", "changed_at"}
    assert event.payload["server_id"] == str(c.server_id)
    assert event.payload["access_version"] == after.access_version
    assert event.payload["actor_id"] == str(c.member)
    assert datetime.fromisoformat(event.payload["changed_at"]).tzinfo is not None
    for viewer in (c.owner, c.member):
        navigation = await invitation_client.get(
            f"/api/v1/servers/{c.server_id}", headers=identity(viewer)
        )
        assert navigation.status_code == 200
        assert navigation.json()["server"]["owner_membership_id"] == str(c.memberships[c.member])
    new_owner_navigation = await invitation_client.get(
        f"/api/v1/servers/{c.server_id}", headers=identity(c.member)
    )
    assert new_owner_navigation.json()["can_ban_members"] is True
    after_decision = await invitation_client.post(
        "/internal/v1/channel-access-decisions",
        headers={"X-Test-Selection-Service": "selection-access-test-only"},
        json=decision_body,
    )
    assert after_decision.status_code == 200
    assert after_decision.json()["allowed"] is True
    assert after_decision.json()["membership_id"] == str(c.memberships[c.member])


@pytest.mark.parametrize("identical", [True, False])
async def test_concurrent_proposals_leave_one_pending_row(
    invitation_client,
    ownership_community,
    runtime_engine,
    identical,
) -> None:
    c = ownership_community
    targets = [c.member, c.member if identical else c.manager]

    results = await asyncio.wait_for(
        asyncio.gather(*[propose(invitation_client, c, target) for target in targets]),
        timeout=10,
    )

    assert sorted(response.status_code for response in results) == (
        [200, 201] if identical else [201, 409]
    )
    after = await snapshot(runtime_engine, c)
    assert len(after.transfers) == 1 and after.transfers[0].status == "pending"
    assert after.access_version == 1 and not after.events


@pytest.mark.parametrize("decisions", [("accepted", "rejected"), ("accepted", "accepted")])
async def test_concurrent_resolution_has_one_terminal_transition(
    invitation_client,
    ownership_community,
    runtime_engine,
    decisions,
) -> None:
    c = ownership_community
    transfer = (await propose(invitation_client, c)).json()

    results = await asyncio.wait_for(
        asyncio.gather(
            *[resolve(invitation_client, c, transfer["id"], decision) for decision in decisions]
        ),
        timeout=10,
    )

    assert sorted(result.status_code for result in results) == (
        [200, 409] if len(set(decisions)) == 2 else [200, 200]
    )
    after = await snapshot(runtime_engine, c)
    assert len(after.transfers) == 1 and after.transfers[0].status in set(decisions)
    if after.transfers[0].status == "accepted":
        assert after.owner_membership_id == c.memberships[c.member]
        assert after.access_version == 2 and len(after.events) == 1
    else:
        assert after.owner_membership_id == c.memberships[c.owner]
        assert after.access_version == 1 and not after.events


async def test_departed_membership_is_cancelled_and_cannot_accept(
    invitation_client,
    ownership_community,
    runtime_engine,
) -> None:
    c = ownership_community
    transfer = (await propose(invitation_client, c)).json()
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        await session.execute(delete(Membership).where(Membership.id == c.memberships[c.member]))

    response = await resolve(invitation_client, c, transfer["id"], "accepted")

    assert response.status_code == 409
    assert response.json() == {"detail": "Ownership transfer no longer actionable"}
    after = await snapshot(runtime_engine, c)
    assert after.transfers[0].status == "cancelled"
    assert after.transfers[0].resolved_at is not None
    assert after.owner_membership_id == c.memberships[c.owner]
    assert after.access_version == 1 and not after.events


async def test_departure_winning_the_server_lock_cancels_a_waiting_acceptance(
    invitation_client,
    ownership_community,
    runtime_engine,
) -> None:
    c = ownership_community
    transfer = (await propose(invitation_client, c)).json()
    factory = create_session_factory(runtime_engine)
    acceptance = None
    async with factory.begin() as session:
        await session.scalar(select(Server.id).where(Server.id == c.server_id).with_for_update())
        acceptance = asyncio.create_task(resolve(invitation_client, c, transfer["id"], "accepted"))
        await asyncio.sleep(0.05)
        assert acceptance.done() is False
        await session.execute(delete(Membership).where(Membership.id == c.memberships[c.member]))
        await session.execute(
            update(OwnershipTransfer)
            .where(OwnershipTransfer.id == UUID(transfer["id"]))
            .values(status="cancelled", resolved_at=func.now())
        )

    response = await asyncio.wait_for(acceptance, timeout=10)

    assert response.status_code == 409
    assert response.json() == {"detail": "Ownership transfer no longer actionable"}
    after = await snapshot(runtime_engine, c)
    assert after.transfers[0].status == "cancelled"
    assert after.owner_membership_id == c.memberships[c.owner]
    assert after.access_version == 1 and not after.events


async def test_acceptance_and_ban_race_preserve_one_coherent_winner(
    invitation_client,
    ownership_community,
    runtime_engine,
) -> None:
    c = ownership_community
    transfer = (await propose(invitation_client, c)).json()
    ban_body = {"user_id": str(c.member), "request_id": str(uuid4())}

    accepted, banned = await asyncio.wait_for(
        asyncio.gather(
            resolve(invitation_client, c, transfer["id"], "accepted"),
            invitation_client.post(
                f"/api/v1/servers/{c.server_id}/bans",
                headers=identity(c.owner),
                json=ban_body,
            ),
        ),
        timeout=10,
    )

    assert (accepted.status_code, banned.status_code) in {(200, 403), (409, 201)}
    after = await snapshot(runtime_engine, c)
    transfer_row = after.transfers[0]
    if accepted.status_code == 200:
        assert transfer_row.status == "accepted"
        assert after.owner_membership_id == c.memberships[c.member]
        assert after.access_version == 2 and len(after.events) == 1
    else:
        assert transfer_row.status == "cancelled"
        assert after.owner_membership_id == c.memberships[c.owner]
        assert after.access_version == 2
        assert not after.events
