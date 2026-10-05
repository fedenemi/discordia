"""Exercise staff policy, strict identity headers and the administrative HTTP contract."""

from datetime import UTC, datetime
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
from httpx import ASGITransport, AsyncClient

from app.core.config import GatewayIngressSettings
from app.core.factory import create_app
from app.db.session import get_session
from app.modules.community.administration import (
    AdministrativeActor,
    AdministrativeServerRepository,
    InvalidServerListCursorError,
    ServerListPosition,
    StaffRequiredError,
    list_administrative_servers,
)
from app.modules.community.schemas import AdminServerListResponse, AdminServerSummary


def _summary() -> AdminServerSummary:
    return AdminServerSummary(
        id=uuid4(),
        name="Discordia",
        member_count=2,
        created_at=datetime(2026, 10, 1, tzinfo=UTC),
        suspended_at=None,
    )


async def test_non_staff_is_rejected_before_cursor_or_page_read() -> None:
    repository = AsyncMock(spec=AdministrativeServerRepository)
    with pytest.raises(StaffRequiredError):
        await list_administrative_servers(
            repository, AdministrativeActor(uuid4(), False), limit=50, q="", cursor=uuid4()
        )
    repository.find_cursor.assert_not_awaited()
    repository.list_servers.assert_not_awaited()


async def test_staff_gets_lookahead_page_with_the_last_returned_server_as_cursor() -> None:
    repository = AsyncMock(spec=AdministrativeServerRepository)
    rows = [_summary(), _summary(), _summary()]
    repository.list_servers.return_value = rows
    result = await list_administrative_servers(
        repository, AdministrativeActor(uuid4(), True), limit=2, q="dis", cursor=None
    )
    assert result.servers == rows[:2]
    assert result.next_cursor == rows[1].id
    repository.find_cursor.assert_not_awaited()
    repository.list_servers.assert_awaited_once_with(2, "dis", None)


async def test_valid_cursor_is_resolved_with_the_same_search() -> None:
    repository = AsyncMock(spec=AdministrativeServerRepository)
    cursor = uuid4()
    position = ServerListPosition(cursor, datetime(2026, 10, 1, tzinfo=UTC))
    repository.find_cursor.return_value = position
    repository.list_servers.return_value = []
    result = await list_administrative_servers(
        repository, AdministrativeActor(uuid4(), True), limit=50, q="dis", cursor=cursor
    )
    assert result == AdminServerListResponse(servers=[], next_cursor=None)
    repository.find_cursor.assert_awaited_once_with(cursor, "dis")
    repository.list_servers.assert_awaited_once_with(50, "dis", position)


async def test_missing_or_filter_mismatched_cursor_never_reads_a_page() -> None:
    repository = AsyncMock(spec=AdministrativeServerRepository)
    repository.find_cursor.return_value = None
    with pytest.raises(InvalidServerListCursorError):
        await list_administrative_servers(
            repository, AdministrativeActor(uuid4(), True), limit=50, q="dis", cursor=uuid4()
        )
    repository.list_servers.assert_not_awaited()


@pytest.fixture
def administrative_app():
    app = create_app()
    session = AsyncMock()

    async def fake_session():
        yield session

    app.dependency_overrides[get_session] = fake_session
    return app, session


async def test_admin_route_precedes_uuid_route_and_returns_minimal_uncacheable_data(
    administrative_app,
) -> None:
    app, _ = administrative_app
    actor_id = uuid4()
    summary = _summary()
    repository = AsyncMock(spec=AdministrativeServerRepository)
    repository.list_servers.return_value = [summary]
    with patch(
        "app.modules.community.router.SqlAlchemyAdministrativeServerRepository",
        return_value=repository,
    ):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            response = await client.get(
                "/api/v1/servers/admin",
                params={"q": "  DIS  ", "limit": 2},
                headers={"X-Discordia-User-Id": str(actor_id), "X-Discordia-Is-Staff": "true"},
            )
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == {"servers": [summary.model_dump(mode="json")], "next_cursor": None}
    repository.list_servers.assert_awaited_once_with(2, "DIS", None)


