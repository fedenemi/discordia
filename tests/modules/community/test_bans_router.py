"""Verify ban transport shape, trusted identity and non-cacheable errors."""

from dataclasses import replace
from datetime import UTC, datetime
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from app.core.factory import create_app
from app.db.session import get_session
from app.modules.community.moderation import (
    InvalidBanListCursorError,
    ModerationPermissionDeniedError,
    ModerationUnavailableError,
    ServerBanConflictError,
    ServerBanDetails,
)

BAN = ServerBanDetails(
    uuid4(), uuid4(), uuid4(), uuid4(), uuid4(), "Disruption", datetime.now(UTC), None, None
)
PATH = f"/api/v1/servers/{BAN.server_id}/bans"
IDENTITY = {"X-Discordia-User-Id": str(BAN.created_by_user_id)}
BODY = {"user_id": str(BAN.user_id), "request_id": str(BAN.request_id), "reason": BAN.reason}


@pytest_asyncio.fixture
async def client():
    app = create_app()

    async def session():
        yield AsyncMock()

    app.dependency_overrides[get_session] = session
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        yield client


@pytest.mark.parametrize("created,status", [(True, 201), (False, 200)])
async def test_command_passes_only_gateway_actor_and_returns_retained_fields(
    client, created, status
):
    with patch(
        "app.modules.community.moderation.ModerationService.apply_ban",
        new_callable=AsyncMock,
        return_value=(BAN, created),
    ) as command:
        response = await client.post(PATH, headers=IDENTITY, json=BODY)
    assert response.status_code == status
    assert response.headers["Cache-Control"] == "no-store"
    assert set(response.json()) == set(BAN.__dataclass_fields__)
    assert response.json()["user_id"] == str(BAN.user_id)
    command.assert_awaited_once_with(
        BAN.server_id,
        BAN.created_by_user_id,
        BAN.user_id,
        request_id=BAN.request_id,
        reason=BAN.reason,
    )


@pytest.mark.parametrize(
    "error,status,detail",
    [
        (ModerationPermissionDeniedError(), 403, "Missing required permission"),
        (ModerationUnavailableError(), 404, "Server ban unavailable"),
        (ServerBanConflictError(), 409, "Server ban command conflict"),
    ],
)
async def test_safe_domain_errors(client, error, status, detail):
    with patch(
        "app.modules.community.moderation.ModerationService.apply_ban",
        new_callable=AsyncMock,
        side_effect=error,
    ):
        response = await client.post(PATH, headers=IDENTITY, json=BODY)
    assert response.status_code == status
    assert response.json() == {"detail": detail}
    assert response.headers["Cache-Control"] == "no-store"


@pytest.mark.parametrize(
    "changes",
    [
        {"user_id": "bad"},
        {"request_id": None},
        {"reason": "x" * 501},
        {"reason": "bad\x00text"},
        {"actor_id": str(uuid4())},
    ],
)
async def test_invalid_command_never_enters_policy(client, changes):
    with patch("app.modules.community.moderation.ModerationService.apply_ban") as command:
        response = await client.post(PATH, headers=IDENTITY, json=BODY | changes)
    assert response.status_code == 422
    assert response.headers["Cache-Control"] == "no-store"
    command.assert_not_called()


@pytest.mark.parametrize("populated", [False, True])
async def test_list_returns_bounded_audit_envelope_and_documents_get(client, populated):
    rows, cursor = ([BAN], BAN.id) if populated else ([], None)
    with patch(
        "app.modules.community.moderation.ModerationService.list_bans",
        new_callable=AsyncMock,
        return_value=(rows, cursor),
    ) as listing:
        response = await client.get(
            PATH, headers=IDENTITY, params={"limit": 1, "cursor": str(BAN.id)}
        )
    assert response.status_code == 200 and response.headers["Cache-Control"] == "no-store"
    assert set(response.json()) == {"server_id", "bans", "next_cursor"}
    assert response.json()["server_id"] == str(BAN.server_id)
    assert response.json()["next_cursor"] == (str(cursor) if cursor else None)
    assert len(response.json()["bans"]) == len(rows)
    if populated:
        assert set(response.json()["bans"][0]) == set(BAN.__dataclass_fields__)
    listing.assert_awaited_once_with(BAN.server_id, BAN.created_by_user_id, limit=1, cursor=BAN.id)
    operation = (await client.get("/openapi.json")).json()["paths"][
        "/api/v1/servers/{server_id}/bans"
    ]["get"]
    assert {"200", "403", "404", "422"} <= set(operation["responses"])


async def test_list_defaults_to_first_fifty_rows(client):
    with patch(
        "app.modules.community.moderation.ModerationService.list_bans",
        new_callable=AsyncMock,
        return_value=([], None),
    ) as listing:
        assert (await client.get(PATH, headers=IDENTITY)).status_code == 200
    listing.assert_awaited_once_with(BAN.server_id, BAN.created_by_user_id, limit=50, cursor=None)


@pytest.mark.parametrize(
    "error,status,detail",
    [
        (ModerationPermissionDeniedError(), 403, "Missing required permission"),
        (ModerationUnavailableError(), 404, "Server ban unavailable"),
        (InvalidBanListCursorError(), 422, "Invalid server ban list cursor"),
    ],
)
async def test_list_safe_domain_errors(client, error, status, detail):
    with patch(
        "app.modules.community.moderation.ModerationService.list_bans",
        new_callable=AsyncMock,
        side_effect=error,
    ):
        response = await client.get(PATH, headers=IDENTITY)
    assert response.status_code == status and response.headers["Cache-Control"] == "no-store"
    assert response.json() == {"detail": detail}


