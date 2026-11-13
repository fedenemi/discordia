"""Exercise staff dossier policy, evidence bounds and the non-cacheable HTTP contract."""

from contextlib import asynccontextmanager
from datetime import UTC, datetime
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
from httpx import ASGITransport, AsyncClient

from app.core.factory import create_app
from app.db.session import get_session
from app.modules.community.administration import AdministrativeActor, StaffRequiredError
from app.modules.community.investigation import (
    InvestigationRepository,
    InvestigationServerNotFoundError,
    read_server_investigation,
    read_user_investigation,
)
from app.modules.community.investigation_schemas import (
    InvestigationAuditEntryResponse,
    InvestigationServer,
    UserMembershipSummary,
)
from app.modules.community.moderation_audit_schemas import ModerationAuditEntryResponse
from app.modules.community.report_schemas import ModerationReportResponse

NOW = datetime(2026, 11, 1, tzinfo=UTC)


def repository() -> AsyncMock:
    fake = AsyncMock(spec=InvestigationRepository)
    events: list[str] = []

    @asynccontextmanager
    async def snapshot():
        events.append("begin")
        try:
            yield
        finally:
            events.append("end")

    fake.snapshot = snapshot
    fake.events = events
    return fake


def server() -> InvestigationServer:
    return InvestigationServer(
        id=uuid4(),
        name="Study",
        created_at=NOW,
        suspended_at=None,
        member_count=3,
        owner_user_id=uuid4(),
    )


def report(server_id=None) -> ModerationReportResponse:
    return ModerationReportResponse(
        id=uuid4(),
        server_id=server_id or uuid4(),
        reporter_user_id=uuid4(),
        request_id=uuid4(),
        target={"type": "user", "user_id": uuid4()},
        reason="Spam",
        status="reviewed",
        created_at=NOW,
        resolved_at=NOW,
        resolved_by_user_id=uuid4(),
    )


def action(**extra):
    model = InvestigationAuditEntryResponse if extra else ModerationAuditEntryResponse
    return model(
        id=uuid4(),
        action="user_banned",
        actor_user_id=uuid4(),
        target_user_id=uuid4(),
        occurred_at=NOW,
        channel_id=None,
        message_id=None,
        **extra,
    )


def membership() -> UserMembershipSummary:
    return UserMembershipSummary(
        server_id=uuid4(), server_name="Study", joined_at=NOW, is_owner=False, suspended_at=NOW
    )


@pytest.mark.parametrize("reader", [read_server_investigation, read_user_investigation])
async def test_non_staff_cannot_probe_any_dossier(reader) -> None:
    fake = repository()
    with pytest.raises(StaffRequiredError):
        await reader(fake, AdministrativeActor(uuid4(), False), uuid4())
    assert fake.events == []
    fake.find_server.assert_not_awaited()
    fake.list_user_memberships.assert_not_awaited()


async def test_absent_server_stops_before_reading_evidence() -> None:
    fake = repository()
    fake.find_server.return_value = None
    with pytest.raises(InvestigationServerNotFoundError):
        await read_server_investigation(fake, AdministrativeActor(uuid4(), True), uuid4())
    fake.list_server_reports.assert_not_awaited()
    assert fake.events == ["begin", "end"]


@pytest.mark.parametrize("size", [0, 20, 21])
async def test_server_dossier_bounds_each_evidence_list(size) -> None:
    fake = repository()
    found = server()
    fake.find_server.return_value = found
    fake.list_server_reports.return_value = [report(found.id) for _ in range(size)]
    fake.list_server_actions.return_value = [action() for _ in range(size)]
    result = await read_server_investigation(fake, AdministrativeActor(uuid4(), True), found.id)
    fake.list_server_reports.assert_awaited_once_with(found.id, 21)
    fake.list_server_actions.assert_awaited_once_with(found.id, 21)
    assert result.server == found
    assert len(result.reports) == len(result.moderation_actions) == min(size, 20)
    assert result.more_reports is result.more_moderation_actions is (size > 20)
    assert fake.events == ["begin", "end"]


