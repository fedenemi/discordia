"""Tests for the public POST /api/v1/servers endpoint.

Validation tests mock the service layer since they only exercise transport
concerns (header parsing, schema validation).  Full-stack creation tests are
marked as integration tests and require a real PostgreSQL instance.
"""

from datetime import UTC, datetime
from unittest.mock import AsyncMock, patch
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.factory import create_app
from app.db.session import get_session
from app.modules.community.schemas import (
    ChannelResponse,
    CreateServerRequest,
    CreateServerResponse,
    ServerResponse,
)

# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------

_FAKE_SERVER_RESPONSE = CreateServerResponse(
    server=ServerResponse(
        id=uuid4(),
        name="Test",
        icon_url=None,
        banner_url=None,
        settings_version="1",
        owner_membership_id=uuid4(),
        default_role_id=uuid4(),
        order_version="1",
        created_at=datetime.now(UTC),
    ),
    channels=[
        ChannelResponse(
            id=uuid4(),
            server_id=uuid4(),
            name="general",
            kind="text",
            position=0,
            created_at=datetime.now(UTC),
        ),
        ChannelResponse(
            id=uuid4(),
            server_id=uuid4(),
            name="general",
            kind="voice",
            position=1,
            created_at=datetime.now(UTC),
        ),
    ],
)


@pytest_asyncio.fixture
async def client(creation_session: AsyncMock) -> AsyncClient:
    """HTTP test client with a stubbed database session."""
    app = create_app()

    async def fake_session():
        yield creation_session

    app.dependency_overrides[get_session] = fake_session
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as ac:
        yield ac


@pytest.fixture
def creation_session() -> AsyncMock:
    return AsyncMock(spec=AsyncSession)


USER_ID = str(uuid4())


# ---------------------------------------------------------------------------
# Successful creation (mocked service)
# ---------------------------------------------------------------------------


class TestCreateServerSuccess:
    """Verify HTTP-layer behavior for successful requests."""

    @patch(
        "app.modules.community.router.create_server_with_icon",
        new_callable=AsyncMock,
        return_value=(_FAKE_SERVER_RESPONSE, True),
    )
    async def test_multipart_without_icon_preserves_creation(
        self, mock_svc, client, creation_session
    ):
        request_id = uuid4()
        response = await client.post(
            "/api/v1/servers",
            files={"name": (None, " Community "), "request_id": (None, str(request_id))},
            headers={"X-Discordia-User-Id": USER_ID},
        )
        assert response.status_code == 201
        assert response.json()["server"]["icon_url"] is None
        mock_svc.assert_awaited_once_with(
            creation_session,
            UUID(USER_ID),
            CreateServerRequest(name="Community", request_id=request_id),
            None,
            None,
        )

    async def test_openapi_describes_json_and_multipart(self, client):
        schema = (await client.get("/openapi.json")).json()
        content = schema["paths"]["/api/v1/servers"]["post"]["requestBody"]["content"]
        assert {"application/json", "multipart/form-data"} <= set(content)

    @patch(
        "app.modules.community.router.create_server_with_icon",
        new_callable=AsyncMock,
        return_value=(_FAKE_SERVER_RESPONSE, True),
    )
    async def test_creates_server_with_201(
        self, mock_svc, client: AsyncClient, creation_session: AsyncMock
    ) -> None:
        request_id = uuid4()
        response = await client.post(
            "/api/v1/servers",
            json={"name": "My Server", "request_id": str(request_id)},
            headers={"X-Discordia-User-Id": USER_ID},
        )

        assert response.status_code == 201
        data = response.json()
        assert data["server"]["name"] == "Test"
        assert len(data["channels"]) == 2
        mock_svc.assert_awaited_once_with(
            creation_session,
            UUID(USER_ID),
            CreateServerRequest(name="My Server", request_id=request_id),
            None,
            None,
        )

    @patch(
        "app.modules.community.router.create_server_with_icon",
        new_callable=AsyncMock,
        return_value=(_FAKE_SERVER_RESPONSE, True),
    )
    async def test_response_contains_text_and_voice_channels(
        self, mock_svc, client: AsyncClient, creation_session: AsyncMock
    ) -> None:
        request_id = uuid4()
        response = await client.post(
            "/api/v1/servers",
            json={"name": "Channel Test", "request_id": str(request_id)},
            headers={"X-Discordia-User-Id": USER_ID},
        )

        data = response.json()
        kinds = {ch["kind"] for ch in data["channels"]}
        assert kinds == {"text", "voice"}
        mock_svc.assert_awaited_once_with(
            creation_session,
            UUID(USER_ID),
            CreateServerRequest(name="Channel Test", request_id=request_id),
            None,
            None,
        )

    @patch(
        "app.modules.community.router.create_server_with_icon",
        new_callable=AsyncMock,
        return_value=(_FAKE_SERVER_RESPONSE, True),
    )
    async def test_server_has_owner_and_default_role(
        self, mock_svc, client: AsyncClient, creation_session: AsyncMock
    ) -> None:
        request_id = uuid4()
        response = await client.post(
            "/api/v1/servers",
            json={"name": "Owner Test", "request_id": str(request_id)},
            headers={"X-Discordia-User-Id": USER_ID},
        )

        data = response.json()
        assert data["server"]["owner_membership_id"] is not None
        assert data["server"]["default_role_id"] is not None
        mock_svc.assert_awaited_once_with(
            creation_session,
            UUID(USER_ID),
            CreateServerRequest(name="Owner Test", request_id=request_id),
            None,
            None,
        )


