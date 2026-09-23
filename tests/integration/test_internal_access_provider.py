"""PostgreSQL-backed contract tests for internal channel-access decisions."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from httpx import ASGITransport, AsyncClient
from pydantic import SecretStr
from sqlalchemy import delete, insert
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession

from app.core.factory import create_app
from app.db.session import get_session
from app.modules.community.models import (
    Channel,
    Membership,
    MembershipRole,
    Role,
    RolePermission,
    Server,
)

AUTH_HEADER = "X-Test-Service-Authorization"
AUTH_CREDENTIAL = "test-only-internal-credential"
ENDPOINT = "/internal/v1/channel-access-decisions"


@dataclass(frozen=True)
class AccessFixture:
    """Identify seeded actors and channels used by the access contract tests."""

    server_id: UUID
    owner_user_id: UUID
    owner_membership_id: UUID
    member_user_id: UUID
    member_membership_id: UUID
    view_only_user_id: UUID
    hidden_member_user_id: UUID
    administrator_user_id: UUID
    outsider_user_id: UUID
    text_channel_ids: tuple[UUID, UUID, UUID]
    voice_channel_id: UUID
    other_server_channel_id: UUID


async def _seed_access_fixture(connection: AsyncConnection) -> AccessFixture:
    """Seed owner, role-based members, outsiders, and ordered channels."""
    server_id = uuid4()
    owner_user_id = uuid4()
    owner_membership_id = uuid4()
    default_role_id = uuid4()
    member_user_id = uuid4()
    member_membership_id = uuid4()
    member_role_id = uuid4()
    view_only_user_id = uuid4()
    view_only_membership_id = uuid4()
    view_only_role_id = uuid4()
    hidden_member_user_id = uuid4()
    hidden_member_membership_id = uuid4()
    administrator_user_id = uuid4()
    administrator_membership_id = uuid4()
    administrator_role_id = uuid4()
    outsider_user_id = uuid4()
    text_channel_ids = (UUID(int=101), UUID(int=102), UUID(int=103))
    voice_channel_id = UUID(int=104)
    created_at = datetime(2026, 1, 2, tzinfo=UTC)

    await connection.execute(
        insert(Server).values(
            id=server_id,
            name="Access Contract",
            created_by_user_id=owner_user_id,
            creation_request_id=uuid4(),
            owner_membership_id=owner_membership_id,
            default_role_id=default_role_id,
            access_version=7,
        )
    )
    await connection.execute(
        insert(Membership),
        [
            {
                "id": owner_membership_id,
                "server_id": server_id,
                "user_id": owner_user_id,
            },
            {
                "id": member_membership_id,
                "server_id": server_id,
                "user_id": member_user_id,
            },
            {
                "id": view_only_membership_id,
                "server_id": server_id,
                "user_id": view_only_user_id,
            },
            {
                "id": hidden_member_membership_id,
                "server_id": server_id,
                "user_id": hidden_member_user_id,
            },
            {
                "id": administrator_membership_id,
                "server_id": server_id,
                "user_id": administrator_user_id,
            },
        ],
    )
    await connection.execute(
        insert(Role),
        [
            {
                "id": default_role_id,
                "server_id": server_id,
                "name": "Member",
                "hierarchy_position": 0,
            },
            {
                "id": member_role_id,
                "server_id": server_id,
                "name": "Writer",
                "hierarchy_position": 1,
            },
            {
                "id": view_only_role_id,
                "server_id": server_id,
                "name": "Reader",
                "hierarchy_position": 2,
            },
            {
                "id": administrator_role_id,
                "server_id": server_id,
                "name": "Administrator",
                "hierarchy_position": 3,
            },
        ],
    )
    await connection.execute(
        insert(RolePermission),
        [
            {"role_id": member_role_id, "permission": "view_channels"},
            {"role_id": member_role_id, "permission": "send_messages"},
            {"role_id": view_only_role_id, "permission": "view_channels"},
            {"role_id": administrator_role_id, "permission": "administrator"},
        ],
    )
    await connection.execute(
        insert(MembershipRole),
        [
            {
                "server_id": server_id,
                "membership_id": member_membership_id,
                "role_id": member_role_id,
                "assigned_by_user_id": owner_user_id,
            },
            {
                "server_id": server_id,
                "membership_id": view_only_membership_id,
                "role_id": view_only_role_id,
                "assigned_by_user_id": owner_user_id,
            },
            {
                "server_id": server_id,
                "membership_id": administrator_membership_id,
                "role_id": administrator_role_id,
                "assigned_by_user_id": owner_user_id,
            },
        ],
    )
    await connection.execute(
        insert(Channel),
        [
            {
                "id": text_channel_ids[0],
                "server_id": server_id,
                "name": "alpha",
                "kind": "text",
                "created_at": created_at,
            },
            {
                "id": voice_channel_id,
                "server_id": server_id,
                "name": "voice",
                "kind": "voice",
                "created_at": created_at + timedelta(seconds=1),
            },
            {
                "id": text_channel_ids[1],
                "server_id": server_id,
                "name": "beta",
                "kind": "text",
                "created_at": created_at + timedelta(seconds=2),
            },
            {
                "id": text_channel_ids[2],
                "server_id": server_id,
                "name": "gamma",
                "kind": "text",
                "created_at": created_at + timedelta(seconds=3),
            },
        ],
    )

    other_server_id = uuid4()
    other_owner_id = uuid4()
    other_owner_membership_id = uuid4()
    other_default_role_id = uuid4()
    other_server_channel_id = uuid4()
    await connection.execute(
        insert(Server).values(
            id=other_server_id,
            name="Other Server",
            created_by_user_id=other_owner_id,
            creation_request_id=uuid4(),
            owner_membership_id=other_owner_membership_id,
            default_role_id=other_default_role_id,
        )
    )
    await connection.execute(
        insert(Membership).values(
            id=other_owner_membership_id,
            server_id=other_server_id,
            user_id=other_owner_id,
        )
    )
    await connection.execute(
        insert(Role).values(
            id=other_default_role_id,
            server_id=other_server_id,
            name="Member",
            hierarchy_position=0,
        )
    )
    await connection.execute(
        insert(Channel).values(
            id=other_server_channel_id,
            server_id=other_server_id,
            name="other",
            kind="text",
        )
    )

    return AccessFixture(
        server_id=server_id,
        owner_user_id=owner_user_id,
        owner_membership_id=owner_membership_id,
        member_user_id=member_user_id,
        member_membership_id=member_membership_id,
        view_only_user_id=view_only_user_id,
        hidden_member_user_id=hidden_member_user_id,
        administrator_user_id=administrator_user_id,
        outsider_user_id=outsider_user_id,
        text_channel_ids=text_channel_ids,
        voice_channel_id=voice_channel_id,
        other_server_channel_id=other_server_channel_id,
    )


@asynccontextmanager
async def _provider_client(connection: AsyncConnection) -> AsyncIterator[AsyncClient]:
    """Serve the application against the caller's rollback-only test transaction."""
    application = create_app()
    application.state.settings = SimpleNamespace(
        internal=SimpleNamespace(
            service_auth_header=AUTH_HEADER,
            service_credential=SecretStr(AUTH_CREDENTIAL),
        )
    )

    async def database_session():
        async with AsyncSession(bind=connection, expire_on_commit=False) as session:
            yield session

    application.dependency_overrides[get_session] = database_session
    transport = ASGITransport(app=application)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        yield client


