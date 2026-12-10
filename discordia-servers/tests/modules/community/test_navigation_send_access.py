"""Unit tests tying the navigation send hint to the enforced send decision."""

from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

from sqlalchemy.dialects import postgresql

from app.modules.community import access_repository
from app.modules.community.access_repository import (
    NavigationSendAccess,
    find_internal_channel_access,
    find_navigation_send_access,
)


def _session(rows):
    """Return a session whose single statement yields the given result rows."""
    session = AsyncMock()
    result = MagicMock()
    result.all.return_value = rows
    result.one_or_none.return_value = None
    session.execute.return_value = result
    return session


def _sql(session) -> str:
    statement = session.execute.await_args.args[0]
    return str(statement.compile(dialect=postgresql.dialect()))


async def test_hint_and_decision_build_from_the_same_operation_conditions():
    """Both reads must ask the shared helper for ``send_messages``, never restate it."""
    hint_session, decision_session = _session([]), _session([])
    with patch.object(
        access_repository,
        "_channel_operation_conditions",
        wraps=access_repository._channel_operation_conditions,
    ) as conditions:
        await find_navigation_send_access(hint_session, uuid4(), uuid4())
        await find_internal_channel_access(
            decision_session,
            user_id=uuid4(),
            server_id=uuid4(),
            channel_id=uuid4(),
            permission="send_messages",
        )

    assert [call.args for call in conditions.call_args_list] == [
        ("send_messages",),
        ("send_messages",),
    ]


async def test_hint_statement_keeps_the_mute_fence_kind_and_active_server_rules():
    session = _session([])

    await find_navigation_send_access(session, uuid4(), uuid4())

    sql = _sql(session)
    assert "LEFT OUTER JOIN channels" in sql
    assert "channels.kind = " in sql
    assert "NOT (EXISTS (SELECT member_mutes.id" in sql
    assert "max(member_mutes.expires_at)" in sql
    assert sql.count("member_mutes.expires_at > clock_timestamp()") == 2
    assert "servers.suspended_at IS NULL" in sql
    assert "servers.deleted_at IS NULL" in sql
    session.execute.assert_awaited_once()


async def test_collects_sendable_channels_and_the_deadline_from_one_result():
    first, second = uuid4(), uuid4()
    rows = [
        SimpleNamespace(channel_id=first, mute_expires_at=None),
        SimpleNamespace(channel_id=second, mute_expires_at=None),
    ]

    access = await find_navigation_send_access(_session(rows), uuid4(), uuid4())

    assert access == NavigationSendAccess(frozenset({first, second}), None)


async def test_a_muted_member_keeps_the_deadline_without_any_sendable_channel():
    deadline = datetime(2026, 12, 3, 18, 30, tzinfo=UTC)
    rows = [SimpleNamespace(channel_id=None, mute_expires_at=deadline)]

    access = await find_navigation_send_access(_session(rows), uuid4(), uuid4())

    assert access == NavigationSendAccess(frozenset(), deadline)


async def test_a_missing_membership_or_inactive_server_yields_no_access():
    access = await find_navigation_send_access(_session([]), uuid4(), uuid4())

    assert access == NavigationSendAccess(frozenset(), None)
