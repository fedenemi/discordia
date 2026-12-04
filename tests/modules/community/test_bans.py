"""Exercise ban authorization and retries that survive membership removal."""

from dataclasses import replace
from datetime import UTC, datetime
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from app.modules.community.moderation import (
    InvalidBanListCursorError,
    ModerationActor,
    ModerationPermissionDeniedError,
    ModerationService,
    ModerationTarget,
    ModerationUnavailableError,
    ServerBanConflictError,
    ServerBanDetails,
)


def repository():
    repo = AsyncMock()
    repo.lock_server.return_value = True
    repo.find_actor.return_value = ModerationActor(uuid4(), False, False, True, 2)
    repo.find_target_user.return_value = ModerationTarget(uuid4(), uuid4(), False, 3)
    repo.find_ban_by_request.return_value = None
    repo.find_current_ban.return_value = None
    repo.insert_ban_with_event.side_effect = lambda **values: ServerBanDetails(
        id=uuid4(),
        server_id=values["server_id"],
        user_id=values["target"].user_id,
        created_by_user_id=values["actor_user_id"],
        request_id=values["request_id"],
        reason=values["reason"],
        created_at=values["created_at"],
        revoked_at=None,
        revoked_by_user_id=None,
    )
    return repo


async def apply(repo, **changes):
    values = dict(request_id=uuid4(), reason="  Disruption  ")
    values.update(changes)
    return await ModerationService(repo).apply_ban(
        uuid4(), uuid4(), repo.find_target_user.return_value.user_id, **values
    )


@pytest.mark.parametrize("authority", ["owner", "administrator", "ban_members"])
async def test_current_authority_commits_ban(authority):
    repo = repository()
    repo.find_actor.return_value = replace(
        repo.find_actor.return_value,
        is_owner=authority == "owner",
        is_administrator=authority == "administrator",
        can_ban_members=authority == "ban_members",
    )
    result, created = await apply(repo)
    assert created and result.reason == "Disruption"
    repo.lock_server.assert_awaited_once_with(result.server_id, active_only=True)
    repo.commit.assert_awaited_once()


@pytest.mark.parametrize("state", ["server", "actor", "permission", "target"])
async def test_unavailable_or_unauthorized_never_writes(state):
    repo = repository()
    if state == "server":
        repo.lock_server.return_value = False
    if state == "actor":
        repo.find_actor.return_value = None
    if state == "permission":
        repo.find_actor.return_value = replace(repo.find_actor.return_value, can_ban_members=False)
    target_user_id = repo.find_target_user.return_value.user_id
    if state == "target":
        repo.find_target_user.return_value = None
    error = ModerationPermissionDeniedError if state == "permission" else ModerationUnavailableError
    with pytest.raises(error):
        await ModerationService(repo).apply_ban(
            uuid4(), uuid4(), target_user_id, request_id=uuid4(), reason=None
        )
    repo.insert_ban_with_event.assert_not_awaited()
    repo.commit.assert_not_awaited()


@pytest.mark.parametrize("administrator", [False, True])
@pytest.mark.parametrize("target_kind", ["self", "owner", "equal", "higher"])
async def test_administrator_does_not_bypass_target_guards(administrator, target_kind):
    repo = repository()
    actor = replace(repo.find_actor.return_value, is_administrator=administrator)
    repo.find_actor.return_value = actor
    changes = {
        "self": {"membership_id": actor.membership_id},
        "owner": {"is_owner": True},
        "equal": {"highest_role_position": 2},
        "higher": {"highest_role_position": 1},
    }
    repo.find_target_user.return_value = replace(
        repo.find_target_user.return_value, **changes[target_kind]
    )
    with pytest.raises(ModerationPermissionDeniedError):
        await apply(repo)
    repo.insert_ban_with_event.assert_not_awaited()


@pytest.mark.parametrize("position", [None, 0])
async def test_base_or_unassigned_target_is_last(position):
    repo = repository()
    repo.find_target_user.return_value = replace(
        repo.find_target_user.return_value, highest_role_position=position
    )
    _, created = await apply(repo, reason="   ")
    assert created
    assert repo.insert_ban_with_event.call_args.kwargs["reason"] is None


