"""Invitation API and persistence behavior against isolated PostgreSQL."""

import base64
import hashlib
from datetime import UTC, datetime, timedelta
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit
from uuid import UUID, uuid4

import pytest
from sqlalchemy import delete, func, select, update

from app.db.session import create_session_factory
from app.modules.community.invitations import InvitationService
from app.modules.community.models import Invitation, Membership, RolePermission, Server
from app.modules.community.repository import SqlAlchemyInvitationRepository

pytestmark = pytest.mark.integration


def path(community):
    return f"/api/v1/servers/{community.server_id}/invitations"


def identity(user_id):
    return {"X-Discordia-User-Id": str(user_id)}


async def create(client, community, user_id, **options):
    response = await client.post(path(community), headers=identity(user_id), json=options)
    assert response.status_code == 201
    assert response.headers["Cache-Control"] == "no-store"
    return response.json()


async def test_creation_storage_and_listing_never_reveal_reusable_database_credentials(
    invitation_client,
    invitation_community,
    runtime_engine,
):
    community = invitation_community
    first = await create(invitation_client, community, community.inviter)
    expiry = datetime.now(UTC) + timedelta(hours=1)
    second = await create(
        invitation_client,
        community,
        community.inviter,
        expires_at=expiry.isoformat(),
        max_uses=2,
    )
    assert first["invitation"]["max_uses"] is None
    assert first["invitation"]["expires_at"] is None
    assert first["invite_url"] != second["invite_url"]
    token = parse_qs(urlsplit(first["invite_url"]).fragment)["token"][0]
    raw = base64.urlsafe_b64decode(token + "=")
    async with create_session_factory(runtime_engine)() as session:
        row = await session.get(Invitation, UUID(first["invitation"]["id"]))
        assert row.token_hash == hashlib.sha256(raw).digest()
        assert len(row.token_hash) == 32
    response = await invitation_client.get(path(community), headers=identity(community.inviter))
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "no-store"
    assert len(response.json()["invitations"]) == 2
    assert token not in response.text
    assert "invite_url" not in response.text and "token_hash" not in response.text
    assert response.json()["next_cursor"] is None


@pytest.mark.parametrize("actor", ["owner", "administrator", "inviter"])
async def test_current_owner_admin_and_inviter_can_create(
    invitation_client, invitation_community, actor
):
    await create(invitation_client, invitation_community, getattr(invitation_community, actor))


async def test_permissions_scope_listing_revocation_and_global_staff(
    invitation_client,
    invitation_community,
):
    c = invitation_community
    mine = await create(invitation_client, c, c.inviter)
    theirs = await create(invitation_client, c, c.peer)
    for user, expected in [(c.inviter, 1), (c.owner, 2), (c.administrator, 2)]:
        response = await invitation_client.get(path(c), headers=identity(user))
        assert len(response.json()["invitations"]) == expected
    for user in [c.unprivileged, uuid4()]:
        headers = {**identity(user), "X-Discordia-Is-Staff": "true"}
        assert (await invitation_client.post(path(c), headers=headers, json={})).status_code == 404
        assert (await invitation_client.get(path(c), headers=headers)).status_code == 404
    forbidden = await invitation_client.delete(
        f"{path(c)}/{theirs['invitation']['id']}",
        headers=identity(c.inviter),
    )
    assert forbidden.status_code == 404
    assert forbidden.json() == {"detail": "Invitation unavailable"}
    assert forbidden.headers["Cache-Control"] == "no-store"
    own = await invitation_client.delete(
        f"{path(c)}/{mine['invitation']['id']}",
        headers=identity(c.inviter),
    )
    assert own.status_code == 204
    assert (
        await invitation_client.delete(
            f"{path(c)}/{theirs['invitation']['id']}",
            headers=identity(c.administrator),
        )
    ).status_code == 204