def _single_request(
    fixture: AccessFixture,
    user_id: UUID,
    channel_id: UUID,
    permission: str | None = None,
    include_server_id: bool = True,
) -> dict[str, str]:
    """Build the finalized single-channel request shape."""
    body = {
        "user_id": str(user_id),
        "channel_id": str(channel_id),
    }
    if include_server_id:
        body["server_id"] = str(fixture.server_id)
    if permission is not None:
        body["permission"] = permission
    return body


def _authorized_headers() -> dict[str, str]:
    return {AUTH_HEADER: AUTH_CREDENTIAL}


@pytest.mark.integration
async def test_owner_and_role_grants_return_current_single_channel_decisions(
    database_connection: AsyncConnection,
) -> None:
    fixture = await _seed_access_fixture(database_connection)

    async with _provider_client(database_connection) as client:
        owner_voice = await client.post(
            ENDPOINT,
            json=_single_request(
                fixture,
                fixture.owner_user_id,
                fixture.voice_channel_id,
            ),
            headers=_authorized_headers(),
        )
        member_send = await client.post(
            ENDPOINT,
            json=_single_request(
                fixture,
                fixture.member_user_id,
                fixture.text_channel_ids[0],
                "send_messages",
            ),
            headers=_authorized_headers(),
        )
        administrator_send = await client.post(
            ENDPOINT,
            json=_single_request(
                fixture,
                fixture.administrator_user_id,
                fixture.text_channel_ids[0],
                "send_messages",
            ),
            headers=_authorized_headers(),
        )

    assert owner_voice.status_code == 200
    assert owner_voice.json() == {
        "allowed": True,
        "server_id": str(fixture.server_id),
        "membership_id": str(fixture.owner_membership_id),
        "access_version": 7,
        "text_channel": False,
    }
    assert owner_voice.headers["Cache-Control"] == "no-store"

    assert member_send.status_code == 200
    assert member_send.json()["membership_id"] == str(fixture.member_membership_id)
    assert member_send.json()["text_channel"] is True
    assert member_send.headers["Cache-Control"] == "no-store"

    assert administrator_send.status_code == 200
    assert administrator_send.json()["text_channel"] is True


