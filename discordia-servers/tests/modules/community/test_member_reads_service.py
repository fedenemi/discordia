"""Actor checks precede protected cursor/target resolution without write fences."""

import importlib
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.modules.community.member_reads import _require_member_reader


@pytest.mark.parametrize("operation", ["list_role_management_members", "read_member_roles"])
@pytest.mark.parametrize("reason", ["nonmember", "ordinary", "channel_manager"])
async def test_actor_first_even_with_invalid_cursor_and_absent_target(operation, reason):
    reads = importlib.import_module("app.modules.community.member_reads")
    actor, server_id, target = uuid4(), uuid4(), uuid4()
    session = AsyncMock()
    observed = []

    async def member(*args):
        observed.append("membership")
        return None if reason == "nonmember" else SimpleNamespace(id=server_id, access_version=1)

    async def authority(*args):
        assert observed == ["membership"]
        observed.append("authority")
        return False, {"manage_channels"} if reason == "channel_manager" else set()

    with (
        patch("app.modules.community.repository.find_server_for_member", side_effect=member),
        patch("app.modules.community.repository.get_effective_permissions", side_effect=authority),
        patch("app.modules.community.role_repository.lock_server", new_callable=AsyncMock) as fence,
        pytest.raises(HTTPException) as failure,
    ):
        ids = (server_id,) if operation == "list_role_management_members" else (server_id, target)
        await getattr(reads, operation)(session, actor, *ids, cursor="invalid")
    assert failure.value.status_code == (404 if reason == "nonmember" else 403)
    assert failure.value.detail == (
        "Server not found" if reason == "nonmember" else "Missing required permission"
    )
    assert observed == (["membership"] if reason == "nonmember" else ["membership", "authority"])
    fence.assert_not_awaited()
    for call in session.execute.await_args_list:
        statement = call.args[0]
        if hasattr(statement, "compile"):
            assert target not in statement.compile().params.values()
    session.commit.assert_not_awaited()
    session.flush.assert_not_awaited()
    session.add.assert_not_called()
    session.delete.assert_not_awaited()


@pytest.mark.parametrize("allow_ban_members", [False, True])
@pytest.mark.parametrize(
    ("is_owner", "permissions", "role_reader", "roster_reader"),
    [
        (True, set(), True, True),
        (False, {"administrator"}, True, True),
        (False, {"manage_roles"}, True, True),
        (False, {"ban_members"}, False, True),
        (False, {"view_channels"}, False, False),
        (False, set(), False, False),
    ],
)
async def test_read_authority_separates_roster_from_privileged_metadata(
    allow_ban_members, is_owner, permissions, role_reader, roster_reader
):
    session = AsyncMock()
    server = SimpleNamespace(id=uuid4())
    membership_id = uuid4()
    allowed = roster_reader if allow_ban_members else role_reader
    with (
        patch("app.modules.community.repository.find_server_for_member", return_value=server),
        patch(
            "app.modules.community.repository.get_effective_permissions",
            return_value=(is_owner, permissions),
        ),
        patch(
            "app.modules.community.role_repository.find_member_read_actor_membership_id",
            return_value=membership_id,
        ) as incarnation,
    ):
        if allowed:
            assert await _require_member_reader(
                session, uuid4(), server.id, allow_ban_members=allow_ban_members
            ) == (server, membership_id)
        else:
            with pytest.raises(HTTPException) as error:
                await _require_member_reader(
                    session, uuid4(), server.id, allow_ban_members=allow_ban_members
                )
            assert error.value.status_code == 403
            assert error.value.detail == "Missing required permission"
            incarnation.assert_not_awaited()


async def test_ban_only_role_read_denies_before_target_and_cursor_disclosure():
    reads = importlib.import_module("app.modules.community.member_reads")
    session = AsyncMock()
    with (
        patch(
            "app.modules.community.repository.find_server_for_member",
            return_value=SimpleNamespace(id=uuid4(), access_version=1),
        ),
        patch(
            "app.modules.community.repository.get_effective_permissions",
            return_value=(False, {"ban_members"}),
        ),
        patch("app.modules.community.role_repository.find_member_read_target") as target,
        pytest.raises(HTTPException) as error,
    ):
        await reads.read_member_roles(session, uuid4(), uuid4(), uuid4(), cursor="invalid")
    assert error.value.status_code == 403
    target.assert_not_awaited()
    session.rollback.assert_awaited_once()


@pytest.mark.parametrize(
    "is_owner,grants,expected",
    [
        (False, {"add_reactions", "view_channels"}, True),
        (False, {"add_reactions"}, False),
        (False, {"view_channels", "send_messages"}, False),
        (False, {"administrator"}, True),
        (True, set(), True),
    ],
)
@pytest.mark.parametrize("muted", [False, True])
def test_reaction_presentation_uses_visibility_and_grants_independently_of_mute(
    is_owner,
    grants,
    expected,
    muted,
):
    from datetime import UTC, datetime, timedelta

    from app.modules.community.member_reads import _member_permission_presentation

    now = datetime.now(UTC)
    presentation = _member_permission_presentation(
        grants,
        is_owner,
        now + timedelta(hours=1) if muted else None,
        now,
    )
    assert presentation.eligibility.add_reactions is expected
    assert presentation.explicit_grants == sorted(grants)
    assert presentation.restricted_permissions == (["send_messages", "speak"] if muted else [])


async def test_ordinary_self_read_does_not_grant_other_member_or_roster_access():
    actor, server_id, membership = uuid4(), uuid4(), uuid4()
    session = AsyncMock()
    server = SimpleNamespace(id=server_id)
    with (
        patch("app.modules.community.repository.find_server_for_member", return_value=server),
        patch(
            "app.modules.community.repository.get_effective_permissions",
            return_value=(False, set()),
        ) as permissions,
        patch(
            "app.modules.community.role_repository.find_member_read_actor_membership_id",
            return_value=membership,
        ),
    ):
        assert await _require_member_reader(
            session, actor, server_id, own_membership_id=membership
        ) == (server, membership)
        permissions.assert_not_awaited()
        for options in ({}, {"own_membership_id": uuid4()}, {"allow_ban_members": True}):
            with pytest.raises(HTTPException) as error:
                await _require_member_reader(session, actor, server_id, **options)
            assert error.value.status_code == 403
