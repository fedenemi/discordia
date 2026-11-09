"""HTTP contract tests for internal channel mention decisions endpoint."""

from collections.abc import AsyncIterator
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from pydantic import SecretStr

from app.core.config import GatewayIngressSettings
from app.core.factory import create_app
from app.db.session import get_session
from app.modules.community.channel_mention_schemas import (
    ChannelMentionDecisionResponse,
    ChannelMentionRecipient,
    ChannelMentionTargetDecision,
)

AUTH_HEADER = "X-Test-Service-Authorization"
AUTH_CREDENTIAL = "test-only-internal-credential"
ENDPOINT = "/internal/v1/channel-mention-decisions"


@pytest_asyncio.fixture
async def session_mock() -> AsyncIterator[AsyncMock]:
    """Provide a mock session so router tests do not hit database."""
    yield AsyncMock()


@pytest_asyncio.fixture
async def client(session_mock: AsyncMock) -> AsyncIterator[AsyncClient]:
    """Build a test client with configured internal service credentials."""
    application = create_app()
    application.state.settings = SimpleNamespace(
        internal=SimpleNamespace(
            service_auth_header=AUTH_HEADER,
            service_credential=SecretStr(AUTH_CREDENTIAL),
        ),
        gateway=GatewayIngressSettings(service_credential="gateway-test-only"),
    )

    async def database_session():
        yield session_mock

    application.dependency_overrides[get_session] = database_session
    transport = ASGITransport(app=application)
    async with AsyncClient(transport=transport, base_url="http://test") as async_client:
        yield async_client


def _valid_request_payload() -> dict:
    """Return a valid minimal payload."""
    return {
        "user_id": str(uuid4()),
        "server_id": str(uuid4()),
        "channel_id": str(uuid4()),
        "targets": [{"kind": "everyone"}],
    }


@pytest.mark.parametrize(
    ("headers", "expected_status"),
    [
        ({}, 401),
        ({AUTH_HEADER: "wrong-credential"}, 401),
    ],
)
async def test_endpoint_requires_internal_service_credential(
    client: AsyncClient,
    session_mock: AsyncMock,
    headers: dict[str, str],
    expected_status: int,
) -> None:
    """Endpoint must reject missing or mismatched credentials with 401."""
    response = await client.post(ENDPOINT, json=_valid_request_payload(), headers=headers)
    assert response.status_code == expected_status
    session_mock.execute.assert_not_awaited()


async def test_endpoint_returns_404_when_service_returns_none(
    client: AsyncClient,
    session_mock: AsyncMock,
) -> None:
    """If the channel is missing, foreign, or author cannot send, return 404 {"allowed": false}."""
    with patch(
        "app.modules.community.internal_router.get_channel_mention_decisions",
        new=AsyncMock(return_value=None),
    ):
        response = await client.post(
            ENDPOINT,
            json=_valid_request_payload(),
            headers={AUTH_HEADER: AUTH_CREDENTIAL},
        )
    assert response.status_code == 404
    assert response.headers["Cache-Control"] == "no-store"
    assert response.json() == {"allowed": False}


async def test_endpoint_returns_200_with_decisions_and_no_store(
    client: AsyncClient,
    session_mock: AsyncMock,
) -> None:
    """A valid decision returns 200 with decisions list, recipients, and no-store."""
    user_id = uuid4()
    membership_id = uuid4()
    mock_response = ChannelMentionDecisionResponse(
        targets=[
            ChannelMentionTargetDecision(kind="user", target_id=user_id, decision="allowed"),
            ChannelMentionTargetDecision(kind="everyone", target_id=None, decision="plain_text"),
        ],
        recipients=[ChannelMentionRecipient(user_id=user_id, membership_id=membership_id)],
    )
    with patch(
        "app.modules.community.internal_router.get_channel_mention_decisions",
        new=AsyncMock(return_value=mock_response),
    ):
        response = await client.post(
            ENDPOINT,
            json=_valid_request_payload(),
            headers={AUTH_HEADER: AUTH_CREDENTIAL},
        )
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "no-store"
    data = response.json()
    assert data["targets"] == [
        {"kind": "user", "target_id": str(user_id), "decision": "allowed"},
        {"kind": "everyone", "target_id": None, "decision": "plain_text"},
    ]
    assert data["recipients"] == [{"user_id": str(user_id), "membership_id": str(membership_id)}]


@pytest.mark.parametrize(
    "invalid_payload",
    [
        {},
        {"user_id": "not-a-uuid"},
        {
            "user_id": str(uuid4()),
            "server_id": str(uuid4()),
            "channel_id": str(uuid4()),
            "targets": [],
        },
        {
            "user_id": str(uuid4()),
            "server_id": str(uuid4()),
            "channel_id": str(uuid4()),
            "targets": [{"kind": "user"}],  # missing target_id for user
        },
    ],
)
async def test_endpoint_returns_422_on_invalid_payload(
    client: AsyncClient,
    session_mock: AsyncMock,
    invalid_payload: dict,
) -> None:
    """Invalid payload schemas must be rejected with 422."""
    response = await client.post(
        ENDPOINT,
        json=invalid_payload,
        headers={AUTH_HEADER: AUTH_CREDENTIAL},
    )
    assert response.status_code == 422
    session_mock.execute.assert_not_awaited()


async def test_endpoint_is_not_routed_by_gateway(client: AsyncClient) -> None:
    """Endpoint is under /internal/v1/ and cannot be accessed via gateway prefix /api/v1/servers."""
    response = await client.post(
        f"/api/v1/servers{ENDPOINT}",
        json=_valid_request_payload(),
        headers={"X-Discordia-Gateway-Authorization": "gateway-test-only"},
    )
    assert response.status_code == 404
