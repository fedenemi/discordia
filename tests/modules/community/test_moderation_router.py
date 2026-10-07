"""HTTP contract tests for temporary member moderation."""

from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from app.core.factory import create_app
from app.db.session import get_session
from app.modules.community.moderation import (
    ActiveMuteConflictError,
    InvalidMuteExpiryError,
    MemberMuteDetails,
    ModerationPermissionDeniedError,
    ModerationUnavailableError,
)

NOW = datetime(2026, 10, 4, 12, tzinfo=UTC)
USER_ID = uuid4()


def details() -> MemberMuteDetails:
    """Return the public representation used by transport tests."""
    return MemberMuteDetails(
        id=uuid4(),
        server_id=uuid4(),
        membership_id=uuid4(),
        created_by_user_id=USER_ID,
        request_id=uuid4(),
        reason="Repeated disruption",
        created_at=NOW,
        expires_at=NOW + timedelta(hours=1),
        revoked_at=None,
        revoked_by_user_id=None,
    )


@pytest_asyncio.fixture
async def client() -> AsyncIterator[AsyncClient]:
    """Serve the router with a session that must not perform real I/O."""
    application = create_app()

    async def database_session():
        yield AsyncMock()

    application.dependency_overrides[get_session] = database_session
    transport = ASGITransport(app=application)
    async with AsyncClient(transport=transport, base_url="http://test") as async_client:
        yield async_client


def path(mute: MemberMuteDetails) -> str:
    return f"/api/v1/servers/{mute.server_id}/members/{mute.membership_id}/mutes"


def identity(user_id=USER_ID) -> dict[str, str]:
    return {"X-Discordia-User-Id": str(user_id)}


def body(mute: MemberMuteDetails) -> dict[str, str]:
    return {
        "request_id": str(mute.request_id),
        "expires_at": mute.expires_at.isoformat(),
        "reason": mute.reason,
    }


@pytest.mark.parametrize(("created", "expected_status"), [(True, 201), (False, 200)])
async def test_apply_returns_created_or_replayed_result_without_caching(
    client: AsyncClient,
    created: bool,
    expected_status: int,
) -> None:
    current = details()
    with patch(
        "app.modules.community.moderation.ModerationService.apply",
        new_callable=AsyncMock,
        return_value=(current, created),
    ) as apply:
        response = await client.post(path(current), headers=identity(), json=body(current))

    assert response.status_code == expected_status
    assert response.headers["Cache-Control"] == "no-store"
    assert response.json() == {
        "id": str(current.id),
        "server_id": str(current.server_id),
        "membership_id": str(current.membership_id),
        "created_by_user_id": str(current.created_by_user_id),
        "request_id": str(current.request_id),
        "reason": current.reason,
        "created_at": "2026-10-04T12:00:00Z",
        "expires_at": "2026-10-04T13:00:00Z",
        "revoked_at": None,
        "revoked_by_user_id": None,
    }
    apply.assert_awaited_once_with(
        current.server_id,
        USER_ID,
        current.membership_id,
        request_id=current.request_id,
        expires_at=current.expires_at,
        reason=current.reason,
    )


async def test_current_and_revoke_target_the_membership_and_specific_mute(
    client: AsyncClient,
) -> None:
    current = details()
    with (
        patch(
            "app.modules.community.moderation.ModerationService.current",
            new_callable=AsyncMock,
            return_value=current,
        ) as get_current,
        patch(
            "app.modules.community.moderation.ModerationService.revoke",
            new_callable=AsyncMock,
        ) as revoke,
    ):
        current_response = await client.get(
            f"{path(current)}/current",
            headers=identity(),
        )
        revoke_response = await client.delete(
            f"{path(current)}/{current.id}",
            headers=identity(),
        )

    assert current_response.status_code == 200
    assert current_response.headers["Cache-Control"] == "no-store"
    assert current_response.json()["id"] == str(current.id)
    assert revoke_response.status_code == 204
    assert revoke_response.content == b""
    assert revoke_response.headers["Cache-Control"] == "no-store"
    get_current.assert_awaited_once_with(
        current.server_id,
        USER_ID,
        current.membership_id,
    )
    revoke.assert_awaited_once_with(
        current.server_id,
        USER_ID,
        current.membership_id,
        current.id,
    )


@pytest.mark.parametrize(
    ("error", "expected_status", "expected_detail"),
    [
        (ModerationPermissionDeniedError(), 403, "Missing required permission"),
        (ModerationUnavailableError(), 404, "Member mute unavailable"),
        (ActiveMuteConflictError(), 409, "Member already has an active mute"),
        (InvalidMuteExpiryError(), 422, "Mute expiry must be in the future"),
    ],
)
async def test_expected_policy_failures_have_safe_stable_responses(
    client: AsyncClient,
    error: Exception,
    expected_status: int,
    expected_detail: str,
) -> None:
    current = details()
    with patch(
        "app.modules.community.moderation.ModerationService.apply",
        new_callable=AsyncMock,
        side_effect=error,
    ):
        response = await client.post(path(current), headers=identity(), json=body(current))

    assert response.status_code == expected_status
    assert response.json() == {"detail": expected_detail}
    assert response.headers["Cache-Control"] == "no-store"


@pytest.mark.parametrize(
    "request_body",
    [
        {"expires_at": (NOW + timedelta(hours=1)).isoformat()},
        {"request_id": str(uuid4()), "expires_at": "2026-10-04T13:00:00"},
        {
            "request_id": str(uuid4()),
            "expires_at": (NOW + timedelta(hours=1)).isoformat(),
            "reason": "x" * 501,
        },
        {
            "request_id": str(uuid4()),
            "expires_at": (NOW + timedelta(hours=1)).isoformat(),
            "actor_id": str(uuid4()),
        },
    ],
    ids=["missing-request-id", "naive-expiry", "long-reason", "trusted-actor-input"],
)
async def test_invalid_or_trusted_inputs_are_rejected_before_policy(
    client: AsyncClient,
    request_body: dict[str, str],
) -> None:
    current = details()
    with patch(
        "app.modules.community.moderation.ModerationService.apply",
        new_callable=AsyncMock,
    ) as apply:
        response = await client.post(path(current), headers=identity(), json=request_body)

    assert response.status_code == 422
    apply.assert_not_awaited()


async def test_routes_require_gateway_identity(client: AsyncClient) -> None:
    current = details()
    with patch(
        "app.modules.community.moderation.ModerationService.apply",
        new_callable=AsyncMock,
    ) as apply:
        missing = await client.post(path(current), json=body(current))
        forged = await client.post(
            path(current),
            headers={"X-User-Id": str(USER_ID)},
            json=body(current),
        )

    assert missing.status_code == 422
    assert forged.status_code == 422
    apply.assert_not_awaited()


async def test_openapi_advertises_moderation_without_trusted_body_fields(
    client: AsyncClient,
) -> None:
    response = await client.get("/openapi.json")
    assert response.status_code == 200
    schema = response.json()
    template = "/api/v1/servers/{server_id}/members/{membership_id}/mutes"
    current_template = f"{template}/current"
    revoke_template = f"{template}/{{mute_id}}"

    assert {"post"} <= schema["paths"][template].keys()
    assert {"get"} <= schema["paths"][current_template].keys()
    assert {"delete"} <= schema["paths"][revoke_template].keys()
    request_schema = schema["components"]["schemas"]["CreateMemberMuteRequest"]
    assert set(request_schema["properties"]) == {"request_id", "expires_at", "reason"}
    assert {"201", "403", "404", "409", "422"} <= schema["paths"][template]["post"][
        "responses"
    ].keys()
