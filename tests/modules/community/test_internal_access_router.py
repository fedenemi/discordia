"""HTTP contract tests for the internal channel-access decision provider."""

from collections.abc import AsyncIterator
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from pydantic import SecretStr

from app.core.factory import create_app
from app.db.session import get_session

AUTH_HEADER = "X-Test-Service-Authorization"
AUTH_CREDENTIAL = "test-only-internal-credential"
ENDPOINT = "/internal/v1/channel-access-decisions"
NAVIGATION_ENDPOINT = "/internal/v1/server-navigation-access-decisions"


async def test_navigation_watch_requires_service_credential(client, session_mock):
    response = await client.post(
        NAVIGATION_ENDPOINT, json={"user_id": str(uuid4()), "server_id": str(uuid4())}
    )
    assert response.status_code == 401
    session_mock.execute.assert_not_awaited()


@pytest.mark.parametrize("present", [True, False])
async def test_navigation_watch_uses_membership_without_role_queries(client, session_mock, present):
    server_id, membership_id = uuid4(), uuid4()
    result = Mock()
    result.one_or_none.return_value = (
        (server_id, membership_id, 9223372036854775807, 9007199254740993) if present else None
    )
    session_mock.execute.return_value = result
    response = await client.post(
        NAVIGATION_ENDPOINT,
        json={"user_id": str(uuid4()), "server_id": str(server_id)},
        headers={AUTH_HEADER: AUTH_CREDENTIAL},
    )
    assert response.status_code == (200 if present else 404)
    assert response.headers["Cache-Control"] == "no-store"
    assert response.json() == (
        {
            "allowed": True,
            "server_id": str(server_id),
            "membership_id": str(membership_id),
            "access_version": "9223372036854775807",
            "settings_version": "9007199254740993",
        }
        if present
        else {"allowed": False}
    )
    assert session_mock.execute.await_count == 1
    statement = session_mock.execute.await_args.args[0]
    assert "servers.deleted_at IS NULL" in str(statement)


@pytest_asyncio.fixture
async def session_mock() -> AsyncIterator[AsyncMock]:
    """Provide a lazy session whose query method can be asserted directly."""
    yield AsyncMock()


@pytest_asyncio.fixture
async def client(session_mock: AsyncMock) -> AsyncIterator[AsyncClient]:
    """Build a client whose requests must not query the database."""
    application = create_app()
    application.state.settings = SimpleNamespace(
        internal=SimpleNamespace(
            service_auth_header=AUTH_HEADER,
            service_credential=SecretStr(AUTH_CREDENTIAL),
        )
    )

    async def database_session():
        yield session_mock

    application.dependency_overrides[get_session] = database_session
    transport = ASGITransport(app=application)
    async with AsyncClient(transport=transport, base_url="http://test") as async_client:
        yield async_client


def _single_channel_request() -> dict[str, str]:
    """Return one valid single-channel decision request."""
    return {
        "user_id": str(uuid4()),
        "server_id": str(uuid4()),
        "channel_id": str(uuid4()),
    }


@pytest.mark.parametrize(
    ("headers", "expected_status"),
    [
        ({}, 401),
        ({AUTH_HEADER: "wrong-credential"}, 401),
    ],
)
async def test_internal_access_requires_the_configured_service_credential(
    client: AsyncClient,
    headers: dict[str, str],
    expected_status: int,
) -> None:
    response = await client.post(ENDPOINT, json=_single_channel_request(), headers=headers)

    assert response.status_code == expected_status
    assert response.json() == {"detail": "Unauthorized"}
    assert response.headers["Cache-Control"] == "no-store"


async def test_internal_access_rejects_duplicate_service_credentials(
    client: AsyncClient,
) -> None:
    response = await client.post(
        ENDPOINT,
        json=_single_channel_request(),
        headers=[
            (AUTH_HEADER, AUTH_CREDENTIAL),
            (AUTH_HEADER, AUTH_CREDENTIAL),
        ],
    )

    assert response.status_code == 401
    assert response.json() == {"detail": "Unauthorized"}
    assert response.headers["Cache-Control"] == "no-store"


