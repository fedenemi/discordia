"""Verify moderation-report HTTP shapes, identity, and non-cacheable failures."""

from datetime import UTC, datetime
from unittest.mock import AsyncMock, patch
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from app.core.factory import create_app
from app.db.session import get_session
from app.modules.community.reports import (
    InvalidModerationReportCursorError,
    InvalidModerationReportTargetError,
    MessageReportTarget,
    MessageReportValidationUnavailableError,
    ModerationReportDetails,
    ModerationReportDuplicateError,
    ModerationReportPermissionDeniedError,
    ModerationReportRequestConflictError,
    ModerationReportUnavailableError,
    UserReportTarget,
)

SERVER = UUID("00000000-0000-4000-8000-000000000001")
ACTOR = UUID("00000000-0000-4000-8000-000000000002")
TARGET = UUID("00000000-0000-4000-8000-000000000003")
CHANNEL = UUID("00000000-0000-4000-8000-000000000004")
MESSAGE = UUID("00000000-0000-4000-8000-000000000005")
NOW = datetime(2026, 11, 7, 12, tzinfo=UTC)
IDENTITY = {"X-Discordia-User-Id": str(ACTOR)}
PATH = f"/api/v1/servers/{SERVER}/moderation/reports"


def report(target=None, *, status="pending") -> ModerationReportDetails:
    resolved = NOW if status != "pending" else None
    return ModerationReportDetails(
        id=uuid4(),
        server_id=SERVER,
        reporter_user_id=ACTOR,
        request_id=uuid4(),
        target=target or UserReportTarget(type="user", user_id=TARGET),
        reason="Documented behavior",
        status=status,
        created_at=NOW,
        resolved_at=resolved,
        resolved_by_user_id=ACTOR if resolved else None,
    )


@pytest_asyncio.fixture
async def client():
    app = create_app()

    async def session():
        yield AsyncMock()

    app.dependency_overrides[get_session] = session
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        yield client


@pytest.mark.parametrize("created,status", [(True, 201), (False, 200)])
async def test_create_user_report_maps_strict_command(client, created, status) -> None:
    retained = report()
    body = {
        "request_id": str(retained.request_id),
        "target": {"type": "user", "user_id": str(TARGET)},
        "reason": "  Documented behavior  ",
    }
    with patch(
        "app.modules.community.reports.ModerationReportService.create",
        new_callable=AsyncMock,
        return_value=(retained, created),
    ) as create:
        response = await client.post(PATH, headers=IDENTITY, json=body)

    assert response.status_code == status
    assert response.headers["Cache-Control"] == "no-store"
    assert response.json()["target"] == {"type": "user", "user_id": str(TARGET)}
    command = create.await_args.args[2]
    assert command.request_id == retained.request_id
    assert command.user_id == TARGET
    assert command.reason == "Documented behavior"


async def test_create_message_report_never_accepts_client_author_metadata(client) -> None:
    target = MessageReportTarget(
        type="message",
        channel_id=CHANNEL,
        message_id=MESSAGE,
        author_user_id=TARGET,
        message_created_at=NOW,
    )
    retained = report(target)
    body = {
        "request_id": str(retained.request_id),
        "target": {
            "type": "message",
            "channel_id": str(CHANNEL),
            "message_id": str(MESSAGE),
        },
        "reason": retained.reason,
    }
    with patch(
        "app.modules.community.reports.ModerationReportService.create",
        new_callable=AsyncMock,
        return_value=(retained, True),
    ):
        response = await client.post(PATH, headers=IDENTITY, json=body)
    assert response.status_code == 201
    assert response.json()["target"]["author_user_id"] == str(TARGET)

    response = await client.post(
        PATH,
        headers=IDENTITY,
        json={**body, "target": {**body["target"], "author_user_id": str(TARGET)}},
    )
    assert response.status_code == 422
    assert response.json() == {"detail": "Invalid moderation report request"}
    assert response.headers["Cache-Control"] == "no-store"


