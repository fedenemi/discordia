"""Exercise the real join endpoint against committed PostgreSQL state."""

import asyncio
import base64
import secrets
from datetime import UTC, datetime, timedelta
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select, update

from app.db.session import create_session_factory
from app.modules.community.models import (
    CommunityOutbox,
    Invitation,
    Membership,
    MembershipRole,
    Server,
    ServerBan,
)
from app.modules.community.repository import SqlAlchemyInvitationRepository

pytestmark = pytest.mark.integration
PATH = "/api/v1/servers/invitations/redeem"


def identity(user_id):
    return {"X-Discordia-User-Id": str(user_id)}


async def create_invitation(client, community, *, max_uses=None):
    response = await client.post(
        f"/api/v1/servers/{community.server_id}/invitations",
        headers=identity(community.owner),
        json={"max_uses": max_uses},
    )
    assert response.status_code == 201
    token = parse_qs(urlsplit(response.json()["invite_url"]).fragment)["token"][0]
    return UUID(response.json()["invitation"]["id"]), token


async def redeem(client, user_id, token):
    return await client.post(PATH, headers=identity(user_id), json={"token": token})


async def test_join_grants_default_role_and_retry_reuses_membership_without_a_second_use(
    invitation_client, invitation_community, runtime_engine
):
    community = invitation_community
    invitation_id, token = await create_invitation(invitation_client, community, max_uses=2)
    newcomer = uuid4()

    first = await redeem(invitation_client, newcomer, token)
    repeated = await redeem(invitation_client, newcomer, token)
    assert first.status_code == 201
    assert repeated.status_code == 200
    assert first.headers["Cache-Control"] == "no-store"
    membership_id = UUID(first.json()["membership_id"])
    assert repeated.json()["membership_id"] == str(membership_id)
    assert repeated.json()["joined"] is False
    assert first.json() == {
        "server_id": str(community.server_id),
        "membership_id": str(membership_id),
        "joined": True,
    }
    assert token not in first.text

    async with create_session_factory(runtime_engine)() as session:
        membership = await session.get(Membership, membership_id)
        assert membership.user_id == newcomer
        assignment = await session.get(MembershipRole, (membership_id, community.default_role_id))
        assert assignment.server_id == community.server_id
        assert (await session.get(Invitation, invitation_id)).use_count == 1
        server = await session.get(Server, community.server_id)
        assert server.access_version == 2
        event = await session.scalar(
            select(CommunityOutbox).where(
                CommunityOutbox.server_id == community.server_id,
                CommunityOutbox.event_type == "servers.membership_changed.v1",
                CommunityOutbox.payload["membership_id"].as_string() == str(membership_id),
            )
        )
        assert event.payload["membership_id"] == str(membership_id)
        assert event.payload["present"] is True
        assert event.payload["access_version"] == server.access_version
        assert "token" not in str(event.payload)


async def test_existing_member_does_not_consume_use_or_emit_an_event(
    invitation_client, invitation_community, runtime_engine
):
    community = invitation_community
    invitation_id, token = await create_invitation(invitation_client, community, max_uses=1)
    response = await redeem(invitation_client, community.peer, token)
    assert response.status_code == 200
    assert response.json()["membership_id"] == str(community.memberships[community.peer])
    assert response.json()["joined"] is False
    async with create_session_factory(runtime_engine)() as session:
        assert (await session.get(Invitation, invitation_id)).use_count == 0
        assert (await session.get(Server, community.server_id)).access_version == 1
        assert (
            await session.scalar(
                select(func.count())
                .select_from(CommunityOutbox)
                .where(
                    CommunityOutbox.server_id == community.server_id,
                    CommunityOutbox.payload["membership_id"].as_string()
                    == str(community.memberships[community.peer]),
                )
            )
            == 0
        )