@pytest.mark.parametrize("revoked", [False, True])
async def test_exact_replay_survives_deleted_membership_and_never_rebans(revoked):
    repo = repository()
    original, _ = await apply(repo)
    if revoked:
        original = replace(original, revoked_at=datetime.now(UTC), revoked_by_user_id=uuid4())
    repo.reset_mock()
    repo.find_ban_by_request.return_value = original
    repo.find_target_user.return_value = None
    result, created = await ModerationService(repo).apply_ban(
        original.server_id,
        original.created_by_user_id,
        original.user_id,
        request_id=original.request_id,
        reason=" Disruption ",
    )
    assert result == original and not created
    repo.find_target_user.assert_not_awaited()
    repo.find_current_ban.assert_not_awaited()
    repo.insert_ban_with_event.assert_not_awaited()


async def test_ban_is_logged_once_without_its_reason_and_a_replay_is_silent(action_lines):
    repo = repository()
    original, _ = await apply(repo)
    repo.find_ban_by_request.return_value = original
    await ModerationService(repo).apply_ban(
        original.server_id,
        original.created_by_user_id,
        original.user_id,
        request_id=original.request_id,
        reason="Disruption",
    )

    assert action_lines() == [
        {
            "message": "Member banned",
            "server_id": str(original.server_id),
            "ban_id": str(original.id),
            "target_user_id": str(original.user_id),
            "actor_user_id": str(original.created_by_user_id),
        }
    ]


@pytest.mark.parametrize("changed", ["user", "reason", "active"])
async def test_different_commands_conflict_without_target_lookup(changed):
    repo = repository()
    original, _ = await apply(repo)
    repo.reset_mock()
    repo.find_ban_by_request.return_value = original if changed != "active" else None
    repo.find_current_ban.return_value = original
    with pytest.raises(ServerBanConflictError):
        await ModerationService(repo).apply_ban(
            original.server_id,
            original.created_by_user_id,
            uuid4() if changed == "user" else original.user_id,
            request_id=original.request_id,
            reason="Changed" if changed == "reason" else original.reason,
        )
    repo.find_target_user.assert_not_awaited()
    repo.insert_ban_with_event.assert_not_awaited()


async def test_current_read_requires_fresh_active_actor_but_no_target_membership():
    repo = repository()
    original, _ = await apply(repo)
    repo.reset_mock()
    repo.find_current_ban.return_value = original
    service = ModerationService(repo)
    assert await service.current_ban(original.server_id, uuid4(), original.user_id) == original
    assert repo.find_actor.call_args.kwargs == {"active_only": True}
    repo.find_target_user.assert_not_awaited()
    repo.commit.assert_not_awaited()
    repo.find_current_ban.return_value = None
    with pytest.raises(ModerationUnavailableError):
        await service.current_ban(original.server_id, uuid4(), original.user_id)


@pytest.mark.parametrize("authority", ["owner", "administrator", "ban_members"])
async def test_revoke_uses_current_actor_without_target_membership_or_hierarchy(authority):
    repo = repository()
    original, _ = await apply(repo)
    repo.reset_mock()
    actor_id = uuid4()
    repo.find_actor.return_value = ModerationActor(
        uuid4(), authority == "owner", authority == "administrator", authority == "ban_members", 99
    )
    repo.find_ban.return_value = original
    repo.revoke_ban.side_effect = lambda **values: replace(
        values["ban"], revoked_at=values["changed_at"], revoked_by_user_id=values["actor_user_id"]
    )
    result = await ModerationService(repo).revoke_ban(original.server_id, actor_id, original.id)
    assert result.revoked_by_user_id == actor_id and result.revoked_at >= original.created_at
    assert result.created_by_user_id == original.created_by_user_id
    repo.lock_server.assert_awaited_once_with(original.server_id, active_only=True)
    repo.find_actor.assert_awaited_once_with(original.server_id, actor_id, active_only=True)
    repo.find_ban.assert_awaited_once_with(original.server_id, original.id)
    repo.find_target_user.assert_not_awaited()
    repo.find_target.assert_not_awaited()
    repo.find_current_ban.assert_not_awaited()
    repo.commit.assert_awaited_once()


