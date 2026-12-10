"""Verify administrative authorization, strict ingress identity and bounded HTTP pages."""

from datetime import UTC, date, datetime
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
from httpx import ASGITransport, AsyncClient

from app.core.config import GatewayIngressSettings
from app.core.factory import create_app
from app.db.session import get_session
from app.modules.identity.administration.schemas import (
    AdminAccountAction,
    AdminUserListQuery,
    AdminUserListResponse,
    AdminUserSummary,
)
from app.modules.identity.administration.service import (
    AdministrativeAccountNotFoundError,
    AdministrativeActor,
    AdministrativeUserRepository,
    InvalidUserListCursorError,
    StaffRequiredError,
    UserInvestigationRepository,
    UserListPosition,
    list_administrative_users,
    read_user_investigation,
)


def summary():
    return AdminUserSummary(
        id=uuid4(),
        email="ada@example.test",
        name="Ada",
        status="active",
        created_at=datetime(2026, 10, 1, tzinfo=UTC),
    )


async def test_non_staff_cannot_read_accounts_or_cursor():
    repository = AsyncMock(spec=AdministrativeUserRepository)
    with pytest.raises(StaffRequiredError):
        await list_administrative_users(
            repository, AdministrativeActor(uuid4(), False), AdminUserListQuery(cursor=uuid4())
        )
    repository.find_cursor.assert_not_awaited()
    repository.list_users.assert_not_awaited()


@pytest.mark.parametrize("size", [0, 1, 2, 3])
async def test_lookahead_returns_only_page_and_last_returned_uuid(size):
    repository = AsyncMock(spec=AdministrativeUserRepository)
    rows = [summary() for _ in range(size)]
    repository.list_users.return_value = rows
    result = await list_administrative_users(
        repository, AdministrativeActor(uuid4(), True), AdminUserListQuery(limit=2)
    )
    assert result.users == rows[:2]
    assert result.next_cursor == (rows[1].id if size > 2 else None)
    repository.find_cursor.assert_not_awaited()


async def test_cursor_resolution_uses_both_filters():
    repository = AsyncMock(spec=AdministrativeUserRepository)
    cursor = uuid4()
    position = UserListPosition(cursor, datetime(2026, 10, 1, tzinfo=UTC))
    repository.find_cursor.return_value = position
    repository.list_users.return_value = []
    result = await list_administrative_users(
        repository,
        AdministrativeActor(uuid4(), True),
        AdminUserListQuery(q="ADA", status="suspended", cursor=cursor),
    )
    assert result == AdminUserListResponse(users=[], next_cursor=None)
    repository.find_cursor.assert_awaited_once_with(cursor, "ADA", "suspended")
    repository.list_users.assert_awaited_once_with(50, "ADA", "suspended", position)


async def test_invalid_anchor_prevents_page_read():
    repository = AsyncMock(spec=AdministrativeUserRepository)
    repository.find_cursor.return_value = None
    with pytest.raises(InvalidUserListCursorError):
        await list_administrative_users(
            repository, AdministrativeActor(uuid4(), True), AdminUserListQuery(cursor=uuid4())
        )
    repository.list_users.assert_not_awaited()


@pytest.fixture
def administrative_app(settings):
    app = create_app(settings)
    session = AsyncMock()

    async def fake_session():
        yield session

    app.dependency_overrides[get_session] = fake_session
    return app, session


def headers():
    return {"X-Discordia-User-Id": str(uuid4()), "X-Discordia-Is-Staff": "true"}


async def test_http_projection_normalization_and_cache_policy(administrative_app):
    app, _ = administrative_app
    repository = AsyncMock(spec=AdministrativeUserRepository)
    row = summary()
    repository.list_users.return_value = [row]
    with patch(
        "app.modules.identity.administration.router.SqlAlchemyAdministrativeUserRepository",
        return_value=repository,
    ):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            response = await client.get(
                "/api/v1/users/admin",
                params={"q": "  ADA  ", "status": "active", "limit": 2},
                headers=headers(),
            )
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == {"users": [row.model_dump(mode="json")], "next_cursor": None}
    repository.list_users.assert_awaited_once_with(2, "ADA", "active", None)