# ---------------------------------------------------------------------------
# Idempotency
# ---------------------------------------------------------------------------


class TestCreateServerIdempotency:
    """Verify that duplicate request_id returns 200 instead of 201."""

    @patch(
        "app.modules.community.router.create_server_with_icon",
        new_callable=AsyncMock,
        return_value=(_FAKE_SERVER_RESPONSE, False),
    )
    async def test_duplicate_request_returns_200(
        self, mock_svc, client: AsyncClient, creation_session: AsyncMock
    ) -> None:
        request_id = uuid4()
        response = await client.post(
            "/api/v1/servers",
            json={"name": "Idempotent", "request_id": str(request_id)},
            headers={"X-Discordia-User-Id": USER_ID},
        )

        assert response.status_code == 200
        mock_svc.assert_awaited_once_with(
            creation_session,
            UUID(USER_ID),
            CreateServerRequest(name="Idempotent", request_id=request_id),
            None,
            None,
        )


# ---------------------------------------------------------------------------
# Validation (no service mock needed — FastAPI rejects before reaching it)
# ---------------------------------------------------------------------------


class TestCreateServerValidation:
    """Verify input validation and error responses at the transport level."""

    async def test_missing_user_id_header_returns_422(self, client: AsyncClient) -> None:
        response = await client.post(
            "/api/v1/servers",
            json={"name": "No Auth", "request_id": str(uuid4())},
        )
        assert response.status_code == 422

    async def test_invalid_user_id_header_returns_401(self, client: AsyncClient) -> None:
        response = await client.post(
            "/api/v1/servers",
            json={"name": "Bad Auth", "request_id": str(uuid4())},
            headers={"X-Discordia-User-Id": "not-a-uuid"},
        )
        assert response.status_code == 401

    async def test_rejects_legacy_user_id_header(self, client: AsyncClient) -> None:
        response = await client.post(
            "/api/v1/servers",
            json={"name": "Forged identity", "request_id": str(uuid4())},
            headers={"X-User-Id": USER_ID},
        )
        assert response.status_code == 422

    async def test_empty_name_returns_422(self, client: AsyncClient) -> None:
        response = await client.post(
            "/api/v1/servers",
            json={"name": "", "request_id": str(uuid4())},
            headers={"X-Discordia-User-Id": USER_ID},
        )
        assert response.status_code == 422

    async def test_blank_name_returns_422(self, client: AsyncClient) -> None:
        response = await client.post(
            "/api/v1/servers",
            json={"name": "   ", "request_id": str(uuid4())},
            headers={"X-Discordia-User-Id": USER_ID},
        )
        assert response.status_code == 422

    async def test_name_too_long_returns_422(self, client: AsyncClient) -> None:
        response = await client.post(
            "/api/v1/servers",
            json={"name": "a" * 101, "request_id": str(uuid4())},
            headers={"X-Discordia-User-Id": USER_ID},
        )
        assert response.status_code == 422

    async def test_invalid_icon_url_returns_422(self, client: AsyncClient) -> None:
        response = await client.post(
            "/api/v1/servers",
            json={
                "name": "Bad Icon",
                "icon_url": "ftp://bad.example.com/icon.png",
                "request_id": str(uuid4()),
            },
            headers={"X-Discordia-User-Id": USER_ID},
        )
        assert response.status_code == 422

    async def test_missing_request_id_returns_422(self, client: AsyncClient) -> None:
        response = await client.post(
            "/api/v1/servers",
            json={"name": "No RID"},
            headers={"X-Discordia-User-Id": USER_ID},
        )
        assert response.status_code == 422