async def test_missing_malformed_expired_revoked_and_exhausted_bearers_share_safe_error(
    invitation_client, invitation_community, runtime_engine
):
    community = invitation_community
    missing = base64.urlsafe_b64encode(secrets.token_bytes(32)).rstrip(b"=").decode()
    expired_id, expired = await create_invitation(invitation_client, community)
    revoked_id, revoked = await create_invitation(invitation_client, community)
    _, exhausted = await create_invitation(invitation_client, community, max_uses=1)
    assert (await redeem(invitation_client, uuid4(), exhausted)).status_code == 201
    async with create_session_factory(runtime_engine)() as session:
        await session.execute(
            update(Invitation)
            .where(Invitation.id == expired_id)
            .values(
                created_at=datetime.now(UTC) - timedelta(hours=2),
                expires_at=datetime.now(UTC) - timedelta(hours=1),
            )
        )
        await session.execute(
            update(Invitation)
            .where(Invitation.id == revoked_id)
            .values(revoked_at=datetime.now(UTC))
        )
        await session.commit()
    for bearer in (missing, "malformed", expired, revoked, exhausted):
        response = await redeem(invitation_client, uuid4(), bearer)
        assert response.status_code == 404
        assert response.json() == {"detail": "Invitation unavailable"}
        assert response.headers["Cache-Control"] == "no-store"
        assert bearer not in response.text


async def test_invalid_request_shape_never_echoes_the_bearer(
    invitation_client, invitation_community
):
    _, token = await create_invitation(invitation_client, invitation_community)
    for body in ({"token": [token]}, {"token": token, "extra": token}):
        response = await invitation_client.post(PATH, headers=identity(uuid4()), json=body)
        assert response.status_code == 404
        assert response.json() == {"detail": "Invitation unavailable"}
        assert response.headers["Cache-Control"] == "no-store"
        assert token not in response.text


async def test_active_ban_rejects_even_an_existing_member(
    invitation_client, invitation_community, runtime_engine
):
    community = invitation_community
    invitation_id, token = await create_invitation(invitation_client, community)
    async with create_session_factory(runtime_engine)() as session:
        session.add(
            ServerBan(
                server_id=community.server_id,
                user_id=community.peer,
                created_by_user_id=community.owner,
                request_id=uuid4(),
            )
        )
        await session.commit()
    response = await redeem(invitation_client, community.peer, token)
    assert response.status_code == 404
    async with create_session_factory(runtime_engine)() as session:
        assert (await session.get(Invitation, invitation_id)).use_count == 0


async def test_failed_event_stage_rolls_back_membership_role_and_use(
    invitation_client, invitation_community, runtime_engine
):
    community = invitation_community
    invitation_id, token = await create_invitation(invitation_client, community)
    newcomer = uuid4()
    with (
        patch.object(
            SqlAlchemyInvitationRepository,
            "record_join_event",
            side_effect=RuntimeError("test failure"),
        ),
        pytest.raises(RuntimeError, match="test failure"),
    ):
        await redeem(invitation_client, newcomer, token)
    async with create_session_factory(runtime_engine)() as session:
        assert (
            await session.scalar(
                select(Membership.id).where(
                    Membership.server_id == community.server_id, Membership.user_id == newcomer
                )
            )
            is None
        )
        assert (await session.get(Invitation, invitation_id)).use_count == 0
        assert (
            await session.scalar(
                select(func.count())
                .select_from(CommunityOutbox)
                .where(
                    CommunityOutbox.server_id == community.server_id,
                    CommunityOutbox.payload["membership_id"].as_string() == str(newcomer),
                )
            )
            == 0
        )


async def test_concurrent_last_use_has_one_join_and_one_safe_rejection(
    invitation_client, invitation_community, runtime_engine
):
    community = invitation_community
    invitation_id, token = await create_invitation(invitation_client, community, max_uses=1)
    users = (uuid4(), uuid4())
    results = await asyncio.wait_for(
        asyncio.gather(*(redeem(invitation_client, user_id, token) for user_id in users)),
        timeout=10,
    )
    assert sorted(result.status_code for result in results) == [201, 404]
    async with create_session_factory(runtime_engine)() as session:
        assert (await session.get(Invitation, invitation_id)).use_count == 1
        assert (
            await session.scalar(
                select(func.count()).select_from(Membership).where(Membership.user_id.in_(users))
            )
            == 1
        )


