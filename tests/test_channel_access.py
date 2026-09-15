"""Unit tests for channel access verifier and gateway identity dependency."""

from unittest.mock import MagicMock
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException

from app.integrations.channel_access import (
    DefaultChannelAccessVerifier,
    get_channel_access_verifier,
)
from app.modules.messages.deps import get_current_user_id, get_message_service


@pytest.mark.asyncio
async def test_default_channel_access_verifier_admits() -> None:
    verifier = get_channel_access_verifier()
    assert isinstance(verifier, DefaultChannelAccessVerifier)
    allowed = await verifier.can_view_channel(uuid4(), uuid4())
    assert allowed is True


@pytest.mark.asyncio
async def test_get_current_user_id_accepts_valid_uuid() -> None:
    raw_id = "12345678-1234-5678-1234-567812345678"
    user_id = await get_current_user_id(x_user_id=raw_id)
    assert user_id == UUID(raw_id)


@pytest.mark.asyncio
@pytest.mark.parametrize("invalid_id", [None, "", "not-a-uuid", "123", "   "])
async def test_get_current_user_id_rejects_invalid_uuid(invalid_id: str | None) -> None:

    with pytest.raises(HTTPException) as exc_info:
        await get_current_user_id(x_user_id=invalid_id)
    assert exc_info.value.status_code == 401
    assert exc_info.value.detail == "Invalid user identity"


@pytest.mark.asyncio
async def test_get_message_service_resolves_from_app_state() -> None:
    mock_request = MagicMock()
    mock_request.app.state.mongo_database = MagicMock()
    mock_request.app.state.mongo_client = MagicMock()

    service = await get_message_service(mock_request)
    assert service._database == mock_request.app.state.mongo_database
    assert service._client == mock_request.app.state.mongo_client
