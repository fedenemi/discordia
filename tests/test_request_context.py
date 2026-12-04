"""Verify request identifier acceptance, binding, echo and cleanup."""

import json
import re
from unittest.mock import AsyncMock
from uuid import UUID

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core import factory
from app.core.config import GatewayIngressSettings, Settings
from app.core.log_config import configure_logging
from app.core.request_context import (
    REQUEST_ID_HEADER,
    RequestIdMiddleware,
    accepted_request_id,
    bound_request_id,
    current_request_id,
)

UUID4 = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")


@pytest.mark.parametrize(
    "value",
    ["abcdefgh", "9f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f", "trace.id_with-dots.123", "a" * 128],
)
def test_sane_tokens_are_accepted(value: str) -> None:
    assert accepted_request_id(value) == value


@pytest.mark.parametrize(
    "value",
    [
        None,
        "",
        "short",
        "a" * 129,
        "has space1",
        "uuid#12345",
        "line\nbreak1",
        "abcdefgh\n",
        "ñandú-12",
    ],
)
def test_absent_or_unsafe_values_are_treated_as_absent(value: str | None) -> None:
    assert accepted_request_id(value) is None


def test_binding_is_scoped_and_restores_the_previous_value() -> None:
    assert current_request_id() is None
    with bound_request_id("outer-request"):
        with bound_request_id(None):
            assert current_request_id() is None
        assert current_request_id() == "outer-request"
    assert current_request_id() is None


@pytest.fixture
def client() -> TestClient:
    application = FastAPI()
    application.add_middleware(RequestIdMiddleware)

    @application.get("/bound")
    async def bound() -> dict[str, str | None]:
        return {"request_id": current_request_id()}

    @application.get("/failing")
    async def failing() -> None:
        raise RuntimeError("unexpected")

    return TestClient(application, raise_server_exceptions=False)


def test_gateway_identifier_is_bound_and_echoed(client: TestClient) -> None:
    response = client.get("/bound", headers={REQUEST_ID_HEADER: "kong-request-0001"})

    assert response.json() == {"request_id": "kong-request-0001"}
    assert response.headers[REQUEST_ID_HEADER] == "kong-request-0001"
    assert current_request_id() is None


@pytest.mark.parametrize("headers", [{}, {REQUEST_ID_HEADER: "bad id!"}, {REQUEST_ID_HEADER: "x"}])
def test_missing_or_unsafe_identifier_is_replaced_by_a_uuid4(client: TestClient, headers) -> None:
    first = client.get("/bound", headers=headers)
    second = client.get("/bound", headers=headers)

    generated = first.headers[REQUEST_ID_HEADER]
    assert UUID4.fullmatch(generated) and UUID(generated).version == 4
    assert first.json() == {"request_id": generated}
    assert second.headers[REQUEST_ID_HEADER] != generated


@pytest.mark.usefixtures("restore_logging")
def test_unhandled_error_is_logged_with_the_identifier_and_still_answers_500(
    client: TestClient, capsys
) -> None:
    configure_logging("INFO")

    response = client.get("/failing?q=private", headers={REQUEST_ID_HEADER: "kong-request-0002"})

    assert response.status_code == 500
    records = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    (record,) = [item for item in records if item["logger"] == "app.core.request_context"]
    assert record["level"] == "ERROR"
    assert record["request_id"] == "kong-request-0002"
    assert record["message"] == "Unhandled error method=GET path=/failing"
    assert "RuntimeError: unexpected" in record["exception"]
    assert current_request_id() is None


@pytest.mark.usefixtures("restore_logging")
def test_application_echoes_the_identifier_even_when_the_gateway_check_rejects(
    monkeypatch, settings: Settings
) -> None:
    monkeypatch.setattr(factory, "create_database_engine", lambda _: AsyncMock())
    monkeypatch.setattr(factory, "create_session_factory", lambda _: object())
    guarded = settings.model_copy(
        update={"gateway": GatewayIngressSettings(service_credential="request-id-test-only")}
    )

    with TestClient(factory.create_app(guarded)) as client:
        rejected = client.get("/api/v1/servers", headers={REQUEST_ID_HEADER: "kong-request-0003"})
        probe = client.get("/livez")

    assert rejected.status_code == 401
    assert rejected.headers[REQUEST_ID_HEADER] == "kong-request-0003"
    assert UUID(probe.headers[REQUEST_ID_HEADER]).version == 4
