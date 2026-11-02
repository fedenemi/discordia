"""Verify current moderation authority and exact-incarnation expulsion policy."""

from dataclasses import replace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from app.modules.community.moderation import (
    ModerationActor,
    ModerationPermissionDeniedError,
    ModerationService,
    ModerationTarget,
    ModerationUnavailableError,
)


def repository():
    repo = AsyncMock()
    repo.lock_server.return_value = True
    repo.find_actor.return_value = ModerationActor(uuid4(), False, False, True, 2)
    repo.find_target.return_value = ModerationTarget(uuid4(), uuid4(), False, 3)
    return repo


async def kick(repo):
    await ModerationService(repo).kick_member(
        uuid4(), uuid4(), repo.find_target.return_value.membership_id
    )


@pytest.mark.parametrize("authority", ["owner", "administrator", "ban_members"])
async def test_current_authority_removes_only_the_locked_incarnation(authority):
    repo = repository()
    repo.find_actor.return_value = replace(
        repo.find_actor.return_value,
        is_owner=authority == "owner",
        is_administrator=authority == "administrator",
        can_ban_members=authority == "ban_members",
    )
    server, actor = uuid4(), uuid4()
    target = repo.find_target.return_value
    await ModerationService(repo).kick_member(server, actor, target.membership_id)
    repo.lock_server.assert_awaited_once_with(server, active_only=True)
    repo.find_actor.assert_awaited_once_with(server, actor, active_only=True)
    repo.find_target.assert_awaited_once_with(server, target.membership_id, lock=True)
    values = repo.remove_member_with_event.call_args.kwargs
    assert values["server_id"] == server and values["target"] == target
    assert values["actor_user_id"] == actor and values["changed_at"].tzinfo is not None
    assert [call[0] for call in repo.mock_calls] == [
        "lock_server",
        "find_actor",
        "find_target",
        "remove_member_with_event",
        "commit",
    ]
    repo.insert_ban_with_event.assert_not_awaited()


@pytest.mark.parametrize("state", ["server", "actor", "permission"])
async def test_denial_precedes_target_discovery_and_never_mutates(state):
    repo = repository()
    if state == "server":
        repo.lock_server.return_value = False
    elif state == "actor":
        repo.find_actor.return_value = None
    else:
        repo.find_actor.return_value = replace(repo.find_actor.return_value, can_ban_members=False)
    error = ModerationPermissionDeniedError if state == "permission" else ModerationUnavailableError
    with pytest.raises(error):
        await kick(repo)
    repo.find_target.assert_not_awaited()
    repo.remove_member_with_event.assert_not_awaited()
    repo.commit.assert_not_awaited()


@pytest.mark.parametrize("administrator", [False, True])
@pytest.mark.parametrize("kind", ["self", "owner", "equal", "higher"])
async def test_administrator_cannot_bypass_target_guards(administrator, kind):
    repo = repository()
    repo.find_actor.return_value = replace(
        repo.find_actor.return_value, is_administrator=administrator
    )
    changes = {
        "self": {"membership_id": repo.find_actor.return_value.membership_id},
        "owner": {"is_owner": True},
        "equal": {"highest_role_position": 2},
        "higher": {"highest_role_position": 1},
    }
    repo.find_target.return_value = replace(repo.find_target.return_value, **changes[kind])
    with pytest.raises(ModerationPermissionDeniedError):
        await kick(repo)
    repo.remove_member_with_event.assert_not_awaited()
    repo.commit.assert_not_awaited()


@pytest.mark.parametrize("position", [None, 0])
async def test_base_and_unassigned_targets_rank_last(position):
    repo = repository()
    repo.find_target.return_value = replace(
        repo.find_target.return_value, highest_role_position=position
    )
    await kick(repo)
    repo.remove_member_with_event.assert_awaited_once()


async def test_authorized_missing_incarnation_is_a_committed_noop():
    repo = repository()
    repo.find_target.return_value = None
    server, actor, old_membership = uuid4(), uuid4(), uuid4()
    await ModerationService(repo).kick_member(server, actor, old_membership)
    repo.find_target.assert_awaited_once_with(server, old_membership, lock=True)
    repo.remove_member_with_event.assert_not_awaited()
    repo.find_target_user.assert_not_awaited()
    repo.commit.assert_awaited_once()


async def test_owner_can_remove_a_stronger_nonowner_but_unranked_nonowner_cannot():
    repo = repository()
    repo.find_actor.return_value = replace(
        repo.find_actor.return_value, is_owner=True, highest_role_position=None
    )
    await kick(repo)
    repo.find_actor.return_value = replace(repo.find_actor.return_value, is_owner=False)
    repo.reset_mock()
    with pytest.raises(ModerationPermissionDeniedError):
        await kick(repo)
    repo.remove_member_with_event.assert_not_awaited()
