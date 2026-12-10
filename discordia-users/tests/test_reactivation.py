"""Verify administrative reactivation policy and its non-cacheable HTTP contract."""

from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
from httpx import ASGITransport, AsyncClient

from app.core.config import GatewayIngressSettings
from app.core.factory import create_app
from app.db.session import get_session
from app.modules.identity.administration.service import (
    AccountReactivationRepository,
    AdministrativeAccountNotFoundError,
    AdministrativeActor,
    LockedAdministrativeAccount,
    StaffRequiredError,
    reactivate_account,
)


@pytest.fixture
def repository():
    result = AsyncMock(spec=AccountReactivationRepository)
    result.lock_account.return_value = LockedAdministrativeAccount("suspended", 5)
    result.revoke_sessions.return_value = [uuid4(), uuid4()]
    return result


async def test_non_staff_denied_before_transaction_or_target_discovery(repository):
    with pytest.raises(StaffRequiredError):
        await reactivate_account(repository, AdministrativeActor(uuid4(), False), uuid4())
    repository.transaction.assert_not_called()
    repository.lock_account.assert_not_awaited()


async def test_unknown_target_does_not_write(repository):
    repository.lock_account.return_value = None
    with pytest.raises(AdministrativeAccountNotFoundError):
        await reactivate_account(repository, AdministrativeActor(uuid4(), True), uuid4())
    repository.activate_account.assert_not_awaited()
    repository.record_reactivation.assert_not_called()


async def test_active_target_preserves_sessions_and_history(repository):
    repository.lock_account.return_value = LockedAdministrativeAccount("active", 6)
    await reactivate_account(repository, AdministrativeActor(uuid4(), True), uuid4())
    repository.activate_account.assert_not_awaited()
    repository.revoke_sessions.assert_not_awaited()
    repository.record_reactivation.assert_not_called()
    repository.add_revocation_event.assert_not_called()


@pytest.mark.parametrize("remaining_sessions", [0, 2])
async def test_transition_attributes_audit_and_only_new_revocations(repository, remaining_sessions):
    actor = AdministrativeActor(uuid4(), True)
    target = uuid4()
    sessions = [uuid4() for _ in range(remaining_sessions)]
    repository.revoke_sessions.return_value = sessions
    await reactivate_account(repository, actor, target)
    repository.lock_account.assert_awaited_once_with(target)
    changed_at = repository.activate_account.call_args.args[1]
    assert changed_at.tzinfo is not None
    repository.revoke_sessions.assert_awaited_once_with(target, changed_at)
    repository.record_reactivation.assert_called_once_with(target, actor.user_id, 6, changed_at)
    assert repository.add_revocation_event.call_count == remaining_sessions
    for session_id in sessions:
        repository.add_revocation_event.assert_any_call(target, session_id, changed_at)


async def test_write_failure_exits_transaction_with_error(repository):
    repository.revoke_sessions.side_effect = RuntimeError("test-only-write-failure")
    with pytest.raises(RuntimeError, match="test-only-write-failure"):
        await reactivate_account(repository, AdministrativeActor(uuid4(), True), uuid4())
    context = repository.transaction.return_value
    assert context.__aexit__.call_args.args[0] is RuntimeError
    repository.record_reactivation.assert_not_called()


def identity(staff="true"):
    return {"X-Discordia-User-Id": str(uuid4()), "X-Discordia-Is-Staff": staff}


@pytest.fixture
def reactivation_app(settings, repository):
    app = create_app(settings)
    session = AsyncMock()

    async def fake_session():
        yield session

    app.dependency_overrides[get_session] = fake_session
    with patch(
        "app.modules.identity.administration.router.SqlAlchemyAccountReactivationRepository",
        return_value=repository,
    ):
        yield app, session


async def test_http_success_has_no_body_and_no_cache(reactivation_app, repository):
    app, _ = reactivation_app
    target = uuid4()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(
            f"/api/v1/users/admin/{target}/reactivations", headers=identity()
        )
    assert response.status_code == 204 and response.content == b""
    assert response.headers["cache-control"] == "no-store"
    repository.lock_account.assert_awaited_once_with(target)


@pytest.mark.parametrize(
    "case", ["missing", "duplicate", "invalid-staff", "invalid-user", "non-staff"]
)
async def test_http_rejects_untrusted_or_non_staff_identity(reactivation_app, repository, case):
    app, _ = reactivation_app
    headers = list(identity().items())
    if case == "missing":
        headers = []
    elif case == "duplicate":
        headers.append(headers[1])
    elif case == "invalid-staff":
        headers[1] = ("X-Discordia-Is-Staff", "True")
    elif case == "invalid-user":
        headers[0] = ("X-Discordia-User-Id", "invalid")
    else:
        headers[1] = ("X-Discordia-Is-Staff", "false")
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(
            f"/api/v1/users/admin/{uuid4()}/reactivations", headers=headers
        )
    assert response.status_code == (403 if case == "non-staff" else 401)
    assert response.headers["cache-control"] == "no-store"
    repository.transaction.assert_not_called()


@pytest.mark.parametrize("missing", [False, True])
async def test_http_target_errors_are_safe(reactivation_app, repository, missing):
    app, _ = reactivation_app
    repository.lock_account.return_value = None
    target = str(uuid4()) if missing else "invalid"
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(
            f"/api/v1/users/admin/{target}/reactivations", headers=identity()
        )
    assert response.status_code == (404 if missing else 422)
    assert response.headers["cache-control"] == "no-store"
    if missing:
        assert response.json() == {"detail": "Account not found"}
    else:
        assert response.json()["code"] == "invalid_request"
        repository.transaction.assert_not_called()


async def test_direct_forged_identity_requires_ingress_credential(settings):
    settings.gateway = GatewayIngressSettings(service_credential="reactivation-test-only")
    app = create_app(settings)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(
            f"/api/v1/users/admin/{uuid4()}/reactivations", headers=identity()
        )
    assert response.status_code == 401 and response.json()["code"] == "invalid_gateway"


def test_openapi_exposes_staff_operation_without_credentials_or_response_body(settings):
    operation = create_app(settings).openapi()["paths"][
        "/api/v1/users/admin/{user_id}/reactivations"
    ]["post"]
    assert set(operation["responses"]) == {"204", "401", "403", "404", "422"}
    assert "content" not in operation["responses"]["204"]
    assert "requestBody" not in operation
