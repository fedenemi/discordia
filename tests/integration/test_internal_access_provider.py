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
from sqlalchemy import delete, func, insert, select, text, update
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession

from app.core.factory import create_app
from app.db.session import get_session
from app.modules.community.models import (
    Channel,
    MemberMute,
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
    member_role_id: UUID
    view_only_user_id: UUID
    hidden_member_user_id: UUID
    administrator_user_id: UUID
    administrator_membership_id: UUID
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
            {"role_id": member_role_id, "permission": "connect_voice"},
            {"role_id": member_role_id, "permission": "speak"},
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
                "position": 0,
                "created_at": created_at,
            },
            {
                "id": voice_channel_id,
                "server_id": server_id,
                "name": "voice",
                "kind": "voice",
                "position": 1,
                "created_at": created_at + timedelta(seconds=1),
            },
            {
                "id": text_channel_ids[1],
                "server_id": server_id,
                "name": "beta",
                "kind": "text",
                "position": 2,
                "created_at": created_at + timedelta(seconds=2),
            },
            {
                "id": text_channel_ids[2],
                "server_id": server_id,
                "name": "gamma",
                "kind": "text",
                "position": 3,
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
            position=0,
        )
    )

    return AccessFixture(
        server_id=server_id,
        owner_user_id=owner_user_id,
        owner_membership_id=owner_membership_id,
        member_user_id=member_user_id,
        member_membership_id=member_membership_id,
        member_role_id=member_role_id,
        view_only_user_id=view_only_user_id,
        hidden_member_user_id=hidden_member_user_id,
        administrator_user_id=administrator_user_id,
        administrator_membership_id=administrator_membership_id,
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


@pytest.mark.integration
@pytest.mark.parametrize("actor", ["member_user_id", "owner_user_id", "administrator_user_id"])
@pytest.mark.parametrize("include_server_id", [True, False])
async def test_voice_admission_uses_current_grants_or_owner_and_administrator_authority(
    database_connection: AsyncConnection, actor: str, include_server_id: bool
) -> None:
    """Voice admission does not require speak or explicit grants for owner/admin."""
    fixture = await _seed_access_fixture(database_connection)
    body = _single_request(
        fixture,
        getattr(fixture, actor),
        fixture.voice_channel_id,
        "connect_voice",
        include_server_id=include_server_id,
    )
    async with _provider_client(database_connection) as client:
        response = await client.post(ENDPOINT, json=body, headers=_authorized_headers())

    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "no-store"
    assert response.json()["allowed"] is True
    assert response.json()["server_id"] == str(fixture.server_id)
    assert response.json()["access_version"] == 7
    assert response.json()["text_channel"] is False
    membership_id = await database_connection.scalar(
        select(Membership.id).where(
            Membership.server_id == fixture.server_id,
            Membership.user_id == getattr(fixture, actor),
        )
    )
    assert response.json()["membership_id"] == str(membership_id)


@pytest.mark.integration
@pytest.mark.parametrize(
    ("actor", "channel"),
    [
        ("view_only_user_id", "voice"),
        ("hidden_member_user_id", "voice"),
        ("outsider_user_id", "voice"),
        ("member_user_id", "text"),
        ("owner_user_id", "text"),
        ("administrator_user_id", "text"),
        ("member_user_id", "missing"),
    ],
)
async def test_voice_denials_do_not_disclose_channel_or_membership_existence(
    database_connection: AsyncConnection, actor: str, channel: str
) -> None:
    fixture = await _seed_access_fixture(database_connection)
    channel_id = {
        "voice": fixture.voice_channel_id,
        "text": fixture.text_channel_ids[0],
        "missing": uuid4(),
    }[channel]
    body = _single_request(fixture, getattr(fixture, actor), channel_id, "connect_voice")
    async with _provider_client(database_connection) as client:
        response = await client.post(ENDPOINT, json=body, headers=_authorized_headers())

    assert response.status_code == 404
    assert response.json() == {"allowed": False}
    assert response.headers["Cache-Control"] == "no-store"


@pytest.mark.integration
async def test_voice_admission_enforces_supplied_server_even_for_an_owner(
    database_connection: AsyncConnection,
) -> None:
    fixture = await _seed_access_fixture(database_connection)
    other_server_id = await database_connection.scalar(
        select(Channel.server_id).where(Channel.id == fixture.other_server_channel_id)
    )
    body = _single_request(
        fixture, fixture.owner_user_id, fixture.voice_channel_id, "connect_voice"
    )
    body["server_id"] = str(other_server_id)
    async with _provider_client(database_connection) as client:
        response = await client.post(ENDPOINT, json=body, headers=_authorized_headers())

    assert response.status_code == 404
    assert response.json() == {"allowed": False}


@pytest.mark.integration
async def test_voice_requires_visibility_but_grants_can_come_from_separate_roles(
    database_connection: AsyncConnection,
) -> None:
    fixture = await _seed_access_fixture(database_connection)
    await database_connection.execute(
        delete(RolePermission).where(
            RolePermission.role_id == fixture.member_role_id,
            RolePermission.permission == "view_channels",
        )
    )
    body = _single_request(
        fixture, fixture.member_user_id, fixture.voice_channel_id, "connect_voice"
    )
    async with _provider_client(database_connection) as client:
        denied = await client.post(ENDPOINT, json=body, headers=_authorized_headers())
        assert denied.status_code == 404
        assert denied.json() == {"allowed": False}
        reader_role_id = await database_connection.scalar(
            select(Role.id).where(Role.server_id == fixture.server_id, Role.name == "Reader")
        )
        await database_connection.execute(
            insert(MembershipRole).values(
                membership_id=fixture.member_membership_id,
                server_id=fixture.server_id,
                role_id=reader_role_id,
            )
        )
        allowed = await client.post(ENDPOINT, json=body, headers=_authorized_headers())

    assert allowed.status_code == 200
    assert allowed.json()["text_channel"] is False


@pytest.mark.integration
@pytest.mark.parametrize("loss", ["grant", "role", "membership"])
async def test_voice_decisions_recheck_version_and_access_after_changes(
    database_connection: AsyncConnection, loss: str
) -> None:
    fixture = await _seed_access_fixture(database_connection)
    body = _single_request(
        fixture, fixture.member_user_id, fixture.voice_channel_id, "connect_voice"
    )
    async with _provider_client(database_connection) as client:
        before = await client.post(ENDPOINT, json=body, headers=_authorized_headers())
        assert before.status_code == 200
        assert before.json()["access_version"] == 7
        await database_connection.execute(
            update(Server).where(Server.id == fixture.server_id).values(access_version=8)
        )
        current = await client.post(ENDPOINT, json=body, headers=_authorized_headers())
        assert current.status_code == 200
        assert current.json()["access_version"] == 8
        removal = {
            "grant": delete(RolePermission).where(
                RolePermission.role_id == fixture.member_role_id,
                RolePermission.permission == "connect_voice",
            ),
            "role": delete(MembershipRole).where(
                MembershipRole.membership_id == fixture.member_membership_id
            ),
            "membership": delete(Membership).where(Membership.id == fixture.member_membership_id),
        }[loss]
        await database_connection.execute(removal)
        denied = await client.post(ENDPOINT, json=body, headers=_authorized_headers())

    assert denied.status_code == 404
    assert denied.json() == {"allowed": False}


@pytest.mark.integration
async def test_voice_owner_authority_follows_current_ownership(
    database_connection: AsyncConnection,
) -> None:
    fixture = await _seed_access_fixture(database_connection)
    next_owner_membership = await database_connection.scalar(
        select(Membership.id).where(
            Membership.server_id == fixture.server_id,
            Membership.user_id == fixture.hidden_member_user_id,
        )
    )
    await database_connection.execute(
        update(Server)
        .where(Server.id == fixture.server_id)
        .values(owner_membership_id=next_owner_membership, access_version=8)
    )
    async with _provider_client(database_connection) as client:
        for user_id, expected_status in [
            (fixture.owner_user_id, 404),
            (fixture.hidden_member_user_id, 200),
        ]:
            body = _single_request(fixture, user_id, fixture.voice_channel_id, "connect_voice")
            response = await client.post(ENDPOINT, json=body, headers=_authorized_headers())
            assert response.status_code == expected_status
            if expected_status == 200:
                assert response.json()["access_version"] == 8
                assert response.json()["membership_id"] == str(next_owner_membership)
            else:
                assert response.json() == {"allowed": False}


@pytest.mark.integration
@pytest.mark.parametrize("include_server_id", [True, False])
@pytest.mark.parametrize("permission", ["manage_messages", "add_reactions"])
async def test_text_action_uses_current_owner_administrator_or_explicit_grants(
    permission: str, database_connection: AsyncConnection, include_server_id: bool
) -> None:
    fixture = await _seed_access_fixture(database_connection)
    await database_connection.execute(
        insert(RolePermission).values(role_id=fixture.member_role_id, permission=permission)
    )
    await database_connection.execute(
        delete(RolePermission).where(
            RolePermission.role_id == fixture.member_role_id,
            RolePermission.permission == "send_messages",
        )
    )
    async with _provider_client(database_connection) as client:
        for user_id in [
            fixture.owner_user_id,
            fixture.administrator_user_id,
            fixture.member_user_id,
        ]:
            response = await client.post(
                ENDPOINT,
                json=_single_request(
                    fixture,
                    user_id,
                    fixture.text_channel_ids[0],
                    permission,
                    include_server_id,
                ),
                headers=_authorized_headers(),
            )
            assert response.status_code == 200
            assert response.json()["server_id"] == str(fixture.server_id)
            assert response.json()["access_version"] == 7
            assert response.json()["text_channel"] is True
            assert response.headers["Cache-Control"] == "no-store"


@pytest.mark.integration
@pytest.mark.parametrize(
    ("actor", "channel"),
    [
        ("member_user_id", "text"),
        ("view_only_user_id", "text"),
        ("hidden_member_user_id", "text"),
        ("outsider_user_id", "text"),
        ("owner_user_id", "voice"),
        ("administrator_user_id", "voice"),
        ("owner_user_id", "cross_server"),
        ("owner_user_id", "missing"),
    ],
)
@pytest.mark.parametrize("permission", ["manage_messages", "add_reactions"])
async def test_text_action_denials_do_not_disclose_resources(
    permission: str, database_connection: AsyncConnection, actor: str, channel: str
) -> None:
    fixture = await _seed_access_fixture(database_connection)
    channel_id = {
        "text": fixture.text_channel_ids[0],
        "voice": fixture.voice_channel_id,
        "cross_server": fixture.other_server_channel_id,
        "missing": uuid4(),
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
@pytest.mark.parametrize("permission", ["manage_messages", "add_reactions"])
async def test_text_action_requires_visibility_from_any_assigned_role(
    permission: str,
    database_connection: AsyncConnection,
) -> None:
    fixture = await _seed_access_fixture(database_connection)
    await database_connection.execute(
        insert(RolePermission).values(role_id=fixture.member_role_id, permission=permission)
    )
    await database_connection.execute(
        delete(RolePermission).where(
            RolePermission.role_id == fixture.member_role_id,
            RolePermission.permission == "view_channels",
        )
    )
    body = _single_request(fixture, fixture.member_user_id, fixture.text_channel_ids[0], permission)
    async with _provider_client(database_connection) as client:
        denied = await client.post(ENDPOINT, json=body, headers=_authorized_headers())
        assert denied.status_code == 404
        reader_role_id = await database_connection.scalar(
            select(Role.id).where(Role.server_id == fixture.server_id, Role.name == "Reader")
        )
        await database_connection.execute(
            insert(MembershipRole).values(
                membership_id=fixture.member_membership_id,
                server_id=fixture.server_id,
                role_id=reader_role_id,
            )
        )
        allowed = await client.post(ENDPOINT, json=body, headers=_authorized_headers())
    assert allowed.status_code == 200


@pytest.mark.integration
@pytest.mark.parametrize("loss", ["grant", "role", "membership"])
@pytest.mark.parametrize("permission", ["manage_messages", "add_reactions"])
async def test_text_action_rechecks_current_permission_state(
    permission: str, database_connection: AsyncConnection, loss: str
) -> None:
    fixture = await _seed_access_fixture(database_connection)
    await database_connection.execute(
        insert(RolePermission).values(role_id=fixture.member_role_id, permission=permission)
    )
    body = _single_request(fixture, fixture.member_user_id, fixture.text_channel_ids[0], permission)
    async with _provider_client(database_connection) as client:
        allowed = await client.post(ENDPOINT, json=body, headers=_authorized_headers())
        assert allowed.status_code == 200
        removal = {
            "grant": delete(RolePermission).where(
                RolePermission.role_id == fixture.member_role_id,
                RolePermission.permission == permission,
            ),
            "role": delete(MembershipRole).where(
                MembershipRole.membership_id == fixture.member_membership_id
            ),
            "membership": delete(Membership).where(Membership.id == fixture.member_membership_id),
        }[loss]
        await database_connection.execute(removal)
        denied = await client.post(ENDPOINT, json=body, headers=_authorized_headers())
    assert denied.status_code == 404
    assert denied.json() == {"allowed": False}


@pytest.mark.integration
@pytest.mark.parametrize("permission", ["manage_messages", "add_reactions"])
async def test_text_action_keeps_another_role_grant_after_role_removal(
    permission: str,
    database_connection: AsyncConnection,
) -> None:
    fixture = await _seed_access_fixture(database_connection)
    reader_role_id = await database_connection.scalar(
        select(Role.id).where(Role.server_id == fixture.server_id, Role.name == "Reader")
    )
    await database_connection.execute(
        insert(RolePermission),
        [
            {"role_id": fixture.member_role_id, "permission": permission},
            {"role_id": reader_role_id, "permission": permission},
        ],
    )
    await database_connection.execute(
        insert(MembershipRole).values(
            membership_id=fixture.member_membership_id,
            server_id=fixture.server_id,
            role_id=reader_role_id,
        )
    )
    body = _single_request(fixture, fixture.member_user_id, fixture.text_channel_ids[0], permission)
    async with _provider_client(database_connection) as client:
        before = await client.post(ENDPOINT, json=body, headers=_authorized_headers())
        assert before.status_code == 200
        await database_connection.execute(
            delete(MembershipRole).where(
                MembershipRole.membership_id == fixture.member_membership_id,
                MembershipRole.role_id == fixture.member_role_id,
            )
        )
        after = await client.post(ENDPOINT, json=body, headers=_authorized_headers())
    assert after.status_code == 200


@pytest.mark.integration
@pytest.mark.parametrize("permission", ["manage_messages", "add_reactions"])
async def test_text_action_owner_authority_follows_current_ownership(
    permission: str,
    database_connection: AsyncConnection,
) -> None:
    fixture = await _seed_access_fixture(database_connection)
    next_owner_membership = await database_connection.scalar(
        select(Membership.id).where(
            Membership.server_id == fixture.server_id,
            Membership.user_id == fixture.hidden_member_user_id,
        )
    )
    await database_connection.execute(
        update(Server)
        .where(Server.id == fixture.server_id)
        .values(owner_membership_id=next_owner_membership, access_version=8)
    )
    async with _provider_client(database_connection) as client:
        for user_id, expected_status in [
            (fixture.owner_user_id, 404),
            (fixture.hidden_member_user_id, 200),
        ]:
            response = await client.post(
                ENDPOINT,
                json=_single_request(fixture, user_id, fixture.text_channel_ids[0], permission),
                headers=_authorized_headers(),
            )
            assert response.status_code == expected_status
            if expected_status == 200:
                assert response.json()["membership_id"] == str(next_owner_membership)
                assert response.json()["access_version"] == 8


@pytest.mark.integration
@pytest.mark.parametrize("actor", ["owner_user_id", "administrator_user_id"])
@pytest.mark.parametrize("permission", ["manage_messages", "add_reactions"])
async def test_text_action_enforces_supplied_server_even_for_privileged_members(
    permission: str, database_connection: AsyncConnection, actor: str
) -> None:
    fixture = await _seed_access_fixture(database_connection)
    body = _single_request(
        fixture, getattr(fixture, actor), fixture.text_channel_ids[0], permission
    )
    body["server_id"] = str(uuid4())
    async with _provider_client(database_connection) as client:
        response = await client.post(ENDPOINT, json=body, headers=_authorized_headers())
    assert response.status_code == 404
    assert response.json() == {"allowed": False}


@pytest.mark.integration
async def test_active_mute_denies_send_and_speak_but_not_view_or_connect(
    database_connection: AsyncConnection,
) -> None:
    fixture = await _seed_access_fixture(database_connection)
    await database_connection.execute(
        insert(MemberMute).values(
            server_id=fixture.server_id,
            membership_id=fixture.member_membership_id,
            created_by_user_id=fixture.owner_user_id,
            request_id=uuid4(),
            reason="Temporary restriction",
            created_at=func.now(),
            expires_at=func.now() + text("interval '1 hour'"),
        )
    )

    requests = {
        "view": _single_request(
            fixture,
            fixture.member_user_id,
            fixture.text_channel_ids[0],
            "view_channels",
        ),
        "send": _single_request(
            fixture,
            fixture.member_user_id,
            fixture.text_channel_ids[0],
            "send_messages",
        ),
        "connect": _single_request(
            fixture,
            fixture.member_user_id,
            fixture.voice_channel_id,
            "connect_voice",
        ),
        "speak": _single_request(
            fixture,
            fixture.member_user_id,
            fixture.voice_channel_id,
            "speak",
        ),
    }
    async with _provider_client(database_connection) as client:
        responses = {
            name: await client.post(ENDPOINT, json=body, headers=_authorized_headers())
            for name, body in requests.items()
        }

    assert responses["view"].status_code == 200
    assert responses["connect"].status_code == 200
    assert responses["send"].status_code == 404
    assert responses["speak"].status_code == 404
    assert responses["send"].json() == responses["speak"].json() == {"allowed": False}


@pytest.mark.integration
async def test_mute_overrides_administrator_grant_for_speak(
    database_connection: AsyncConnection,
) -> None:
    fixture = await _seed_access_fixture(database_connection)
    await database_connection.execute(
        insert(MemberMute).values(
            server_id=fixture.server_id,
            membership_id=fixture.administrator_membership_id,
            created_by_user_id=fixture.owner_user_id,
            request_id=uuid4(),
            reason=None,
            created_at=func.now(),
            expires_at=func.now() + text("interval '1 hour'"),
        )
    )
    body = _single_request(
        fixture,
        fixture.administrator_user_id,
        fixture.voice_channel_id,
        "speak",
    )

    async with _provider_client(database_connection) as client:
        response = await client.post(ENDPOINT, json=body, headers=_authorized_headers())

    assert response.status_code == 404
    assert response.json() == {"allowed": False}


@pytest.mark.integration
async def test_revoked_and_expired_mutes_restore_current_base_decisions(
    database_connection: AsyncConnection,
) -> None:
    fixture = await _seed_access_fixture(database_connection)
    mute_id = uuid4()
    await database_connection.execute(
        insert(MemberMute).values(
            id=mute_id,
            server_id=fixture.server_id,
            membership_id=fixture.member_membership_id,
            created_by_user_id=fixture.owner_user_id,
            request_id=uuid4(),
            reason=None,
            created_at=func.now(),
            expires_at=func.now() + text("interval '1 hour'"),
        )
    )
    body = _single_request(
        fixture,
        fixture.member_user_id,
        fixture.voice_channel_id,
        "speak",
    )

    async with _provider_client(database_connection) as client:
        active = await client.post(ENDPOINT, json=body, headers=_authorized_headers())
        await database_connection.execute(
            update(MemberMute)
            .where(MemberMute.id == mute_id)
            .values(
                revoked_at=func.now(),
                revoked_by_user_id=fixture.owner_user_id,
            )
        )
        revoked = await client.post(ENDPOINT, json=body, headers=_authorized_headers())
        await database_connection.execute(
            update(MemberMute)
            .where(MemberMute.id == mute_id)
            .values(
                created_at=func.now() - text("interval '2 hours'"),
                expires_at=func.now(),
                revoked_at=None,
                revoked_by_user_id=None,
            )
        )
        exact_boundary = await client.post(
            ENDPOINT,
            json=body,
            headers=_authorized_headers(),
        )

    assert active.status_code == 404
    assert revoked.status_code == 200
    assert exact_boundary.status_code == 200


@pytest.mark.integration
async def test_speak_wrong_channel_kind_keeps_the_non_discoverable_denial(
    database_connection: AsyncConnection,
) -> None:
    fixture = await _seed_access_fixture(database_connection)
    body = _single_request(
        fixture,
        fixture.member_user_id,
        fixture.text_channel_ids[0],
        "speak",
    )

    async with _provider_client(database_connection) as client:
        response = await client.post(ENDPOINT, json=body, headers=_authorized_headers())

    assert response.status_code == 404
    assert response.json() == {"allowed": False}
    assert response.headers["Cache-Control"] == "no-store"


@pytest.mark.integration
async def test_listen_only_decision_separates_role_speak_from_moderation(database_connection):
    fixture = await _seed_access_fixture(database_connection)
    await database_connection.execute(
        delete(RolePermission).where(
            RolePermission.role_id == fixture.member_role_id, RolePermission.permission == "speak"
        )
    )
    body = _single_request(
        fixture, fixture.member_user_id, fixture.voice_channel_id, "voice_participation"
    )
    async with _provider_client(database_connection) as client:
        assert (
            await client.post(ENDPOINT, json=body, headers=_authorized_headers())
        ).status_code == 200
        assert (
            await client.post(
                ENDPOINT, json=body | {"permission": "speak"}, headers=_authorized_headers()
            )
        ).status_code == 404
        mute_id = uuid4()
        await database_connection.execute(
            insert(MemberMute).values(
                id=mute_id,
                server_id=fixture.server_id,
                membership_id=fixture.member_membership_id,
                created_by_user_id=fixture.owner_user_id,
                request_id=uuid4(),
                created_at=func.now(),
                expires_at=func.now() + text("interval '1 hour'"),
            )
        )
        assert (
            await client.post(ENDPOINT, json=body, headers=_authorized_headers())
        ).status_code == 404
        await database_connection.execute(
            update(MemberMute)
            .where(MemberMute.id == mute_id)
            .values(revoked_at=func.now(), revoked_by_user_id=fixture.owner_user_id)
        )
        assert (
            await client.post(ENDPOINT, json=body, headers=_authorized_headers())
        ).status_code == 200
        await database_connection.execute(
            delete(RolePermission).where(
                RolePermission.role_id == fixture.member_role_id,
                RolePermission.permission == "connect_voice",
            )
        )
        assert (
            await client.post(ENDPOINT, json=body, headers=_authorized_headers())
        ).status_code == 404