@pytest.mark.parametrize("state", ["server", "actor", "permission", "ban"])
async def test_revoke_authorizes_before_discovering_ban(state):
    repo = repository()
    repo.find_ban.return_value = None
    if state == "server":
        repo.lock_server.return_value = False
    if state == "actor":
        repo.find_actor.return_value = None
    if state == "permission":
        repo.find_actor.return_value = replace(repo.find_actor.return_value, can_ban_members=False)
    error = ModerationPermissionDeniedError if state == "permission" else ModerationUnavailableError
    with pytest.raises(error):
        await ModerationService(repo).revoke_ban(uuid4(), uuid4(), uuid4())
    if state != "ban":
        repo.find_ban.assert_not_awaited()
    repo.revoke_ban.assert_not_awaited()
    repo.commit.assert_not_awaited()


async def test_revoke_replay_keeps_first_actor_and_time_without_consulting_current_ban():
    repo = repository()
    original, _ = await apply(repo)
    revoked = replace(original, revoked_at=datetime.now(UTC), revoked_by_user_id=uuid4())
    repo.reset_mock()
    repo.find_ban.return_value = revoked
    result = await ModerationService(repo).revoke_ban(original.server_id, uuid4(), original.id)
    assert result == revoked
    repo.revoke_ban.assert_not_awaited()
    repo.find_current_ban.assert_not_awaited()
    repo.commit.assert_awaited_once()


async def test_revoke_audit_time_respects_existing_database_constraint():
    repo = repository()
    original, _ = await apply(repo)
    repo.find_ban.return_value = original
    service = ModerationService(repo, clock=lambda: datetime(2000, 1, 1, tzinfo=UTC))
    await service.revoke_ban(original.server_id, uuid4(), original.id)
    assert repo.revoke_ban.call_args.kwargs["changed_at"] == original.created_at


@pytest.mark.parametrize("authority", ["owner", "administrator", "ban_members"])
@pytest.mark.parametrize("has_more", [False, True])
async def test_list_authorizes_each_page_and_trims_lookahead_without_writes(authority, has_more):
    repo = repository()
    original, _ = await apply(repo)
    repo.reset_mock()
    repo.find_actor.return_value = ModerationActor(
        uuid4(), authority == "owner", authority == "administrator", authority == "ban_members", 99
    )
    anchor = replace(original, revoked_at=datetime.now(UTC), revoked_by_user_id=uuid4())
    repo.find_ban_cursor.return_value = anchor
    repo.list_active_bans.return_value = [original, replace(original, id=uuid4())][: 1 + has_more]
    page, cursor = await ModerationService(repo).list_bans(
        original.server_id, original.created_by_user_id, limit=1, cursor=anchor.id
    )
    assert page == [original] and cursor == (original.id if has_more else None)
    assert [call[0] for call in repo.mock_calls] == [
        "find_actor",
        "find_ban_cursor",
        "list_active_bans",
    ]
    repo.find_actor.assert_awaited_once_with(
        original.server_id, original.created_by_user_id, active_only=True
    )
    repo.list_active_bans.assert_awaited_once_with(original.server_id, 1, anchor)


async def test_list_empty_catalog_needs_no_cursor_lookup():
    repo = repository()
    repo.list_active_bans.return_value = []
    assert await ModerationService(repo).list_bans(uuid4(), uuid4(), limit=50, cursor=None) == (
        [],
        None,
    )
    repo.find_ban_cursor.assert_not_awaited()
    repo.commit.assert_not_awaited()
    repo.lock_server.assert_not_awaited()


@pytest.mark.parametrize("state", ["actor", "permission", "cursor"])
async def test_list_denials_precede_protected_cursor_and_page_reads(state):
    repo = repository()
    repo.find_ban_cursor.return_value = None
    if state == "actor":
        repo.find_actor.return_value = None
    if state == "permission":
        repo.find_actor.return_value = replace(repo.find_actor.return_value, can_ban_members=False)
    errors = {
        "actor": ModerationUnavailableError,
        "permission": ModerationPermissionDeniedError,
        "cursor": InvalidBanListCursorError,
    }
    with pytest.raises(errors[state]):
        await ModerationService(repo).list_bans(uuid4(), uuid4(), limit=50, cursor=uuid4())
    if state != "cursor":
        repo.find_ban_cursor.assert_not_awaited()
    repo.list_active_bans.assert_not_awaited()
    repo.commit.assert_not_awaited()
