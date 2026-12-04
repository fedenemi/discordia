"""Selector policy and HTTP contracts independent of external services."""

import asyncio
import base64
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from httpx import ASGITransport, AsyncClient

from app.core.config import GatewayIngressSettings
from app.core.factory import create_app
from app.core.log_config import LogSettings
from app.core.tracing import TracingSettings
from app.db.session import get_session
from app.modules.community import mention_options as service
from app.modules.community.mention_options_schemas import MentionOptionsCursor, MentionOptionsPage


@pytest.fixture
def scope(monkeypatch):
    scope = SimpleNamespace(
        server=uuid4(), channel=uuid4(), actor=uuid4(), membership=uuid4(), session=AsyncMock()
    )
    scope.author = AsyncMock(
        return_value=SimpleNamespace(
            membership_id=scope.membership,
            can_mention_everyone=False,
        )
    )
    scope.users = AsyncMock(return_value=[])
    scope.roles = AsyncMock(return_value=[])
    monkeypatch.setattr(
        service.access_repository, "find_channel_mention_author_access", scope.author
    )
    monkeypatch.setattr(service.access_repository, "find_visible_mention_option_users", scope.users)
    monkeypatch.setattr(service.access_repository, "find_mention_option_roles", scope.roles)
    return scope


async def page(scope, **query):
    return await service.list_mention_options(
        scope.session, scope.actor, scope.server, scope.channel, **query
    )


def user_row():
    return SimpleNamespace(id=uuid4(), user_id=uuid4(), joined_at=datetime.now(UTC))


async def test_user_page_uses_last_returned_position_and_minimal_references(scope):
    rows = [user_row() for _ in range(3)]
    scope.users.return_value = rows
    first = await page(scope, kind="user", limit=2)
    assert [option.model_dump() for option in first.options] == [
        {"kind": "user", "target_id": row.user_id} for row in rows[:2]
    ]
    assert first.can_mention_everyone is False
    scope.users.assert_awaited_once_with(
        scope.session, server_id=scope.server, channel_id=scope.channel, limit=3, after=None
    )
    scope.users.return_value = rows[2:]
    second = await page(scope, kind="user", limit=2, cursor=first.next_cursor)
    assert second.next_cursor is None
    assert second.options[0].target_id == rows[2].user_id
    assert scope.users.call_args.kwargs["after"] == (rows[1].joined_at, rows[1].id)
    assert scope.author.await_count == 2
    assert scope.session.rollback.await_count == 2
    scope.session.commit.assert_not_awaited()


async def test_role_discovery_requires_mass_authority_and_does_not_query_roles(scope):
    result = await page(scope, kind="role")
    assert result.model_dump() == {
        "options": [],
        "next_cursor": None,
        "can_mention_everyone": False,
    }
    scope.roles.assert_not_awaited()
    scope.author.return_value.can_mention_everyone = True
    rows = [SimpleNamespace(id=uuid4(), name=f"Role {i}", hierarchy_position=i) for i in range(3)]
    scope.roles.return_value = rows
    result = await page(scope, kind="role", limit=2)
    assert result.can_mention_everyone is True
    assert [option.name for option in result.options] == ["Role 0", "Role 1"]
    scope.roles.return_value = []
    await page(scope, kind="role", cursor=result.next_cursor)
    assert scope.roles.call_args.kwargs["after"] == (1, rows[1].id)


async def test_authorization_precedes_cursor_and_rolls_back(scope):
    scope.author.return_value = None
    with pytest.raises(service.MentionOptionsUnavailableError):
        await page(scope, kind="user", cursor="invalid")
    scope.users.assert_not_awaited()
    scope.roles.assert_not_awaited()
    scope.session.rollback.assert_awaited_once()


@pytest.mark.parametrize("field", ["server_id", "channel_id", "actor_membership_id", "kind"])
async def test_cursor_is_bound_to_scope_and_incarnation(scope, field):
    cursor = MentionOptionsCursor(
        kind="user",
        server_id=scope.server,
        channel_id=scope.channel,
        actor_membership_id=scope.membership,
        anchor_id=uuid4(),
        joined_at=datetime.now(UTC),
    )
    value = cursor.model_dump(mode="json")
    value[field] = "role" if field == "kind" else str(uuid4())
    import json

    encoded = base64.urlsafe_b64encode(json.dumps(value).encode()).decode()
    with pytest.raises(service.InvalidMentionOptionsCursorError):
        await page(scope, kind="user", cursor=encoded)
    scope.users.assert_not_awaited()
    scope.session.rollback.assert_awaited_once()