async def test_revocation_is_idempotent_retains_metadata_and_changes_active_listing(
    invitation_client,
    invitation_community,
    runtime_engine,
):
    c = invitation_community
    created = await create(invitation_client, c, c.inviter)
    invitation_id = UUID(created["invitation"]["id"])
    endpoint = f"{path(c)}/{invitation_id}"
    timestamps = []
    for _ in range(2):
        response = await invitation_client.delete(endpoint, headers=identity(c.owner))
        assert response.status_code == 204 and response.content == b""
        assert response.headers["Cache-Control"] == "no-store"
        async with create_session_factory(runtime_engine)() as session:
            row = await session.get(Invitation, invitation_id)
            timestamps.append(row.revoked_at)
            assert row.use_count == 0
    assert timestamps[0] is not None and timestamps[0] == timestamps[1]
    response = await invitation_client.get(path(c), headers=identity(c.owner))
    assert response.json() == {"invitations": [], "next_cursor": None}


async def test_foreign_server_and_cursor_do_not_reveal_invitation(
    fixture_community_cleanup,
    invitation_client,
    invitation_community,
    runtime_engine,
):
    c = invitation_community
    created = await create(invitation_client, c, c.inviter)
    invitation_id = created["invitation"]["id"]
    other_server = await invitation_client.post(
        "/api/v1/servers",
        headers=identity(c.owner),
        json={"name": "Another owned server", "request_id": str(uuid4())},
    )
    assert other_server.status_code == 201
    other_id = other_server.json()["server"]["id"]
    fixture_community_cleanup.add(UUID(other_id))
    cross_server = await invitation_client.delete(
        f"/api/v1/servers/{other_id}/invitations/{invitation_id}",
        headers=identity(c.owner),
    )
    assert cross_server.status_code == 404
    response = await invitation_client.delete(
        f"/api/v1/servers/{uuid4()}/invitations/{invitation_id}",
        headers=identity(c.owner),
    )
    assert response.status_code == 404
    response = await invitation_client.get(
        path(c),
        params={"cursor": invitation_id},
        headers=identity(c.peer),
    )
    assert response.status_code == 404
    response = await invitation_client.delete(f"{path(c)}/{uuid4()}", headers=identity(c.owner))
    assert response.status_code == 404
    async with create_session_factory(runtime_engine)() as session:
        assert (await session.get(Invitation, UUID(invitation_id))).revoked_at is None


async def test_live_permission_and_membership_changes_revoke_management_authority(
    invitation_client,
    invitation_community,
    runtime_engine,
):
    c = invitation_community
    created = await create(invitation_client, c, c.inviter)
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        await session.execute(
            delete(RolePermission).where(
                RolePermission.role_id == c.default_role_id,
                RolePermission.permission == "create_invites",
            )
        )
    for method, endpoint, kwargs in [
        ("GET", path(c), {}),
        ("POST", path(c), {"json": {}}),
        ("DELETE", f"{path(c)}/{created['invitation']['id']}", {}),
    ]:
        response = await invitation_client.request(
            method,
            endpoint,
            headers=identity(c.inviter),
            **kwargs,
        )
        assert response.status_code == 404
    # Ownership continues to authorize without the default role's invite permission.
    await create(invitation_client, c, c.owner)
    async with factory.begin() as session:
        await session.execute(delete(Membership).where(Membership.id == c.memberships[c.inviter]))
    response = await invitation_client.get(path(c), headers=identity(c.inviter))
    assert response.status_code == 404


async def test_owner_authority_uses_current_membership_not_creator_identity(
    invitation_client,
    invitation_community,
    runtime_engine,
):
    c = invitation_community
    peer_link = await create(invitation_client, c, c.peer)
    async with create_session_factory(runtime_engine).begin() as session:
        await session.execute(
            update(Server)
            .where(Server.id == c.server_id)
            .values(
                owner_membership_id=c.memberships[c.unprivileged],
            )
        )
    endpoint = f"{path(c)}/{peer_link['invitation']['id']}"
    assert (await invitation_client.delete(endpoint, headers=identity(c.owner))).status_code == 404
    assert (
        await invitation_client.delete(
            endpoint,
            headers=identity(c.unprivileged),
        )
    ).status_code == 204


