import importlib
import logging
import sys
from unittest.mock import Mock
from uuid import UUID

import pytest
from fastapi.testclient import TestClient

from app.core import logs
from app.core.config import Settings
from app.core.factory import create_app
from app.core.request_context import (
    RequestIdMiddleware,
    _request_id,
    current_request_id,
    resolve_request_id,
)
from app.modules.identity.sessions.login import InvalidCredentialsError
from app.modules.identity.sessions.router import get_login_service

GATEWAY_REQUEST_ID = "3f0c9d3e-8a47-4f0e-9a52-6a1d1b0e7c11"


def is_uuid4(value: str) -> bool:
    return UUID(value).version == 4 and str(UUID(value)) == value


def http_scope(*request_ids: bytes) -> dict:
    return {
        "type": "http",
        "path": "/",
        "headers": [(b"x-request-id", value) for value in request_ids],
    }


async def no_request() -> dict:
    return {"type": "http.request", "body": b"", "more_body": False}


@pytest.mark.parametrize("accepted", [GATEWAY_REQUEST_ID, "abc.DEF_123-x", "a" * 8, "a" * 128])
def test_one_well_formed_identifier_is_accepted(accepted: str) -> None:
    assert resolve_request_id([accepted.encode()]) == accepted


@pytest.mark.parametrize(
    "rejected",
    [
        [],
        [b"short"],
        [b"a" * 129],
        [b"has space inside"],
        [b'line\r\nbreak{"level":"ERROR"}'],
        [b"someone@example.com"],
        ["identificación".encode()],
        [GATEWAY_REQUEST_ID.encode(), GATEWAY_REQUEST_ID.encode()],
    ],
)
def test_missing_malformed_or_repeated_identifier_is_replaced_by_a_uuid4(
    rejected: list[bytes],
) -> None:
    resolved = resolve_request_id(rejected)

    assert is_uuid4(resolved)
    assert all(resolved.encode() != value for value in rejected)


def test_gateway_identifier_is_returned_in_the_response_header(settings: Settings) -> None:
    with TestClient(create_app(settings)) as client:
        response = client.get("/livez", headers={"X-Request-ID": GATEWAY_REQUEST_ID})

    assert response.status_code == 200
    assert response.headers["x-request-id"] == GATEWAY_REQUEST_ID


def test_request_without_identifier_receives_a_generated_one(settings: Settings) -> None:
    with TestClient(create_app(settings)) as client:
        first = client.get("/livez")
        second = client.get("/livez", headers={"X-Request-ID": "bad id"})

    assert is_uuid4(first.headers["x-request-id"])
    assert is_uuid4(second.headers["x-request-id"])
    assert first.headers["x-request-id"] != second.headers["x-request-id"]


def test_credential_rejections_are_correlated_too(settings: Settings) -> None:
    with TestClient(create_app(settings)) as client:
        response = client.post(
            "/internal/v1/account-existence",
            headers={"X-Request-ID": GATEWAY_REQUEST_ID},
            json={},
        )

    assert response.status_code == 401
    assert response.json()["code"] == "invalid_service"
    assert response.headers["x-request-id"] == GATEWAY_REQUEST_ID


@pytest.mark.asyncio
async def test_identifier_is_bound_during_the_request_and_cleared_after_it() -> None:
    seen: list[str | None] = []
    sent: list[dict] = []

    async def application(scope, receive, send) -> None:
        seen.append(current_request_id())
        await send({"type": "http.response.start", "status": 204, "headers": []})
        await send({"type": "http.response.body", "body": b""})

    async def send(message: dict) -> None:
        sent.append(message)

    await RequestIdMiddleware(application)(
        http_scope(GATEWAY_REQUEST_ID.encode()), no_request, send
    )

    assert seen == [GATEWAY_REQUEST_ID]
    assert current_request_id() is None
    assert sent[0]["headers"] == [(b"x-request-id", GATEWAY_REQUEST_ID.encode())]


@pytest.mark.asyncio
async def test_application_cannot_return_a_different_identifier() -> None:
    sent: list[dict] = []

    async def application(scope, receive, send) -> None:
        headers = [(b"X-Request-Id", b"chosen-by-handler"), (b"content-length", b"0")]
        await send({"type": "http.response.start", "status": 200, "headers": headers})

    async def send(message: dict) -> None:
        sent.append(message)

    await RequestIdMiddleware(application)(
        http_scope(GATEWAY_REQUEST_ID.encode()), no_request, send
    )

    assert sent[0]["headers"] == [
        (b"content-length", b"0"),
        (b"x-request-id", GATEWAY_REQUEST_ID.encode()),
    ]


@pytest.mark.asyncio
async def test_identifier_stays_bound_for_the_server_error_line_when_the_request_fails() -> None:
    async def application(scope, receive, send) -> None:
        raise RuntimeError("handler failed")

    with pytest.raises(RuntimeError):
        await RequestIdMiddleware(application)(
            http_scope(GATEWAY_REQUEST_ID.encode()), no_request, Mock()
        )

    assert current_request_id() == GATEWAY_REQUEST_ID
    _request_id.set(None)


@pytest.mark.asyncio
async def test_non_http_scopes_pass_through_unbound() -> None:
    seen: list[str | None] = []

    async def application(scope, receive, send) -> None:
        seen.append(current_request_id())

    await RequestIdMiddleware(application)({"type": "lifespan"}, no_request, Mock())

    assert seen == [None]


def test_log_lines_written_while_handling_a_request_carry_its_identifier(
    settings: Settings, caplog: pytest.LogCaptureFixture
) -> None:
    class RejectingLoginService:
        async def establish(self, _command):
            raise InvalidCredentialsError

    class RequestIdRecorder(logging.Handler):
        def __init__(self) -> None:
            super().__init__()
            self.lines: list[tuple[str, str | None]] = []

        def emit(self, record: logging.LogRecord) -> None:
            self.lines.append((record.getMessage(), current_request_id()))

    recorder = RequestIdRecorder()
    application = create_app(settings)
    application.dependency_overrides[get_login_service] = lambda: RejectingLoginService()
    caplog.set_level(logging.INFO, logger="app")
    logging.getLogger("app").addHandler(recorder)
    try:
        with TestClient(application) as client:
            client.post(
                "/api/v1/users/sessions",
                headers={"X-Request-ID": GATEWAY_REQUEST_ID},
                json={
                    "email": "user@example.test",
                    "password": "candidate-password",
                    "refresh_token_delivery": "body",
                },
            )
    finally:
        logging.getLogger("app").removeHandler(recorder)

    assert ("Password login rejected", GATEWAY_REQUEST_ID) in recorder.lines
    assert ("Users application started", None) in recorder.lines


def test_entrypoint_configures_logging_from_log_level_before_building_the_app(
    monkeypatch,
) -> None:
    configure = Mock()
    monkeypatch.setattr(logs, "configure_logging", configure)
    monkeypatch.setenv("LOG_LEVEL", "warning")
    sys.modules.pop("app.main", None)

    main = importlib.import_module("app.main")

    configure.assert_called_once_with("WARNING")
    assert main.app.title
    sys.modules.pop("app.main", None)


def test_entrypoint_refuses_to_start_with_an_unknown_log_level(monkeypatch) -> None:
    monkeypatch.setattr(logs, "configure_logging", Mock())
    monkeypatch.setenv("LOG_LEVEL", "LOUD")
    sys.modules.pop("app.main", None)

    with pytest.raises(ValueError):
        importlib.import_module("app.main")

    sys.modules.pop("app.main", None)