@pytest.mark.parametrize(("memberships", "evidence"), [(0, 0), (50, 20), (51, 21)])
async def test_user_dossier_bounds_memberships_and_evidence(memberships, evidence) -> None:
    fake = repository()
    user_id = uuid4()
    fake.list_user_memberships.return_value = [membership() for _ in range(memberships)]
    fake.list_user_reports.return_value = [report() for _ in range(evidence)]
    fake.list_user_actions.return_value = [action(server_id=uuid4()) for _ in range(evidence)]
    result = await read_user_investigation(fake, AdministrativeActor(uuid4(), True), user_id)
    fake.list_user_memberships.assert_awaited_once_with(user_id, 51)
    fake.list_user_reports.assert_awaited_once_with(user_id, 21)
    fake.list_user_actions.assert_awaited_once_with(user_id, 21)
    assert result.user_id == user_id
    assert len(result.memberships) == min(memberships, 50)
    assert result.more_memberships is (memberships > 50)
    assert len(result.reports) == len(result.moderation_actions) == min(evidence, 20)
    assert result.more_reports is result.more_moderation_actions is (evidence > 20)


@pytest.fixture
def http_app():
    app = create_app()
    session = AsyncMock()

    async def fake_session():
        yield session

    app.dependency_overrides[get_session] = fake_session
    return app, session


def headers(staff: str = "true") -> dict[str, str]:
    return {"X-Discordia-User-Id": str(uuid4()), "X-Discordia-Is-Staff": staff}


async def test_server_dossier_http_contract(http_app) -> None:
    app, _ = http_app
    fake = repository()
    found = server()
    fake.find_server.return_value = found
    fake.list_server_reports.return_value = [report(found.id)]
    fake.list_server_actions.return_value = [action()]
    with patch(
        "app.modules.community.investigation_router.SqlAlchemyInvestigationRepository",
        return_value=fake,
    ):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            response = await client.get(
                f"/api/v1/servers/admin/{found.id}/investigation", headers=headers()
            )
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    body = response.json()
    assert set(body) == {
        "server",
        "reports",
        "more_reports",
        "moderation_actions",
        "more_moderation_actions",
    }
    assert body["server"] == found.model_dump(mode="json")
    assert body["reports"][0]["reason"] == "Spam"


async def test_user_dossier_http_contract(http_app) -> None:
    app, _ = http_app
    fake = repository()
    user_id = uuid4()
    entry = action(server_id=uuid4())
    fake.list_user_memberships.return_value = [membership()]
    fake.list_user_reports.return_value = []
    fake.list_user_actions.return_value = [entry]
    with patch(
        "app.modules.community.investigation_router.SqlAlchemyInvestigationRepository",
        return_value=fake,
    ):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            response = await client.get(
                f"/api/v1/servers/admin/users/{user_id}/investigation", headers=headers()
            )
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    body = response.json()
    assert body["user_id"] == str(user_id)
    assert body["moderation_actions"] == [entry.model_dump(mode="json")]
    assert body["memberships"][0]["server_name"] == "Study"


@pytest.mark.parametrize(
    "path",
    [
        "/api/v1/servers/admin/{id}/investigation",
        "/api/v1/servers/admin/users/{id}/investigation",
    ],
)
async def test_dossier_errors_are_safe_and_noncacheable(http_app, path) -> None:
    app, session = http_app
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        denied = await client.get(path.format(id=uuid4()), headers=headers("false"))
        forged = await client.get(path.format(id=uuid4()), headers=headers("TRUE"))
        invalid = await client.get(path.format(id="private-token"), headers=headers())
    assert (denied.status_code, denied.json()) == (403, {"detail": "Platform staff required"})
    assert forged.status_code == 401
    assert (invalid.status_code, invalid.json()) == (
        422,
        {"detail": "Invalid investigation request"},
    )
    for response in (denied, forged, invalid):
        assert response.headers["cache-control"] == "no-store"
    session.execute.assert_not_awaited()


async def test_missing_server_dossier_is_a_stable_404(http_app) -> None:
    app, _ = http_app
    fake = repository()
    fake.find_server.return_value = None
    with patch(
        "app.modules.community.investigation_router.SqlAlchemyInvestigationRepository",
        return_value=fake,
    ):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            response = await client.get(
                f"/api/v1/servers/admin/{uuid4()}/investigation", headers=headers()
            )
    assert (response.status_code, response.json()) == (404, {"detail": "Server not found"})
    assert response.headers["cache-control"] == "no-store"
