"""Policy tests for temporary member mutes and moderator hierarchy."""

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from app.modules.community.moderation import (
    ActiveMuteConflictError,
    InvalidMuteExpiryError,
    MemberMuteDetails,
    ModerationActor,
    ModerationPermissionDeniedError,
    ModerationService,
    ModerationTarget,
    ModerationUnavailableError,
)

NOW = datetime(2026, 10, 4, 12, tzinfo=UTC)


def actor(**changes) -> ModerationActor:
    """Return current moderator facts with a role above the ordinary target."""
    values = {
        "membership_id": uuid4(),
        "is_owner": False,
        "is_administrator": False,
        "can_ban_members": True,
        "highest_role_position": 2,
    }
    values.update(changes)
    return ModerationActor(**values)


def target(**changes) -> ModerationTarget:
    """Return a lower-ranked current membership."""
    values = {
        "membership_id": uuid4(),
        "user_id": uuid4(),
        "is_owner": False,
        "highest_role_position": 3,
    }
    values.update(changes)
    return ModerationTarget(**values)


def mute(**changes) -> MemberMuteDetails:
    """Return one effective mute result."""
    values = {
        "id": uuid4(),
        "server_id": uuid4(),
        "membership_id": uuid4(),
        "created_by_user_id": uuid4(),
        "request_id": uuid4(),
        "reason": "Repeated disruption",
        "created_at": NOW,
        "expires_at": NOW + timedelta(hours=1),
        "revoked_at": None,
        "revoked_by_user_id": None,
    }
    values.update(changes)
    return MemberMuteDetails(**values)


def repository() -> AsyncMock:
    """Build the persistence boundary for one successful moderation request."""
    repo = AsyncMock()
    repo.lock_server.return_value = True
    repo.find_actor.return_value = actor()
    repo.find_target.return_value = target()
    repo.find_by_request.return_value = None
    repo.find_current.return_value = None
    repo.insert_mute_with_event.side_effect = lambda **values: mute(
        server_id=values["server_id"],
        membership_id=values["membership_id"],
        created_by_user_id=values["actor_user_id"],
        request_id=values["request_id"],
        reason=values["reason"],
        created_at=values["created_at"],
        expires_at=values["expires_at"],
    )
    return repo


@pytest.mark.parametrize(
    "current_actor",
    [
        actor(is_owner=True, can_ban_members=False, highest_role_position=None),
        actor(is_administrator=True, can_ban_members=False),
        actor(can_ban_members=True),
    ],
    ids=["owner", "administrator", "ban-members"],
)
async def test_current_moderation_authority_can_create_one_committed_mute(
    current_actor: ModerationActor,
) -> None:
    repo = repository()
    repo.find_actor.return_value = current_actor
    current_target = target()
    repo.find_target.return_value = current_target
    server_id, actor_user_id, request_id = uuid4(), uuid4(), uuid4()
    service = ModerationService(repo, clock=lambda: NOW)

    result, created = await service.apply(
        server_id,
        actor_user_id,
        current_target.membership_id,
        request_id=request_id,
        expires_at=NOW + timedelta(minutes=15),
        reason="  Repeated disruption  ",
    )

    assert created is True
    assert result.server_id == server_id
    assert result.membership_id == current_target.membership_id
    assert result.created_by_user_id == actor_user_id
    assert result.request_id == request_id
    assert result.reason == "Repeated disruption"
    repo.insert_mute_with_event.assert_awaited_once()
    repo.commit.assert_awaited_once()


@pytest.mark.parametrize(
    ("current_actor", "expected_error"),
    [
        (None, ModerationUnavailableError),
        (actor(can_ban_members=False), ModerationPermissionDeniedError),
    ],
    ids=["non-member", "missing-permission"],
)
async def test_missing_current_authority_cannot_change_mute_state(
    current_actor: ModerationActor | None,
    expected_error: type[Exception],
) -> None:
    repo = repository()
    repo.find_actor.return_value = current_actor
    service = ModerationService(repo, clock=lambda: NOW)

    with pytest.raises(expected_error):
        await service.apply(
            uuid4(),
            uuid4(),
            uuid4(),
            request_id=uuid4(),
            expires_at=NOW + timedelta(minutes=15),
            reason=None,
        )

    repo.insert_mute_with_event.assert_not_awaited()
    repo.revoke_mute_with_event.assert_not_awaited()
    repo.commit.assert_not_awaited()


@pytest.mark.parametrize(
    "current_target",
    [
        target(is_owner=True),
        target(highest_role_position=1),
        target(highest_role_position=2),
    ],
    ids=["owner", "higher-role", "equal-role"],
)
async def test_non_owner_cannot_mute_owner_or_equal_or_higher_rank(
    current_target: ModerationTarget,
) -> None:
    repo = repository()
    repo.find_target.return_value = current_target
    service = ModerationService(repo, clock=lambda: NOW)

    with pytest.raises(ModerationPermissionDeniedError):
        await service.apply(
            uuid4(),
            uuid4(),
            current_target.membership_id,
            request_id=uuid4(),
            expires_at=NOW + timedelta(minutes=15),
            reason=None,
        )

    repo.insert_mute_with_event.assert_not_awaited()
    repo.commit.assert_not_awaited()


