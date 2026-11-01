"""Unit tests for moderation audit authorization and opaque paging."""

from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest

from app.modules.community.moderation import ModerationActor
from app.modules.community.moderation_audit import (
    InvalidModerationAuditCursorError,
    ModerationAuditAnchor,
    ModerationAuditEntryDetails,
    ModerationAuditPermissionDeniedError,
    ModerationAuditService,
    ModerationAuditUnavailableError,
    decode_moderation_audit_cursor,
    encode_moderation_audit_cursor,
)

NOW = datetime(2026, 10, 31, 12, tzinfo=UTC)


def _actor(*, moderator: bool = True) -> ModerationActor:
    return ModerationActor(
        membership_id=uuid4(),
        is_owner=moderator,
        is_administrator=False,
        can_ban_members=False,
        highest_role_position=None,
    )


def _entry(offset: int = 0) -> ModerationAuditEntryDetails:
    return ModerationAuditEntryDetails(
        id=uuid4(),
        action="user_banned",
        actor_user_id=uuid4(),
        target_user_id=uuid4(),
        occurred_at=NOW - timedelta(seconds=offset),
        channel_id=None,
        message_id=None,
    )


def _repository(*, actor=None, anchor=None, rows=None):
    repository = AsyncMock()
    repository.find_actor.return_value = actor
    repository.find_cursor.return_value = anchor
    repository.list_entries.return_value = rows or []
    return repository


def test_cursor_is_canonical_opaque_uuid() -> None:
    entry_id = uuid4()
    cursor = encode_moderation_audit_cursor(entry_id)

    assert len(cursor) == 22
    assert UUID(bytes=entry_id.bytes) == decode_moderation_audit_cursor(cursor)
    for invalid in (str(entry_id), cursor + "=", cursor[:-1], "!" * 22):
        with pytest.raises(InvalidModerationAuditCursorError):
            decode_moderation_audit_cursor(invalid)


async def test_list_authorizes_before_resolving_cursor() -> None:
    repository = _repository(actor=None)
    service = ModerationAuditService(repository)

    with pytest.raises(ModerationAuditUnavailableError):
        await service.list_entries(uuid4(), uuid4(), limit=50, cursor="invalid")

    repository.find_cursor.assert_not_awaited()
    repository.list_entries.assert_not_awaited()


async def test_current_member_without_moderation_authority_is_denied() -> None:
    repository = _repository(actor=_actor(moderator=False))

    with pytest.raises(ModerationAuditPermissionDeniedError):
        await ModerationAuditService(repository).list_entries(
            uuid4(), uuid4(), limit=50, cursor=None
        )

    repository.list_entries.assert_not_awaited()


async def test_foreign_cursor_is_rejected_after_current_authorization() -> None:
    entry_id = uuid4()
    repository = _repository(actor=_actor(), anchor=None)

    with pytest.raises(InvalidModerationAuditCursorError):
        await ModerationAuditService(repository).list_entries(
            uuid4(), uuid4(), limit=50, cursor=encode_moderation_audit_cursor(entry_id)
        )

    repository.find_cursor.assert_awaited_once()
    repository.list_entries.assert_not_awaited()


async def test_page_uses_lookahead_and_returns_last_visible_entry_cursor() -> None:
    first, second = _entry(), _entry(1)
    server_id, actor_id = uuid4(), uuid4()
    anchor = ModerationAuditAnchor(id=uuid4(), occurred_at=NOW + timedelta(seconds=1))
    repository = _repository(actor=_actor(), anchor=anchor, rows=[first, second])

    rows, next_cursor = await ModerationAuditService(repository).list_entries(
        server_id,
        actor_id,
        limit=1,
        cursor=encode_moderation_audit_cursor(anchor.id),
    )

    assert rows == [first]
    assert next_cursor == encode_moderation_audit_cursor(first.id)
    repository.list_entries.assert_awaited_once_with(server_id, 1, anchor)