@pytest.mark.integration
async def test_communications_subscription_and_history_payloads_derive_server_from_channel(
    database_connection: AsyncConnection,
) -> None:
    """Current Communications single-channel payloads remain accepted."""
    fixture = await _seed_access_fixture(database_connection)
    communications_request = _single_request(
        fixture,
        fixture.member_user_id,
        fixture.text_channel_ids[0],
        permission="view_channels",
        include_server_id=False,
    )

    async with _provider_client(database_connection) as client:
        subscription = await client.post(
            ENDPOINT,
            json=communications_request,
            headers=_authorized_headers(),
        )
        history = await client.post(
            ENDPOINT,
            json=communications_request,
            headers=_authorized_headers(),
        )

    assert subscription.status_code == 200
    assert history.status_code == 200
    assert subscription.json()["server_id"] == str(fixture.server_id)
    assert history.json()["membership_id"] == str(fixture.member_membership_id)


@pytest.mark.integration
@pytest.mark.parametrize(
    ("actor", "channel", "permission"),
    [
        ("view_only_user_id", "text", "send_messages"),
        ("hidden_member_user_id", "text", None),
        ("outsider_user_id", "text", None),
        ("member_user_id", "voice", "send_messages"),
        ("member_user_id", "cross_server", None),
    ],
)
async def test_denials_share_one_non_discoverable_response(
    database_connection: AsyncConnection,
    actor: str,
    channel: str,
    permission: str | None,
) -> None:
    fixture = await _seed_access_fixture(database_connection)
    channel_id = {
        "text": fixture.text_channel_ids[0],
        "voice": fixture.voice_channel_id,
        "cross_server": fixture.other_server_channel_id,
    }[channel]

    async with _provider_client(database_connection) as client:
        response = await client.post(
            ENDPOINT,
            json=_single_request(fixture, getattr(fixture, actor), channel_id, permission),
            headers=_authorized_headers(),
        )

    assert response.status_code == 404
    assert response.json() == {"allowed": False}
    assert response.headers["Cache-Control"] == "no-store"


@pytest.mark.integration
async def test_visible_text_channels_are_keyset_paginated_without_voice_channels(
    database_connection: AsyncConnection,
) -> None:
    fixture = await _seed_access_fixture(database_connection)
    first_request = {
        "user_id": str(fixture.member_user_id),
        "server_id": str(fixture.server_id),
        "limit": 2,
    }

    async with _provider_client(database_connection) as client:
        first = await client.post(
            ENDPOINT,
            json=first_request,
            headers=_authorized_headers(),
        )
        assert first.status_code == 200
        first_body = first.json()
        second = await client.post(
            ENDPOINT,
            json={**first_request, "cursor": first_body["next_cursor"]},
            headers=_authorized_headers(),
        )

    assert first_body == {
        "allowed": True,
        "server_id": str(fixture.server_id),
        "membership_id": str(fixture.member_membership_id),
        "access_version": 7,
        "text_channel_ids": [str(value) for value in fixture.text_channel_ids[:2]],
        "next_cursor": first_body["next_cursor"],
    }
    assert isinstance(first_body["next_cursor"], str)
    assert first_body["next_cursor"]
    assert second.status_code == 200
    assert second.json()["text_channel_ids"] == [str(fixture.text_channel_ids[2])]
    assert second.json()["next_cursor"] is None


@pytest.mark.integration
async def test_membership_loss_denies_a_previously_allowed_request_and_cursor(
    database_connection: AsyncConnection,
) -> None:
    fixture = await _seed_access_fixture(database_connection)
    page_request = {
        "user_id": str(fixture.member_user_id),
        "server_id": str(fixture.server_id),
        "limit": 1,
    }

    async with _provider_client(database_connection) as client:
        allowed = await client.post(
            ENDPOINT,
            json=page_request,
            headers=_authorized_headers(),
        )
        assert allowed.status_code == 200
        cursor = allowed.json()["next_cursor"]
        await database_connection.execute(
            delete(Membership).where(Membership.id == fixture.member_membership_id)
        )
        denied = await client.post(
            ENDPOINT,
            json={**page_request, "cursor": cursor},
            headers=_authorized_headers(),
        )

    assert denied.status_code == 404
    assert denied.json() == {"allowed": False}


@pytest.mark.integration
async def test_malformed_visibility_cursor_is_rejected(
    database_connection: AsyncConnection,
) -> None:
    fixture = await _seed_access_fixture(database_connection)

    async with _provider_client(database_connection) as client:
        response = await client.post(
            ENDPOINT,
            json={
                "user_id": str(fixture.member_user_id),
                "server_id": str(fixture.server_id),
                "limit": 10,
                "cursor": "not-a-provider-cursor",
            },
            headers=_authorized_headers(),
        )

    assert response.status_code == 422