@pytest.mark.parametrize("raw", ["!", "a" * 1025, "e30=", "null", "wA=="])
async def test_invalid_cursor_has_safe_failure(scope, raw):
    with pytest.raises(service.InvalidMentionOptionsCursorError):
        await page(scope, kind="user", cursor=raw)
    scope.users.assert_not_awaited()
    scope.session.rollback.assert_awaited_once()


@pytest.mark.parametrize("failure", [asyncio.CancelledError, RuntimeError])
async def test_snapshot_releases_connection_on_cancellation_and_database_failure(scope, failure):
    scope.users.side_effect = failure
    with pytest.raises(failure):
        await page(scope, kind="user")
    scope.session.rollback.assert_awaited_once()


@pytest.fixture
async def transport(scope, monkeypatch):
    settings = SimpleNamespace(
        gateway=GatewayIngressSettings(service_credential="selector-test-only"),
        log=LogSettings(),
        tracing=TracingSettings(),
    )
    app = create_app(settings)

    async def session():
        yield scope.session

    app.dependency_overrides[get_session] = session
    scope.policy = AsyncMock(
        return_value=MentionOptionsPage(
            options=[],
            next_cursor=None,
            can_mention_everyone=False,
        )
    )
    monkeypatch.setattr(
        "app.modules.community.mention_options_router.list_mention_options", scope.policy
    )
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        yield client


def url(scope):
    return f"/api/v1/servers/{scope.server}/channels/{scope.channel}/mention-options"


def headers(scope):
    return {
        "X-Discordia-Gateway-Authorization": "selector-test-only",
        "X-Discordia-User-Id": str(scope.actor),
    }


async def test_transport_passes_only_trusted_actor_and_sets_no_store(transport, scope):
    response = await transport.get(url(scope), params={"kind": "user"}, headers=headers(scope))
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "no-store"
    scope.policy.assert_awaited_once_with(
        scope.session, scope.actor, scope.server, scope.channel, kind="user", limit=50, cursor=None
    )


@pytest.mark.parametrize(
    "query",
    [
        {},
        {"kind": "everyone"},
        {"kind": "user", "limit": 51},
        {"kind": "user", "limit": 0},
        {"kind": "user", "cursor": ""},
        {"kind": "user", "user_id": "forged-private-value"},
    ],
)
async def test_query_validation_is_private_and_noncacheable(transport, scope, query):
    response = await transport.get(url(scope), params=query, headers=headers(scope))
    assert response.status_code == 422
    assert response.json() == {"detail": "Invalid mention options query"}
    assert response.headers["Cache-Control"] == "no-store"
    scope.policy.assert_not_awaited()


@pytest.mark.parametrize("identity", [None, "invalid-private-identity"])
async def test_invalid_identity_does_not_query(transport, scope, identity):
    supplied = headers(scope)
    if identity is None:
        del supplied["X-Discordia-User-Id"]
    else:
        supplied["X-Discordia-User-Id"] = identity
    response = await transport.get(url(scope), params={"kind": "user"}, headers=supplied)
    assert response.status_code in {401, 422}
    assert response.headers["Cache-Control"] == "no-store"
    assert "private-identity" not in response.text
    scope.policy.assert_not_awaited()


async def test_direct_spoofed_identity_rejected_by_gateway_ingress(transport, scope):
    response = await transport.get(
        url(scope),
        params={"kind": "user"},
        headers={"X-Discordia-User-Id": str(scope.actor)},
    )
    assert response.status_code == 401
    assert response.headers["Cache-Control"] == "no-store"
    scope.policy.assert_not_awaited()


@pytest.mark.parametrize(
    ("failure", "status", "detail"),
    [
        (service.MentionOptionsUnavailableError, 404, "Mention options unavailable"),
        (service.InvalidMentionOptionsCursorError, 422, "Invalid mention options cursor"),
    ],
)
async def test_transport_safe_policy_errors(transport, scope, failure, status, detail):
    scope.policy.side_effect = failure
    response = await transport.get(url(scope), params={"kind": "user"}, headers=headers(scope))
    assert response.status_code == status
    assert response.json() == {"detail": detail}
    assert response.headers["Cache-Control"] == "no-store"


async def test_malformed_path_uses_safe_validation(transport, scope):
    response = await transport.get(
        url(scope).replace(str(scope.channel), "private-invalid-path"),
        params={"kind": "user"},
        headers=headers(scope),
    )
    assert response.status_code == 422
    assert response.json() == {"detail": "Invalid mention options query"}
    assert response.headers["Cache-Control"] == "no-store"
