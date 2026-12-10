"""Check staff policy, safe failure responses and the public incident input boundary."""

from datetime import UTC, datetime
from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import pytest
from pydantic import ValidationError
from sqlalchemy.exc import SQLAlchemyError

from app.core.factory import create_app
from app.modules.platform_status.router import get_repository
from app.modules.platform_status.schemas import Incident, PublishIncident, StatusSnapshot
from app.modules.platform_status.service import IncidentConflict, IncidentNotFound, declared_state


def command(**changes):
    return {
        "id": str(uuid4()),
        "title": "Calls delayed",
        "description": "We are investigating.",
        "kind": "degraded",
        "services": ["communications"],
        **changes,
    }


@pytest.mark.parametrize(
    "changes",
    [
        {"title": " "},
        {"title": "x" * 121},
        {"description": "x" * 2001},
        {"description": "bad\x00text"},
        {"services": []},
        {"services": ["arbitrary-url"]},
        {"services": ["users", "users"]},
        {"kind": "operational"},
        {"extra": True},
    ],
)
def test_reject_invalid_publication(changes):
    with pytest.raises(ValidationError):
        PublishIncident.model_validate(command(**changes))


def test_status_precedence():
    assert declared_state(0, False) == "operational"
    assert declared_state(2, False) == "maintenance"
    assert declared_state(2, True) == "degraded"


async def test_auth_policy_and_non_cacheable_safe_failures(settings):
    app = create_app(settings)
    repository = AsyncMock()
    repository.snapshot.return_value = StatusSnapshot(
        status="operational", active_count=0, incidents=[], next_cursor=None
    )
    app.dependency_overrides[get_repository] = lambda: repository
    headers = {"X-Discordia-User-Id": str(uuid4()), "X-Discordia-Is-Staff": "false"}
    body = command()
    incident = Incident(**body, created_at=datetime.now(UTC), resolved_at=None)
    repository.publish.return_value = incident
    repository.resolve.return_value = incident.model_copy(update={"resolved_at": datetime.now(UTC)})
    path = "/api/v1/platform-status"
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        assert (await client.get(path)).status_code == 401
        read = await client.get(path, headers=headers)
        assert read.status_code == 200 and read.headers["cache-control"] == "no-store"
        assert (
            await client.post(path + "/incidents", headers=headers, json=body)
        ).status_code == 403
        assert (
            await client.post(path + f"/incidents/{body['id']}/resolution", headers=headers)
        ).status_code == 403
        repository.publish.assert_not_awaited()
        repository.resolve.assert_not_awaited()
        staff = {**headers, "X-Discordia-Is-Staff": "true"}
        response = await client.post(path + "/incidents", headers=staff, json=body)
        assert response.status_code == 201 and "created_by" not in response.json()
        assert response.headers["cache-control"] == "no-store"
        for failure, status in [(IncidentConflict(), 409), (SQLAlchemyError("private sql"), 503)]:
            repository.publish.side_effect = failure
            response = await client.post(path + "/incidents", headers=staff, json=body)
            assert response.status_code == status and "private sql" not in response.text
        repository.resolve.side_effect = IncidentNotFound()
        assert (
            await client.post(path + f"/incidents/{body['id']}/resolution", headers=staff)
        ).status_code == 404
        repository.snapshot.side_effect = SQLAlchemyError("private sql")
        response = await client.get(path, headers=headers)
        assert response.status_code == 503 and "operational" not in response.text
        assert (await client.get(path + "?limit=51", headers=headers)).status_code == 422


async def test_gateway_credential_protects_incident_routes(settings):
    from app.core.config import GatewayIngressSettings

    settings.gateway = GatewayIngressSettings(service_credential="test-only-gateway")
    app = create_app(settings)
    repository = AsyncMock()
    app.dependency_overrides[get_repository] = lambda: repository
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        headers = {"X-Discordia-User-Id": str(uuid4()), "X-Discordia-Is-Staff": "true"}
        response = await client.post(
            "/api/v1/platform-status/incidents", headers=headers, json=command()
        )
        assert response.status_code == 401
        repository.publish.assert_not_awaited()