async def test_concurrent_duplicate_requests_create_one_membership_and_use(
    invitation_client, invitation_community, runtime_engine
):
    community = invitation_community
    invitation_id, token = await create_invitation(invitation_client, community)
    newcomer = uuid4()
    results = await asyncio.wait_for(
        asyncio.gather(*(redeem(invitation_client, newcomer, token) for _ in range(2))),
        timeout=10,
    )
    assert sorted(result.status_code for result in results) == [200, 201]
    assert len({result.json()["membership_id"] for result in results}) == 1
    membership_id = results[0].json()["membership_id"]
    async with create_session_factory(runtime_engine)() as session:
        assert (await session.get(Invitation, invitation_id)).use_count == 1
        assert (
            await session.scalar(
                select(func.count())
                .select_from(CommunityOutbox)
                .where(
                    CommunityOutbox.server_id == community.server_id,
                    CommunityOutbox.payload["membership_id"].as_string() == membership_id,
                )
            )
            == 1
        )


async def test_revoke_committed_before_waiting_join_rejects_the_real_endpoint(
    invitation_client, invitation_community, runtime_engine
):
    community = invitation_community
    invitation_id, token = await create_invitation(invitation_client, community)
    factory = create_session_factory(runtime_engine)
    waiting_pid = asyncio.get_running_loop().create_future()
    original = SqlAlchemyInvitationRepository.find_by_token_hash

    async def observe_candidate(self, token_hash):
        waiting_pid.set_result(await self._session.scalar(select(func.pg_backend_pid())))
        return await original(self, token_hash)

    async with factory() as revoker:
        await revoker.execute(
            select(Server.id).where(Server.id == community.server_id).with_for_update()
        )
        await revoker.execute(
            update(Invitation)
            .where(Invitation.id == invitation_id)
            .values(revoked_at=datetime.now(UTC))
        )
        with patch.object(SqlAlchemyInvitationRepository, "find_by_token_hash", observe_candidate):
            join = asyncio.create_task(redeem(invitation_client, uuid4(), token))
            try:
                pid = await asyncio.wait_for(waiting_pid, timeout=5)
                async with factory() as observer:
                    async with asyncio.timeout(5):
                        while not await observer.scalar(select(func.pg_blocking_pids(pid))):
                            await asyncio.sleep(0.01)
            finally:
                await revoker.commit()
        response = await asyncio.wait_for(join, timeout=5)
    assert response.status_code == 404
    assert response.json() == {"detail": "Invitation unavailable"}


async def test_join_committed_before_waiting_revocation_keeps_the_member(
    invitation_client, invitation_community, runtime_engine
):
    community = invitation_community
    invitation_id, token = await create_invitation(invitation_client, community)
    held, release = asyncio.Event(), asyncio.Event()
    waiting_pid = asyncio.get_running_loop().create_future()
    original_event = SqlAlchemyInvitationRepository.record_join_event
    original_lock = SqlAlchemyInvitationRepository.lock_server

    async def hold_join(self, *args):
        held.set()
        await release.wait()
        return await original_event(self, *args)

    async def observe_revocation(self, server_id):
        if held.is_set():
            waiting_pid.set_result(await self._session.scalar(select(func.pg_backend_pid())))
        return await original_lock(self, server_id)

    factory = create_session_factory(runtime_engine)
    with (
        patch.object(SqlAlchemyInvitationRepository, "record_join_event", hold_join),
        patch.object(SqlAlchemyInvitationRepository, "lock_server", observe_revocation),
    ):
        join = asyncio.create_task(redeem(invitation_client, uuid4(), token))
        try:
            await asyncio.wait_for(held.wait(), timeout=5)
            revocation = asyncio.create_task(
                invitation_client.delete(
                    f"/api/v1/servers/{community.server_id}/invitations/{invitation_id}",
                    headers=identity(community.owner),
                )
            )
            pid = await asyncio.wait_for(waiting_pid, timeout=5)
            async with factory() as observer:
                async with asyncio.timeout(5):
                    while not await observer.scalar(select(func.pg_blocking_pids(pid))):
                        await asyncio.sleep(0.01)
        finally:
            release.set()
        joined, revoked = await asyncio.wait_for(asyncio.gather(join, revocation), timeout=10)
    assert joined.status_code == 201
    assert revoked.status_code == 204
    async with factory() as session:
        assert await session.get(Membership, UUID(joined.json()["membership_id"])) is not None
        invitation = await session.get(Invitation, invitation_id)
        assert invitation.use_count == 1 and invitation.revoked_at is not None