@pytest.mark.parametrize(
    "body",
    [
        {
            "user_id": str(uuid4()),
            "server_id": str(uuid4()),
        },
        {
            **_single_channel_request(),
            "limit": 10,
        },
        {
            **_single_channel_request(),
            "permission": "manage_channels",
        },
        {
            **_single_channel_request(),
            "unexpected": True,
        },
        {
            "user_id": str(uuid4()),
            "limit": 10,
        },
        {
            "user_id": str(uuid4()),
            "server_id": str(uuid4()),
            "limit": 0,
        },
        {
            "user_id": str(uuid4()),
            "server_id": str(uuid4()),
            "limit": 101,
        },
    ],
)
async def test_internal_access_rejects_invalid_or_ambiguous_request_shapes(
    client: AsyncClient,
    session_mock: AsyncMock,
    body: dict[str, object],
) -> None:
    response = await client.post(
        ENDPOINT,
        json=body,
        headers={AUTH_HEADER: AUTH_CREDENTIAL},
    )

    assert response.status_code == 422
    session_mock.execute.assert_not_awaited()


async def test_non_ascii_legacy_credential_does_not_raise_type_error() -> None:
    """A malformed legacy setting must still produce stable auth denial."""
    application = create_app()
    application.state.settings = SimpleNamespace(
        internal=SimpleNamespace(
            service_auth_header=AUTH_HEADER,
            service_credential=SecretStr("café"),
        )
    )
    session_mock = AsyncMock()

    async def database_session():
        yield session_mock

    application.dependency_overrides[get_session] = database_session
    transport = ASGITransport(app=application)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        response = await client.post(
            ENDPOINT,
            json=_single_channel_request(),
            headers={AUTH_HEADER: "wrong-credential"},
        )

    assert response.status_code == 401
    session_mock.execute.assert_not_awaited()


async def test_openapi_advertises_voice_decisions(client: AsyncClient) -> None:
    response = await client.get("/openapi.json")
    assert response.status_code == 200
    schema = response.json()
    permission = schema["components"]["schemas"]["ChannelAccessDecisionRequest"]["properties"][
        "permission"
    ]
    assert permission["enum"] == [
        "view_channels",
        "send_messages",
        "connect_voice",
        "speak",
        "manage_messages",
        "add_reactions",
        "voice_participation",
    ]
    assert permission["default"] == "view_channels"
    assert "voice channel" in permission["description"]
    assert {"200", "401", "404", "422"} <= schema["paths"][ENDPOINT]["post"]["responses"].keys()


@pytest.mark.parametrize("allowed", [True, False])
@pytest.mark.parametrize(
    ("permission", "kind"),
    [
        ("connect_voice", "voice"),
        ("voice_participation", "voice"),
        ("manage_messages", "text"),
        ("add_reactions", "text"),
    ],
)
async def test_permission_decision_preserves_response_contract(
    client: AsyncClient, session_mock: AsyncMock, allowed: bool, permission: str, kind: str
) -> None:
    body = {**_single_channel_request(), "permission": permission}
    membership_id = uuid4()
    row = SimpleNamespace(
        server_id=body["server_id"],
        membership_id=membership_id,
        access_version=9,
        channel_kind=kind,
    )
    session_mock.execute.return_value = Mock()
    session_mock.execute.return_value.one_or_none.return_value = row if allowed else None

    response = await client.post(ENDPOINT, json=body, headers={AUTH_HEADER: AUTH_CREDENTIAL})

    assert response.headers["Cache-Control"] == "no-store"
    assert response.status_code == (200 if allowed else 404)
    assert response.json() == (
        {
            "allowed": True,
            "server_id": body["server_id"],
            "membership_id": str(membership_id),
            "access_version": 9,
            "text_channel": kind == "text",
        }
        if allowed
        else {"allowed": False}
    )


async def test_speak_decision_preserves_the_voice_response_contract(
    client: AsyncClient, session_mock: AsyncMock
) -> None:
    body = {**_single_channel_request(), "permission": "speak"}
    membership_id = uuid4()
    row = SimpleNamespace(
        server_id=body["server_id"],
        membership_id=membership_id,
        access_version=10,
        channel_kind="voice",
    )
    session_mock.execute.return_value = Mock()
    session_mock.execute.return_value.one_or_none.return_value = row

    response = await client.post(ENDPOINT, json=body, headers={AUTH_HEADER: AUTH_CREDENTIAL})

    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "no-store"
    assert response.json() == {
        "allowed": True,
        "server_id": body["server_id"],
        "membership_id": str(membership_id),
        "access_version": 10,
        "text_channel": False,
    }