@pytest.mark.parametrize("staff", [None, "True", "1", "yes", "", "true,false"])
async def test_invalid_staff_identity_fails_closed(administrative_app, staff):
    app, session = administrative_app
    identity = headers()
    if staff is None:
        del identity["X-Discordia-Is-Staff"]
    else:
        identity["X-Discordia-Is-Staff"] = staff
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get("/api/v1/users/admin", headers=identity)
    assert response.status_code == 401
    assert response.headers["cache-control"] == "no-store"
    session.execute.assert_not_awaited()


@pytest.mark.parametrize("header", ["X-Discordia-User-Id", "X-Discordia-Is-Staff"])
async def test_duplicate_identity_headers_fail_closed(administrative_app, header):
    app, session = administrative_app
    identity = list(headers().items())
    identity.append((header, dict(identity)[header]))
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get("/api/v1/users/admin", headers=identity)
    assert response.status_code == 401
    assert response.headers["cache-control"] == "no-store"
    session.execute.assert_not_awaited()


@pytest.mark.parametrize("user_id", [None, "invalid", "00000000000040008000000000000001"])
async def test_missing_or_noncanonical_user_id_fails_closed(administrative_app, user_id):
    app, session = administrative_app
    identity = headers()
    if user_id is None:
        del identity["X-Discordia-User-Id"]
    else:
        identity["X-Discordia-User-Id"] = user_id
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get("/api/v1/users/admin", headers=identity)
    assert response.status_code == 401
    assert response.headers["cache-control"] == "no-store"
    session.execute.assert_not_awaited()


async def test_non_staff_http_denial_does_not_query_database(administrative_app):
    app, session = administrative_app
    identity = headers() | {"X-Discordia-Is-Staff": "false"}
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get("/api/v1/users/admin", headers=identity)
    assert response.status_code == 403
    assert response.json() == {"detail": "Platform staff required"}
    assert response.headers["cache-control"] == "no-store"
    session.execute.assert_not_awaited()


@pytest.mark.parametrize(
    "params",
    [
        {"limit": 0},
        {"limit": 101},
        {"cursor": "invalid"},
        {"q": "x" * 255},
        {"q": "\x00"},
        {"status": "online"},
        {"status": ""},
        {"unknown": 1},
    ],
)
async def test_invalid_query_is_safe_and_does_not_read_accounts(administrative_app, params):
    app, session = administrative_app
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get("/api/v1/users/admin", headers=headers(), params=params)
    assert response.status_code == 422
    assert response.json()["code"] == "invalid_request"
    assert response.headers["cache-control"] == "no-store"
    session.execute.assert_not_awaited()


async def test_cursor_error_is_stable_and_noncacheable(administrative_app):
    app, _ = administrative_app
    repository = AsyncMock(spec=AdministrativeUserRepository)
    repository.find_cursor.return_value = None
    with patch(
        "app.modules.identity.administration.router.SqlAlchemyAdministrativeUserRepository",
        return_value=repository,
    ):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            response = await client.get(
                "/api/v1/users/admin", headers=headers(), params={"cursor": str(uuid4())}
            )
    assert response.status_code == 422
    assert response.json() == {"detail": "Invalid user list cursor"}
    assert response.headers["cache-control"] == "no-store"


async def test_forged_direct_identity_needs_gateway_credential(settings):
    settings.gateway = GatewayIngressSettings(service_credential="administration-test-only")
    app = create_app(settings)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get("/api/v1/users/admin", headers=headers())
    assert response.status_code == 401
    assert response.json()["code"] == "invalid_gateway"
    assert response.headers["cache-control"] == "no-store"


def account_action(**overrides):
    values = {
        "id": uuid4(),
        "action": "suspended",
        "origin": "staff",
        "actor_user_id": uuid4(),
        "actor_name": "Staff",
        "created_at": datetime(2026, 10, 2, tzinfo=UTC),
    }
    return AdminAccountAction(**(values | overrides))


async def test_non_staff_cannot_probe_investigation_targets():
    repository = AsyncMock(spec=UserInvestigationRepository)
    with pytest.raises(StaffRequiredError):
        await read_user_investigation(repository, AdministrativeActor(uuid4(), False), uuid4())
    repository.find_account.assert_not_awaited()