async def test_self_mute_is_rejected_before_any_state_change() -> None:
    repo = repository()
    current_actor = actor()
    repo.find_actor.return_value = current_actor
    repo.find_target.return_value = target(membership_id=current_actor.membership_id)
    service = ModerationService(repo, clock=lambda: NOW)

    with pytest.raises(ModerationPermissionDeniedError):
        await service.apply(
            uuid4(),
            uuid4(),
            current_actor.membership_id,
            request_id=uuid4(),
            expires_at=NOW + timedelta(minutes=15),
            reason=None,
        )

    repo.insert_mute_with_event.assert_not_awaited()
    repo.commit.assert_not_awaited()


async def test_base_role_ranks_after_positive_positions() -> None:
    repo = repository()
    repo.find_actor.return_value = actor(highest_role_position=20)
    base_member = target(highest_role_position=0)
    repo.find_target.return_value = base_member
    service = ModerationService(repo, clock=lambda: NOW)

    _, created = await service.apply(
        uuid4(),
        uuid4(),
        base_member.membership_id,
        request_id=uuid4(),
        expires_at=NOW + timedelta(minutes=15),
        reason=None,
    )

    assert created is True


async def test_exact_request_replay_returns_original_without_a_second_event() -> None:
    repo = repository()
    original = mute()
    repo.find_by_request.return_value = original
    service = ModerationService(repo, clock=lambda: NOW)

    result, created = await service.apply(
        original.server_id,
        original.created_by_user_id,
        original.membership_id,
        request_id=original.request_id,
        expires_at=original.expires_at,
        reason=original.reason,
    )

    assert result == original
    assert created is False
    repo.find_current.assert_not_awaited()
    repo.insert_mute_with_event.assert_not_awaited()


async def test_different_request_conflicts_with_current_effective_mute() -> None:
    repo = repository()
    repo.find_current.return_value = mute()
    service = ModerationService(repo, clock=lambda: NOW)

    with pytest.raises(ActiveMuteConflictError):
        await service.apply(
            uuid4(),
            uuid4(),
            uuid4(),
            request_id=uuid4(),
            expires_at=NOW + timedelta(minutes=15),
            reason=None,
        )

    repo.insert_mute_with_event.assert_not_awaited()
    repo.commit.assert_not_awaited()


@pytest.mark.parametrize(
    "expires_at",
    [NOW, NOW - timedelta(microseconds=1)],
    ids=["exact-boundary", "past"],
)
async def test_expiry_is_rechecked_after_the_server_lock(expires_at: datetime) -> None:
    repo = repository()
    service = ModerationService(repo, clock=lambda: NOW)

    with pytest.raises(InvalidMuteExpiryError):
        await service.apply(
            uuid4(),
            uuid4(),
            uuid4(),
            request_id=uuid4(),
            expires_at=expires_at,
            reason=None,
        )

    repo.insert_mute_with_event.assert_not_awaited()
    repo.commit.assert_not_awaited()


async def test_expired_history_does_not_block_a_new_mute() -> None:
    repo = repository()
    repo.find_current.return_value = None
    service = ModerationService(repo, clock=lambda: NOW)

    _, created = await service.apply(
        uuid4(),
        uuid4(),
        uuid4(),
        request_id=uuid4(),
        expires_at=NOW + timedelta(minutes=15),
        reason=None,
    )

    assert created is True
    repo.insert_mute_with_event.assert_awaited_once()


async def test_revoke_specific_mute_is_idempotent_and_never_targets_newer_state() -> None:
    repo = repository()
    existing = mute()
    repo.find_mute.return_value = existing
    service = ModerationService(repo, clock=lambda: NOW + timedelta(minutes=1))

    await service.revoke(
        existing.server_id,
        existing.created_by_user_id,
        existing.membership_id,
        existing.id,
    )

    repo.revoke_mute_with_event.assert_awaited_once_with(
        mute_id=existing.id,
        actor_user_id=existing.created_by_user_id,
        changed_at=NOW + timedelta(minutes=1),
    )
    repo.commit.assert_awaited_once()

    repo.reset_mock()
    repo.lock_server.return_value = True
    repo.find_actor.return_value = actor()
    repo.find_target.return_value = target(membership_id=existing.membership_id)
    repo.find_mute.return_value = replace(
        existing,
        revoked_at=NOW + timedelta(minutes=1),
        revoked_by_user_id=existing.created_by_user_id,
    )

    await service.revoke(
        existing.server_id,
        existing.created_by_user_id,
        existing.membership_id,
        existing.id,
    )

    repo.revoke_mute_with_event.assert_not_awaited()