@pytest.mark.parametrize(
    "changes",
    [
        {"reason": " "},
        {"reason": "x" * 501},
        {"reason": "private\x00reason"},
        {"target": {"type": "user", "user_id": "bad"}},
        {"extra": "forbidden"},
    ],
)
async def test_invalid_create_is_safe_and_does_not_echo_reason(client, changes) -> None:
    body = {
        "request_id": str(uuid4()),
        "target": {"type": "user", "user_id": str(TARGET)},
        "reason": "reason",
    }
    with patch("app.modules.community.reports.ModerationReportService.create") as create:
        response = await client.post(PATH, headers=IDENTITY, json=body | changes)
    assert response.status_code == 422
    assert response.json() == {"detail": "Invalid moderation report request"}
    assert response.headers["Cache-Control"] == "no-store"
    create.assert_not_called()


async def test_list_returns_exact_pending_envelope(client) -> None:
    retained = report()
    with patch(
        "app.modules.community.reports.ModerationReportService.list_pending",
        new_callable=AsyncMock,
        return_value=([retained], retained.id),
    ) as listing:
        response = await client.get(
            PATH,
            headers=IDENTITY,
            params={"limit": 1, "cursor": str(retained.id)},
        )
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "no-store"
    assert set(response.json()) == {"server_id", "reports", "next_cursor"}
    assert len(response.json()["reports"]) == 1
    listing.assert_awaited_once_with(SERVER, ACTOR, limit=1, cursor=retained.id)


@pytest.mark.parametrize(
    ("error", "status", "detail"),
    [
        (ModerationReportPermissionDeniedError(), 403, "Missing required permission"),
        (ModerationReportUnavailableError(), 404, "moderation_report_unavailable"),
        (ModerationReportDuplicateError(), 409, "report_already_pending"),
        (ModerationReportRequestConflictError(), 409, "report_request_conflict"),
        (InvalidModerationReportTargetError(), 422, "invalid_report_target"),
        (
            MessageReportValidationUnavailableError(),
            503,
            "message_report_validation_unavailable",
        ),
    ],
)
async def test_domain_failures_are_stable_and_non_cacheable(client, error, status, detail) -> None:
    with patch(
        "app.modules.community.reports.ModerationReportService.create",
        new_callable=AsyncMock,
        side_effect=error,
    ):
        response = await client.post(
            PATH,
            headers=IDENTITY,
            json={
                "request_id": str(uuid4()),
                "target": {"type": "user", "user_id": str(TARGET)},
                "reason": "Documented behavior",
            },
        )

    assert response.status_code == status
    assert response.json() == {"detail": detail}
    assert response.headers["Cache-Control"] == "no-store"


async def test_invalid_cursor_is_stable_and_non_cacheable(client) -> None:
    with patch(
        "app.modules.community.reports.ModerationReportService.list_pending",
        new_callable=AsyncMock,
        side_effect=InvalidModerationReportCursorError(),
    ):
        response = await client.get(PATH, headers=IDENTITY, params={"cursor": str(uuid4())})

    assert response.status_code == 422
    assert response.json() == {"detail": "invalid_moderation_report_cursor"}
    assert response.headers["Cache-Control"] == "no-store"


async def test_resolve_maps_only_terminal_status(client) -> None:
    retained = report(status="reviewed")
    path = f"{PATH}/{retained.id}"
    with patch(
        "app.modules.community.reports.ModerationReportService.resolve",
        new_callable=AsyncMock,
        return_value=retained,
    ) as resolve:
        response = await client.patch(path, headers=IDENTITY, json={"status": "reviewed"})
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "no-store"
    resolve.assert_awaited_once_with(SERVER, ACTOR, retained.id, "reviewed")

    response = await client.patch(path, headers=IDENTITY, json={"status": "pending"})
    assert response.status_code == 422
    assert response.json() == {"detail": "Invalid moderation report request"}


async def test_openapi_documents_all_three_operations(client) -> None:
    paths = (await client.get("/openapi.json")).json()["paths"]
    assert {"get", "post"} <= set(paths["/api/v1/servers/{server_id}/moderation/reports"])
    assert "patch" in paths["/api/v1/servers/{server_id}/moderation/reports/{report_id}"]
