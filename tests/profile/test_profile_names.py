from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient

from app.core.factory import create_app
from app.modules.profile.contracts import ProfileSummary
from app.modules.profile.router import get_profile_service
from app.modules.profile.service import ProfileService, ProfileValidationError


class NameRepository:
    def __init__(self, names):
        self.names = names
        self.queries = []

    async def find_names(self, user_ids):
        self.queries.append(user_ids)
        return {
            key: ProfileSummary(
                key, value, None if value == "Ana" else "https://images.test/bruno.png"
            )
            for key, value in self.names.items()
            if key in user_ids
        }


def name_client(settings, names):
    repository = NameRepository(names)
    service = ProfileService(repository, None)
    app = create_app(settings)
    app.dependency_overrides[get_profile_service] = lambda: service
    return TestClient(app), repository


def test_names_minimize_data_preserve_order_and_omit_unknowns(settings):
    first, second, unknown = uuid4(), uuid4(), uuid4()
    client, repository = name_client(settings, {second: "Bruno", first: "Ana"})
    with client:
        response = client.post(
            "/api/v1/users/profile-names",
            json={"user_ids": list(map(str, [first, unknown, second, first]))},
            headers={"X-Discordia-User-Id": str(uuid4())},
        )
    assert response.status_code == 200
    assert response.json() == [
        {"user_id": str(first), "name": "Ana", "avatar": None, "custom_status": ""},
        {
            "user_id": str(second),
            "name": "Bruno",
            "avatar": "https://images.test/bruno.png",
            "custom_status": "",
        },
    ]
    assert response.headers["cache-control"] == "no-store"
    assert repository.queries == [[first, unknown, second]]


@pytest.mark.parametrize("identity", [None, "not-a-uuid", str(uuid4()).upper()])
def test_names_require_canonical_gateway_identity(settings, identity):
    client, repository = name_client(settings, {})
    headers = {} if identity is None else {"X-Discordia-User-Id": identity}
    with client:
        response = client.post(
            "/api/v1/users/profile-names", json={"user_ids": [str(uuid4())]}, headers=headers
        )
    assert response.status_code == 401
    assert repository.queries == []


@pytest.mark.parametrize(
    "body",
    [
        {"user_ids": []},
        {"user_ids": [str(uuid4())] * 51},
        {"user_ids": ["invalid"]},
        {"user_ids": [str(uuid4())], "name": "search"},
        {},
    ],
)
def test_names_reject_invalid_batches_before_query(settings, body):
    client, repository = name_client(settings, {})
    with client:
        response = client.post(
            "/api/v1/users/profile-names",
            json=body,
            headers={"X-Discordia-User-Id": str(uuid4())},
        )
    assert response.status_code == 422
    assert response.headers["cache-control"] == "no-store"
    assert repository.queries == []
    assert response.json()["code"] == "invalid_request"


def test_names_accept_fifty_entries_and_all_unknown_result(settings):
    client, repository = name_client(settings, {})
    target = str(uuid4())
    with client:
        response = client.post(
            "/api/v1/users/profile-names",
            json={"user_ids": [target] * 50},
            headers={"X-Discordia-User-Id": str(uuid4())},
        )
    assert response.status_code == 200
    assert response.json() == []
    assert repository.queries == [[UUID(target)]]


@pytest.mark.parametrize("count", [0, 51])
async def test_service_bounds_even_non_http_callers(count):
    repository = NameRepository({})
    with pytest.raises(ProfileValidationError):
        await ProfileService(repository, None).get_profile_names([uuid4()] * count)
    assert repository.queries == []


def test_openapi_documents_bounded_minimal_contract(settings):
    schema = create_app(settings).openapi()
    request = schema["components"]["schemas"]["ProfileNamesRequest"]
    assert request["properties"]["user_ids"]["minItems"] == 1
    assert request["properties"]["user_ids"]["maxItems"] == 50
    assert request["additionalProperties"] is False
    result = schema["components"]["schemas"]["ProfileNameResponse"]
    assert set(result["properties"]) == {"user_id", "name", "avatar", "custom_status"}