@pytest.mark.parametrize(
    "params", [{"limit": 0}, {"limit": 101}, {"limit": "bad"}, {"cursor": "bad"}, {"q": "x"}]
)
async def test_list_invalid_query_is_non_cacheable_and_never_enters_policy(client, params):
    with patch("app.modules.community.moderation.ModerationService.list_bans") as listing:
        response = await client.get(PATH, headers=IDENTITY, params=params)
    assert response.status_code == 422 and response.headers["Cache-Control"] == "no-store"
    listing.assert_not_called()


@pytest.mark.parametrize(
    "path,headers,status",
    [
        (PATH, {}, 422),
        (PATH, {"X-Discordia-User-Id": "bad"}, 401),
        ("/api/v1/servers/bad/bans", IDENTITY, 422),
    ],
)
async def test_list_invalid_identity_or_path_never_enters_policy(client, path, headers, status):
    with patch("app.modules.community.moderation.ModerationService.list_bans") as listing:
        response = await client.get(path, headers=headers)
    assert response.status_code == status and response.headers["Cache-Control"] == "no-store"
    listing.assert_not_called()


@pytest.mark.parametrize("path", [PATH, "/api/v1/servers/bad/bans"])
async def test_identity_and_path_errors_are_non_cacheable(client, path):
    missing = await client.post(path, json=BODY)
    malformed = await client.post(path, headers={"X-Discordia-User-Id": "bad"}, json=BODY)
    assert missing.status_code == 422 and malformed.status_code == 401
    assert missing.headers["Cache-Control"] == malformed.headers["Cache-Control"] == "no-store"


async def test_current_read_and_openapi(client):
    with patch(
        "app.modules.community.moderation.ModerationService.current_ban",
        new_callable=AsyncMock,
        return_value=BAN,
    ) as read:
        response = await client.get(f"{PATH}/{BAN.user_id}/current", headers=IDENTITY)
    assert response.status_code == 200 and response.json()["id"] == str(BAN.id)
    assert response.headers["Cache-Control"] == "no-store"
    read.assert_awaited_once_with(BAN.server_id, BAN.created_by_user_id, BAN.user_id)
    invalid = await client.get(f"{PATH}/bad/current", headers=IDENTITY)
    assert invalid.status_code == 422 and invalid.headers["Cache-Control"] == "no-store"
    schema = (await client.get("/openapi.json")).json()
    request = schema["components"]["schemas"]["CreateServerBanRequest"]
    assert set(request["properties"]) == {"user_id", "request_id", "reason"}
    assert request["additionalProperties"] is False
    assert {"user_id", "request_id"} == set(request["required"])
    assert {"200", "201", "403", "404", "409", "422"} <= set(
        schema["paths"]["/api/v1/servers/{server_id}/bans"]["post"]["responses"]
    )


async def test_revoke_transports_ban_id_and_gateway_actor_and_documents_response(client):
    revoked = replace(BAN, revoked_at=datetime.now(UTC), revoked_by_user_id=uuid4())
    with patch(
        "app.modules.community.moderation.ModerationService.revoke_ban",
        new_callable=AsyncMock,
        return_value=revoked,
    ) as command:
        response = await client.delete(f"{PATH}/{BAN.id}", headers=IDENTITY)
    assert response.status_code == 200 and response.headers["Cache-Control"] == "no-store"
    assert set(response.json()) == set(BAN.__dataclass_fields__)
    assert response.json()["revoked_by_user_id"] == str(revoked.revoked_by_user_id)
    command.assert_awaited_once_with(BAN.server_id, BAN.created_by_user_id, BAN.id)
    schema = (await client.get("/openapi.json")).json()
    operation = schema["paths"]["/api/v1/servers/{server_id}/bans/{ban_id}"]["delete"]
    assert "requestBody" not in operation
    assert {"200", "403", "404", "422"} <= set(operation["responses"])
    assert operation["responses"]["200"]["content"]["application/json"]["schema"] == {
        "$ref": "#/components/schemas/ServerBanResponse"
    }


@pytest.mark.parametrize(
    "error,status,detail",
    [
        (ModerationPermissionDeniedError(), 403, "Missing required permission"),
        (ModerationUnavailableError(), 404, "Server ban unavailable"),
    ],
)
async def test_revoke_safe_domain_errors(client, error, status, detail):
    with patch(
        "app.modules.community.moderation.ModerationService.revoke_ban",
        new_callable=AsyncMock,
        side_effect=error,
    ):
        response = await client.delete(f"{PATH}/{BAN.id}", headers=IDENTITY)
    assert response.status_code == status and response.json() == {"detail": detail}
    assert response.headers["Cache-Control"] == "no-store"


@pytest.mark.parametrize(
    "path,headers,status",
    [
        (f"{PATH}/bad", IDENTITY, 422),
        (f"/api/v1/servers/bad/bans/{BAN.id}", IDENTITY, 422),
        (f"{PATH}/{BAN.id}", {}, 422),
        (f"{PATH}/{BAN.id}", {"X-Discordia-User-Id": "bad"}, 401),
    ],
)
async def test_revoke_invalid_paths_and_identity_never_enter_policy(client, path, headers, status):
    with patch("app.modules.community.moderation.ModerationService.revoke_ban") as command:
        response = await client.delete(path, headers=headers)
    assert response.status_code == status and response.headers["Cache-Control"] == "no-store"
    command.assert_not_called()
