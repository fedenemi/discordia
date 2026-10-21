"""Verify reaction-specific moderation and lifecycle decisions against PostgreSQL."""

from uuid import uuid4

import pytest
from sqlalchemy import func, insert, text, update

from app.modules.community.models import MemberMute, RolePermission, Server
from tests.integration.test_internal_access_provider import (
    ENDPOINT,
    _authorized_headers,
    _provider_client,
    _seed_access_fixture,
    _single_request,
)

pytestmark = pytest.mark.integration


@pytest.mark.parametrize("actor", ["member", "owner", "administrator"])
async def test_muted_members_can_react_without_send_permission(database_connection, actor):
    fixture = await _seed_access_fixture(database_connection)
    await database_connection.execute(
        insert(RolePermission).values(role_id=fixture.member_role_id, permission="add_reactions")
    )
    await database_connection.execute(
        insert(MemberMute).values(
            server_id=fixture.server_id,
            membership_id=getattr(fixture, f"{actor}_membership_id"),
            created_by_user_id=fixture.owner_user_id,
            request_id=uuid4(),
            created_at=func.now(),
            expires_at=func.now() + text("interval '1 hour'"),
        )
    )
    async with _provider_client(database_connection) as client:
        for permission, expected in [("send_messages", 404), ("add_reactions", 200)]:
            response = await client.post(
                ENDPOINT,
                json=_single_request(
                    fixture,
                    getattr(fixture, f"{actor}_user_id"),
                    fixture.text_channel_ids[0],
                    permission,
                ),
                headers=_authorized_headers(),
            )
            assert response.status_code == expected
            assert response.headers["Cache-Control"] == "no-store"


@pytest.mark.parametrize("state", ["suspended", "deleted"])
@pytest.mark.parametrize("actor", ["member", "owner", "administrator"])
async def test_inactive_server_denies_reactions_even_with_grants(
    database_connection,
    state,
    actor,
):
    fixture = await _seed_access_fixture(database_connection)
    await database_connection.execute(
        insert(RolePermission).values(role_id=fixture.member_role_id, permission="add_reactions")
    )
    values = {"suspended_at": func.now(), "suspended_by_user_id": fixture.owner_user_id}
    if state == "deleted":
        values = {
            "deleted_at": func.now(),
            "deleted_by_user_id": fixture.owner_user_id,
            "owner_membership_id": None,
            "default_role_id": None,
        }
    await database_connection.execute(
        update(Server).where(Server.id == fixture.server_id).values(**values)
    )
    async with _provider_client(database_connection) as client:
        response = await client.post(
            ENDPOINT,
            json=_single_request(
                fixture,
                getattr(fixture, f"{actor}_user_id"),
                fixture.text_channel_ids[0],
                "add_reactions",
            ),
            headers=_authorized_headers(),
        )
    assert response.status_code == 404
    assert response.json() == {"allowed": False}
    assert response.headers["Cache-Control"] == "no-store"