async def test_unknown_investigation_target_reads_nothing_else():
    repository = AsyncMock(spec=UserInvestigationRepository)
    repository.find_account.return_value = None
    with pytest.raises(AdministrativeAccountNotFoundError):
        await read_user_investigation(repository, AdministrativeActor(uuid4(), True), uuid4())
    repository.list_active_days.assert_not_awaited()
    repository.list_account_actions.assert_not_awaited()


@pytest.mark.parametrize("size", [0, 20, 21])
async def test_investigation_bounds_window_and_actions(size):
    repository = AsyncMock(spec=UserInvestigationRepository)
    account = summary()
    actions = [account_action() for _ in range(size)]
    repository.find_account.return_value = account
    repository.list_active_days.return_value = [date(2026, 11, 9)]
    repository.activity_tracking_started_at.return_value = datetime(2026, 10, 1, tzinfo=UTC)
    repository.list_account_actions.return_value = actions
    result = await read_user_investigation(
        repository, AdministrativeActor(uuid4(), True), account.id
    )
    start, end = repository.list_active_days.await_args.args[1:]
    assert end == datetime.now(UTC).date() == result.activity.end_date
    assert (end - start).days == 29 and result.activity.start_date == start
    repository.list_account_actions.assert_awaited_once_with(account.id, 21)
    assert result.account == account
    assert result.account_actions == actions[:20]
    assert result.more_account_actions is (size > 20)
    assert result.activity.active_days == [date(2026, 11, 9)]


async def test_investigation_http_projection_and_cache_policy(administrative_app):
    app, _ = administrative_app
    repository = AsyncMock(spec=UserInvestigationRepository)
    account = summary()
    action = account_action(origin="bootstrap", action="staff_granted", actor_user_id=None)
    action = action.model_copy(update={"actor_name": None})
    repository.find_account.return_value = account
    repository.list_active_days.return_value = []
    repository.activity_tracking_started_at.return_value = None
    repository.list_account_actions.return_value = [action]
    with patch(
        "app.modules.identity.administration.router.SqlAlchemyUserInvestigationRepository",
        return_value=repository,
    ):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            response = await client.get(f"/api/v1/users/admin/{account.id}", headers=headers())
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    body = response.json()
    assert body["account"] == account.model_dump(mode="json")
    assert body["account_actions"] == [action.model_dump(mode="json")]
    assert body["more_account_actions"] is False
    assert set(body["activity"]) == {"start_date", "end_date", "active_days", "tracking_started_at"}
    assert "security_version" not in response.text and "reason" not in response.text


async def test_investigation_http_errors_are_stable(administrative_app):
    app, session = administrative_app
    repository = AsyncMock(spec=UserInvestigationRepository)
    repository.find_account.return_value = None
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        denied = await client.get(
            f"/api/v1/users/admin/{uuid4()}", headers=headers() | {"X-Discordia-Is-Staff": "false"}
        )
        invalid = await client.get("/api/v1/users/admin/not-a-uuid", headers=headers())
        with patch(
            "app.modules.identity.administration.router.SqlAlchemyUserInvestigationRepository",
            return_value=repository,
        ):
            missing = await client.get(f"/api/v1/users/admin/{uuid4()}", headers=headers())
    assert (denied.status_code, denied.json()) == (403, {"detail": "Platform staff required"})
    assert invalid.status_code == 422 and invalid.json()["code"] == "invalid_request"
    assert (missing.status_code, missing.json()) == (404, {"detail": "Account not found"})
    for response in (denied, invalid, missing):
        assert response.headers["cache-control"] == "no-store"
    session.execute.assert_not_awaited()


def test_openapi_documents_minimal_summary_and_filter_contract(settings):
    schema = create_app(settings).openapi()
    endpoint = schema["paths"]["/api/v1/users/admin"]["get"]
    assert {parameter["name"] for parameter in endpoint["parameters"]} == {
        "q",
        "status",
        "limit",
        "cursor",
        "X-Discordia-Is-Staff",
    }
    assert set(schema["components"]["schemas"]["AdminUserSummary"]["properties"]) == {
        "id",
        "email",
        "name",
        "status",
        "created_at",
    }