@pytest.mark.parametrize("staff", [None, "True", "1", "yes", "", "true,false"])
async def test_missing_or_noncanonical_staff_header_is_rejected_without_database_read(
    administrative_app,
    staff,
) -> None:
    app, session = administrative_app
    headers = {"X-Discordia-User-Id": str(uuid4())}
    if staff is not None:
        headers["X-Discordia-Is-Staff"] = staff
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get("/api/v1/servers/admin", headers=headers)
    assert response.status_code == 401
    assert response.headers["cache-control"] == "no-store"
    session.execute.assert_not_awaited()


async def test_duplicate_staff_header_is_rejected(administrative_app) -> None:
    app, session = administrative_app
    headers = [
        ("X-Discordia-User-Id", str(uuid4())),
        ("X-Discordia-Is-Staff", "true"),
        ("X-Discordia-Is-Staff", "true"),
    ]
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get("/api/v1/servers/admin", headers=headers)
    assert response.status_code == 401
    session.execute.assert_not_awaited()


async def test_valid_non_staff_identity_is_forbidden_and_not_queried(administrative_app) -> None:
    app, session = administrative_app
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get(
            "/api/v1/servers/admin",
            headers={"X-Discordia-User-Id": str(uuid4()), "X-Discordia-Is-Staff": "false"},
        )
    assert response.status_code == 403
    assert response.headers["cache-control"] == "no-store"
    session.execute.assert_not_awaited()


@pytest.mark.parametrize(
    "params",
    [{"limit": 0}, {"limit": 101}, {"cursor": "invalid"}, {"q": "x" * 101}, {"unknown": 1}],
)
async def test_invalid_query_is_uncacheable_and_not_queried(administrative_app, params) -> None:
    app, session = administrative_app
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get(
            "/api/v1/servers/admin",
            params=params,
            headers={"X-Discordia-User-Id": str(uuid4()), "X-Discordia-Is-Staff": "true"},
        )
    assert response.status_code == 422
    assert response.headers["cache-control"] == "no-store"
    session.execute.assert_not_awaited()


async def test_stale_cursor_error_is_mapped_globally(administrative_app) -> None:
    app, _ = administrative_app
    repository = AsyncMock(spec=AdministrativeServerRepository)
    repository.find_cursor.return_value = None
    with patch(
        "app.modules.community.router.SqlAlchemyAdministrativeServerRepository",
        return_value=repository,
    ):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            response = await client.get(
                "/api/v1/servers/admin",
                params={"cursor": str(uuid4())},
                headers={"X-Discordia-User-Id": str(uuid4()), "X-Discordia-Is-Staff": "true"},
            )
    assert response.status_code == 422
    assert response.json() == {"detail": "Invalid server list cursor"}
    assert response.headers["cache-control"] == "no-store"


async def test_direct_caller_cannot_forge_staff_when_ingress_is_protected(settings) -> None:
    settings.gateway = GatewayIngressSettings(service_credential="administration-test-only")
    app = create_app(settings)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get(
            "/api/v1/servers/admin",
            headers={"X-Discordia-User-Id": str(uuid4()), "X-Discordia-Is-Staff": "true"},
        )
    assert response.status_code == 401
    assert response.json()["code"] == "invalid_gateway"


def test_openapi_documents_query_and_minimal_summary() -> None:
    schema = create_app().openapi()
    endpoint = schema["paths"]["/api/v1/servers/admin"]["get"]
    assert {parameter["name"] for parameter in endpoint["parameters"]} == {
        "q",
        "limit",
        "cursor",
        "X-Discordia-User-Id",
        "X-Discordia-Is-Staff",
    }
    assert set(schema["components"]["schemas"]["AdminServerSummary"]["properties"]) == {
        "id",
        "name",
        "member_count",
        "created_at",
        "suspended_at",
    }