@pytest.mark.parametrize(
    "body",
    [
        {"max_uses": 0},
        {"max_uses": -1},
        {"max_uses": True},
        {"max_uses": "3"},
        {"max_uses": 1.5},
        {"max_uses": 2_147_483_648},
        {"expires_at": "2026-09-22T12:00:00"},
        {"expires_at": "2000-01-01T00:00:00Z"},
        {"created_by_user_id": str(uuid4())},
    ],
)
async def test_invalid_options_never_create_rows(invitation_client, invitation_community, body):
    c = invitation_community
    response = await invitation_client.post(path(c), headers=identity(c.owner), json=body)
    assert response.status_code == 422
    response = await invitation_client.get(path(c), headers=identity(c.owner))
    assert response.json()["invitations"] == []


@pytest.mark.parametrize("query", [{"limit": 0}, {"limit": 101}, {"cursor": "bad"}, {"extra": "x"}])
async def test_invalid_page_queries_are_rejected(invitation_client, invitation_community, query):
    c = invitation_community
    response = await invitation_client.get(path(c), headers=identity(c.owner), params=query)
    assert response.status_code == 422


async def test_direct_forged_identity_cannot_bypass_configured_gateway_guard(
    invitation_client,
    invitation_community,
):
    c = invitation_community
    response = await invitation_client.post(
        path(c),
        json={},
        headers={
            **identity(c.owner),
            "X-Discordia-Gateway-Authorization": "forged",
        },
    )
    assert response.status_code == 401
    assert response.json()["code"] == "invalid_gateway"


async def test_pagination_filters_inactive_rows_and_survives_revoked_anchor(
    invitation_community,
    runtime_engine,
):
    c = invitation_community
    now = datetime.now(UTC)
    factory = create_session_factory(runtime_engine)
    created = []
    for _ in range(6):
        async with factory() as session:
            service = InvitationService(
                SqlAlchemyInvitationRepository(session),
                "https://app.example/invite",
                clock=lambda: now,
            )
            result = await service.create(c.server_id, c.inviter, expires_at=None, max_uses=1)
            created.append(result.invitation.id)
    created.sort()
    async with factory.begin() as session:
        await session.execute(
            update(Invitation).where(Invitation.id == created[1]).values(use_count=1)
        )
        await session.execute(
            update(Invitation)
            .where(Invitation.id == created[2])
            .values(
                expires_at=now + timedelta(seconds=1),
            )
        )
    async with factory() as session:
        service = InvitationService(
            SqlAlchemyInvitationRepository(session),
            None,
            clock=lambda: now + timedelta(seconds=1),
        )
        first = await service.list_active(c.server_id, c.inviter, limit=2, cursor=None)
    assert [row.id for row in first.invitations] == [created[0], created[3]]
    assert first.next_cursor == created[3]
    async with factory() as session:
        await InvitationService(SqlAlchemyInvitationRepository(session), None).revoke(
            c.server_id,
            c.inviter,
            first.next_cursor,
        )
    async with factory() as session:
        service = InvitationService(
            SqlAlchemyInvitationRepository(session),
            None,
            clock=lambda: now + timedelta(seconds=1),
        )
        second = await service.list_active(
            c.server_id, c.inviter, limit=2, cursor=first.next_cursor
        )
    assert [row.id for row in second.invitations] == created[4:]
    assert second.next_cursor is None


@pytest.mark.parametrize("operation", ["create", "revoke"])
async def test_commit_failure_rolls_back_without_publishing_success(
    invitation_community,
    runtime_engine,
    operation,
):
    c = invitation_community
    factory = create_session_factory(runtime_engine)
    async with factory() as session:
        service = InvitationService(
            SqlAlchemyInvitationRepository(session), "https://app.example/invite"
        )
        created = await service.create(c.server_id, c.owner, expires_at=None, max_uses=None)
    async with factory() as session:
        service = InvitationService(
            SqlAlchemyInvitationRepository(session), "https://app.example/invite"
        )
        with (
            patch.object(session, "commit", side_effect=RuntimeError("database commit failed")),
            pytest.raises(RuntimeError, match="database commit failed"),
        ):
            if operation == "create":
                await service.create(c.server_id, c.owner, expires_at=None, max_uses=None)
            else:
                await service.revoke(c.server_id, c.owner, created.invitation.id)
    async with factory() as session:
        count = await session.scalar(
            select(func.count())
            .select_from(Invitation)
            .where(
                Invitation.server_id == c.server_id,
            )
        )
        assert count == 1
        assert (await session.get(Invitation, created.invitation.id)).revoked_at is None
