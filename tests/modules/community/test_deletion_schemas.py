"""Validation tests for channel deletion request and response schemas."""

from datetime import UTC, datetime
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.modules.community.schemas import (
    ChannelDeletionResponse,
    DeleteChannelRequest,
    PurgeAcknowledgementRequest,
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


class TestPurgeAcknowledgementRequest:
    """Validate the purge acknowledgement envelope."""

    def test_accepts_communications_service(self) -> None:
        req = PurgeAcknowledgementRequest(
            channel_id=uuid4(),
            server_id=uuid4(),
            service="communications",
            event_id=uuid4(),
        )
        assert req.service == "communications"

    def test_accepts_notifications_service(self) -> None:
        req = PurgeAcknowledgementRequest(
            channel_id=uuid4(),
            server_id=uuid4(),
            service="notifications",
            event_id=uuid4(),
        )
        assert req.service == "notifications"

    def test_rejects_unknown_service(self) -> None:
        with pytest.raises(ValidationError):
            PurgeAcknowledgementRequest(
                channel_id=uuid4(),
                server_id=uuid4(),
                service="unknown",
                event_id=uuid4(),
            )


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
