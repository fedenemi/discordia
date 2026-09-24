"""Unit tests for channel deletion business logic."""

from datetime import UTC, datetime
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.modules.community.schemas import DeleteChannelRequest
from app.modules.community.service import (
    acknowledge_channel_purge,
    delete_channel,
)


def _mock_server(server_id=None, owner_membership_id=None):
    server = MagicMock()
    server.id = server_id or uuid4()
    server.owner_membership_id = owner_membership_id or uuid4()
    return server


def _mock_channel(channel_id=None, server_id=None, name="general"):
    channel = MagicMock()
    channel.id = channel_id or uuid4()
    channel.server_id = server_id or uuid4()
    channel.name = name
    channel.kind = "text"
    return channel


def _mock_tombstone(channel_id=None, server_id=None):
    tombstone = MagicMock()
    tombstone.channel_id = channel_id or uuid4()
    tombstone.server_id = server_id or uuid4()
    tombstone.requested_at = datetime.now(UTC)
    return tombstone


class TestDeleteChannel:
    """Verify authorization, confirmation, and fencing logic."""

    @patch("app.modules.community.service.repository")
    async def test_deletes_channel_for_owner(self, mock_repo) -> None:
        session = AsyncMock()
        server = _mock_server()
        channel = _mock_channel(server_id=server.id)
        tombstone = _mock_tombstone(channel_id=channel.id, server_id=server.id)

        mock_repo.find_server_for_member = AsyncMock(return_value=server)
        mock_repo.get_effective_permissions = AsyncMock(return_value=(True, set()))
        mock_repo.find_channel_by_id = AsyncMock(return_value=channel)
        mock_repo.find_channel_deletion = AsyncMock(return_value=None)
        mock_repo.delete_channel_with_tombstone = AsyncMock(return_value=tombstone)

        request = DeleteChannelRequest(confirm_channel_name=channel.name)
        result = await delete_channel(session, uuid4(), server.id, channel.id, request)

        assert result.channel_id == channel.id
        session.commit.assert_awaited_once()

    @patch("app.modules.community.service.repository")
    async def test_deletes_channel_with_manage_channels(self, mock_repo) -> None:
        session = AsyncMock()
        server = _mock_server()
        channel = _mock_channel(server_id=server.id)
        tombstone = _mock_tombstone(channel_id=channel.id, server_id=server.id)

        mock_repo.find_server_for_member = AsyncMock(return_value=server)
        mock_repo.get_effective_permissions = AsyncMock(
            return_value=(False, {"manage_channels", "view_channels"})
        )
        mock_repo.find_channel_by_id = AsyncMock(return_value=channel)
        mock_repo.find_channel_deletion = AsyncMock(return_value=None)
        mock_repo.delete_channel_with_tombstone = AsyncMock(return_value=tombstone)

        request = DeleteChannelRequest(confirm_channel_name=channel.name)
        result = await delete_channel(session, uuid4(), server.id, channel.id, request)

        assert result.channel_id == channel.id

    @patch("app.modules.community.service.repository")
    async def test_deletes_channel_with_administrator(self, mock_repo) -> None:
        session = AsyncMock()
        server = _mock_server()
        channel = _mock_channel(server_id=server.id)
        tombstone = _mock_tombstone(channel_id=channel.id, server_id=server.id)

        mock_repo.find_server_for_member = AsyncMock(return_value=server)
        mock_repo.get_effective_permissions = AsyncMock(return_value=(False, {"administrator"}))
        mock_repo.find_channel_by_id = AsyncMock(return_value=channel)
        mock_repo.find_channel_deletion = AsyncMock(return_value=None)
        mock_repo.delete_channel_with_tombstone = AsyncMock(return_value=tombstone)

        request = DeleteChannelRequest(confirm_channel_name=channel.name)
        result = await delete_channel(session, uuid4(), server.id, channel.id, request)

        assert result.channel_id == channel.id

    @patch("app.modules.community.service.repository")
    async def test_rejects_non_member_with_404(self, mock_repo) -> None:
        session = AsyncMock()
        mock_repo.find_server_for_member = AsyncMock(return_value=None)

        request = DeleteChannelRequest(confirm_channel_name="general")
        with pytest.raises(HTTPException) as exc_info:
            await delete_channel(session, uuid4(), uuid4(), uuid4(), request)

        assert exc_info.value.status_code == 404
        assert exc_info.value.detail == "Server not found"

    @patch("app.modules.community.service.repository")
    async def test_rejects_unprivileged_member_with_403(self, mock_repo) -> None:
        session = AsyncMock()
        server = _mock_server()

        mock_repo.find_server_for_member = AsyncMock(return_value=server)
        mock_repo.get_effective_permissions = AsyncMock(
            return_value=(False, {"view_channels", "send_messages"})
        )

        request = DeleteChannelRequest(confirm_channel_name="general")
        with pytest.raises(HTTPException) as exc_info:
            await delete_channel(session, uuid4(), server.id, uuid4(), request)

        assert exc_info.value.status_code == 403

    @patch("app.modules.community.service.repository")
    async def test_rejects_missing_channel_with_404(self, mock_repo) -> None:
        session = AsyncMock()
        server = _mock_server()

        mock_repo.find_server_for_member = AsyncMock(return_value=server)
        mock_repo.get_effective_permissions = AsyncMock(return_value=(True, set()))
        mock_repo.find_channel_by_id = AsyncMock(return_value=None)

        request = DeleteChannelRequest(confirm_channel_name="general")
        with pytest.raises(HTTPException) as exc_info:
            await delete_channel(session, uuid4(), server.id, uuid4(), request)

        assert exc_info.value.status_code == 404
        assert exc_info.value.detail == "Channel not found"

    @patch("app.modules.community.service.repository")
    async def test_rejects_already_deleted_channel_with_404(self, mock_repo) -> None:
        session = AsyncMock()
        server = _mock_server()
        channel = _mock_channel(server_id=server.id)

        mock_repo.find_server_for_member = AsyncMock(return_value=server)
        mock_repo.get_effective_permissions = AsyncMock(return_value=(True, set()))
        mock_repo.find_channel_by_id = AsyncMock(return_value=channel)
        mock_repo.find_channel_deletion = AsyncMock(return_value=_mock_tombstone())

        request = DeleteChannelRequest(confirm_channel_name=channel.name)
        with pytest.raises(HTTPException) as exc_info:
            await delete_channel(session, uuid4(), server.id, channel.id, request)

        assert exc_info.value.status_code == 404

    @patch("app.modules.community.service.repository")
    async def test_rejects_name_mismatch_with_409(self, mock_repo) -> None:
        session = AsyncMock()
        server = _mock_server()
        channel = _mock_channel(server_id=server.id, name="general")

        mock_repo.find_server_for_member = AsyncMock(return_value=server)
        mock_repo.get_effective_permissions = AsyncMock(return_value=(True, set()))
        mock_repo.find_channel_by_id = AsyncMock(return_value=channel)
        mock_repo.find_channel_deletion = AsyncMock(return_value=None)

        request = DeleteChannelRequest(confirm_channel_name="other-channel")
        with pytest.raises(HTTPException) as exc_info:
            await delete_channel(session, uuid4(), server.id, channel.id, request)

        assert exc_info.value.status_code == 409
        assert "confirmation" in exc_info.value.detail.lower()

    @patch("app.modules.community.service.repository")
    async def test_handles_concurrent_deletion_race(self, mock_repo) -> None:
        from sqlalchemy.exc import IntegrityError

        session = AsyncMock()
        server = _mock_server()
        channel = _mock_channel(server_id=server.id)

        mock_repo.find_server_for_member = AsyncMock(return_value=server)
        mock_repo.get_effective_permissions = AsyncMock(return_value=(True, set()))
        mock_repo.find_channel_by_id = AsyncMock(return_value=channel)
        mock_repo.find_channel_deletion = AsyncMock(return_value=None)
        mock_repo.delete_channel_with_tombstone = AsyncMock(
            side_effect=IntegrityError("dup", {}, None)
        )

        request = DeleteChannelRequest(confirm_channel_name=channel.name)
        with pytest.raises(HTTPException) as exc_info:
            await delete_channel(session, uuid4(), server.id, channel.id, request)

        assert exc_info.value.status_code == 409
        session.rollback.assert_awaited_once()


class TestAcknowledgeChannelPurge:
    """Verify purge acknowledgement recording logic."""

    @patch("app.modules.community.service.repository")
    async def test_records_purge_acknowledgement_successfully(self, mock_repo) -> None:
        session = AsyncMock()
        tombstone = _mock_tombstone()
        mock_repo.record_purge_acknowledgement = AsyncMock(return_value=tombstone)

        channel_id = uuid4()
        await acknowledge_channel_purge(session, channel_id, "communications")

        mock_repo.record_purge_acknowledgement.assert_awaited_once_with(
            session, channel_id, "communications"
        )
        session.commit.assert_awaited_once()

    @patch("app.modules.community.service.repository")
    async def test_raises_404_when_tombstone_not_found(self, mock_repo) -> None:
        session = AsyncMock()
        mock_repo.record_purge_acknowledgement = AsyncMock(return_value=None)

        with pytest.raises(HTTPException) as exc_info:
            await acknowledge_channel_purge(session, uuid4(), "communications")

        assert exc_info.value.status_code == 404
        assert exc_info.value.detail == "Channel deletion not found"
