"""Validation tests for channel deletion request and response schemas."""

from datetime import UTC, datetime
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.modules.community.schemas import (
    ChannelDeletionResponse,
    DeleteChannelRequest,
)


class TestDeleteChannelRequest:
    """Validate explicit confirmation rules for channel deletion."""

    def test_accepts_valid_channel_name(self) -> None:
        req = DeleteChannelRequest(confirm_channel_name="general")
        assert req.confirm_channel_name == "general"

    def test_normalizes_to_lowercase(self) -> None:
        req = DeleteChannelRequest(confirm_channel_name="General")
        assert req.confirm_channel_name == "general"

    def test_strips_whitespace(self) -> None:
        req = DeleteChannelRequest(confirm_channel_name="  general  ")
        assert req.confirm_channel_name == "general"

    def test_rejects_empty_string(self) -> None:
        with pytest.raises(ValidationError):
            DeleteChannelRequest(confirm_channel_name="")

    def test_rejects_blank_string(self) -> None:
        with pytest.raises(ValidationError):
            DeleteChannelRequest(confirm_channel_name="   ")


class TestChannelDeletionResponse:
    """Verify serialization of the deletion acknowledgement."""

    def test_serializes_correctly(self) -> None:
        channel_id = uuid4()
        server_id = uuid4()
        now = datetime.now(UTC)
        resp = ChannelDeletionResponse(
            channel_id=channel_id,
            server_id=server_id,
            requested_at=now,
        )
        data = resp.model_dump(mode="json")
        assert data["channel_id"] == str(channel_id)
        assert data["server_id"] == str(server_id)

