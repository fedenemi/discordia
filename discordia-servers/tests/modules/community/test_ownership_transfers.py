"""Exercise ownership policy through its transaction-scoped persistence boundary."""

from dataclasses import replace
from datetime import UTC, datetime
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from app.modules.community.ownership_transfers import (
    OwnershipMember,
    OwnershipServer,
    OwnershipTransferAlreadyResolvedError,
    OwnershipTransferDetails,
    OwnershipTransferNotActionableError,
    OwnershipTransferNotFoundError,
    OwnershipTransferPendingConflictError,
    OwnershipTransferPermissionDeniedError,
    OwnershipTransferSelfTargetError,
    OwnershipTransferService,
    OwnershipTransferTargetError,
    OwnershipTransferUnavailableError,
)

NOW = datetime(2026, 10, 14, 12, 0, tzinfo=UTC)


def repository():
    repo = AsyncMock()
    owner = OwnershipMember(uuid4(), uuid4())
    target = OwnershipMember(uuid4(), uuid4())
    repo.lock_server.return_value = OwnershipServer(uuid4(), owner.membership_id)
    repo.find_member_by_user.return_value = owner
    repo.find_member_by_id.return_value = target
    repo.find_pending.return_value = None
    repo.find_transfer.return_value = None

    def insert(**values):
        return OwnershipTransferDetails(
            id=uuid4(),
            server_id=values["server_id"],
            from_user_id=values["from_user_id"],
            to_user_id=values["target"].user_id,
            target_membership_id=values["target"].membership_id,
            status="pending",
            created_at=values["created_at"],
            resolved_at=None,
        )

    repo.insert_pending.side_effect = insert
    repo.cancel_transfer.side_effect = lambda transfer, resolved_at: replace(
        transfer, status="cancelled", resolved_at=resolved_at
    )
    repo.reject_transfer.side_effect = lambda transfer, resolved_at: replace(
        transfer, status="rejected", resolved_at=resolved_at
    )
    repo.accept_transfer.side_effect = lambda **values: replace(
        values["transfer"], status="accepted", resolved_at=values["resolved_at"]
    )
    return repo, owner, target


def service(repo):
    return OwnershipTransferService(repo, clock=lambda: NOW)


async def propose(repo, owner, target, *, server_id=None):
    if server_id is None:
        server_id = repo.lock_server.return_value.server_id
    return await service(repo).propose(
        server_id,
        owner.user_id,
        target.membership_id,
    )


async def test_owner_proposes_a_current_membership_and_commits_after_insert() -> None:
    repo, owner, target = repository()

    transfer, created = await propose(repo, owner, target)

    assert created is True
    assert transfer.from_user_id == owner.user_id
    assert transfer.to_user_id == target.user_id
    assert transfer.target_membership_id == target.membership_id
    repo.lock_server.assert_awaited_once_with(transfer.server_id)
    repo.find_member_by_user.assert_awaited_once_with(transfer.server_id, owner.user_id)
    repo.find_member_by_id.assert_awaited_once_with(transfer.server_id, target.membership_id)
    operations = [call[0] for call in repo.mock_calls]
    assert operations.index("insert_pending") < operations.index("commit")


@pytest.mark.parametrize("failure", ["server", "actor", "not_owner", "target"])
async def test_missing_or_unauthorized_proposal_never_writes(failure) -> None:
    repo, owner, target = repository()
    server_id = repo.lock_server.return_value.server_id
    if failure == "server":
        repo.lock_server.return_value = None
    elif failure == "actor":
        repo.find_member_by_user.return_value = None
    elif failure == "not_owner":
        repo.find_member_by_user.return_value = replace(owner, membership_id=uuid4())
    else:
        repo.find_member_by_id.return_value = None
    error = (
        OwnershipTransferPermissionDeniedError
        if failure == "not_owner"
        else OwnershipTransferTargetError
        if failure == "target"
        else OwnershipTransferUnavailableError
    )

    with pytest.raises(error):
        await propose(repo, owner, target, server_id=server_id)

    repo.insert_pending.assert_not_awaited()
    repo.commit.assert_not_awaited()


async def test_owner_cannot_target_the_same_membership_incarnation() -> None:
    repo, owner, _ = repository()
    repo.find_member_by_id.return_value = owner

    with pytest.raises(OwnershipTransferSelfTargetError):
        await service(repo).propose(
            repo.lock_server.return_value.server_id, owner.user_id, owner.membership_id
        )

    repo.insert_pending.assert_not_awaited()
    repo.commit.assert_not_awaited()


async def test_exact_pending_proposal_is_a_checked_replay() -> None:
    repo, owner, target = repository()
    original, _ = await propose(repo, owner, target)
    repo.reset_mock()
    repo.lock_server.return_value = OwnershipServer(original.server_id, owner.membership_id)
    repo.find_member_by_user.return_value = owner
    repo.find_member_by_id.return_value = target
    repo.find_pending.return_value = original

    replay, created = await propose(repo, owner, target)

    assert replay == original and created is False
    repo.insert_pending.assert_not_awaited()
    repo.cancel_transfer.assert_not_awaited()
    repo.commit.assert_awaited_once()


async def test_another_current_target_conflicts_with_the_pending_proposal() -> None:
    repo, owner, target = repository()
    original, _ = await propose(repo, owner, target)
    other = OwnershipMember(uuid4(), uuid4())
    repo.reset_mock()
    repo.lock_server.return_value = OwnershipServer(original.server_id, owner.membership_id)
    repo.find_member_by_user.return_value = owner
    repo.find_member_by_id.side_effect = [other, target]
    repo.find_pending.return_value = original

    with pytest.raises(OwnershipTransferPendingConflictError):
        await propose(repo, owner, other)

    repo.insert_pending.assert_not_awaited()
    repo.commit.assert_not_awaited()


@pytest.mark.parametrize("stale", ["owner", "target"])
async def test_stale_pending_proposal_is_cancelled_before_a_new_one(stale) -> None:
    repo, owner, target = repository()
    stale_transfer = OwnershipTransferDetails(
        uuid4(),
        repo.lock_server.return_value.server_id,
        uuid4() if stale == "owner" else owner.user_id,
        uuid4(),
        uuid4(),
        "pending",
        NOW,
        None,
    )
    repo.find_pending.return_value = stale_transfer
    repo.find_member_by_id.side_effect = [target, None]

    transfer, created = await propose(repo, owner, target)

    assert created and transfer.target_membership_id == target.membership_id
    repo.cancel_transfer.assert_awaited_once_with(stale_transfer, NOW)
    repo.insert_pending.assert_awaited_once()
    repo.commit.assert_awaited_once()


@pytest.mark.parametrize("viewer", ["owner", "target"])
async def test_only_current_participants_can_read_the_pending_proposal(viewer) -> None:
    repo, owner, target = repository()
    transfer, _ = await propose(repo, owner, target)
    repo.reset_mock()
    repo.lock_server.return_value = OwnershipServer(transfer.server_id, owner.membership_id)
    repo.find_member_by_user.return_value = owner if viewer == "owner" else target
    repo.find_pending.return_value = transfer
    repo.find_member_by_id.return_value = target

    result = await service(repo).pending(
        transfer.server_id, owner.user_id if viewer == "owner" else target.user_id
    )

    assert result == transfer
    repo.commit.assert_not_awaited()


async def test_third_member_cannot_discover_the_pending_proposal() -> None:
    repo, owner, target = repository()
    transfer, _ = await propose(repo, owner, target)
    third = OwnershipMember(uuid4(), uuid4())
    repo.reset_mock()
    repo.lock_server.return_value = OwnershipServer(transfer.server_id, owner.membership_id)
    repo.find_member_by_user.return_value = third
    repo.find_pending.return_value = transfer

    with pytest.raises(OwnershipTransferNotFoundError):
        await service(repo).pending(transfer.server_id, third.user_id)


@pytest.mark.parametrize("decision", ["accepted", "rejected"])
async def test_target_resolves_once_after_membership_and_owner_revalidation(decision) -> None:
    repo, owner, target = repository()
    transfer, _ = await propose(repo, owner, target)
    repo.reset_mock()
    repo.lock_server.return_value = OwnershipServer(transfer.server_id, owner.membership_id)
    repo.find_member_by_user.return_value = target
    repo.find_member_by_id.return_value = target
    repo.find_transfer.return_value = transfer

    result = await service(repo).resolve(transfer.server_id, target.user_id, transfer.id, decision)

    assert result.status == decision and result.resolved_at == NOW
    if decision == "accepted":
        repo.accept_transfer.assert_awaited_once_with(
            transfer=transfer,
            outgoing_owner_membership_id=owner.membership_id,
            actor_user_id=target.user_id,
            resolved_at=NOW,
        )
        repo.reject_transfer.assert_not_awaited()
    else:
        repo.reject_transfer.assert_awaited_once_with(transfer, NOW)
        repo.accept_transfer.assert_not_awaited()
    repo.commit.assert_awaited_once()


async def test_another_current_member_cannot_resolve_or_discover_the_transfer() -> None:
    repo, owner, target = repository()
    transfer, _ = await propose(repo, owner, target)
    third = OwnershipMember(uuid4(), uuid4())
    repo.reset_mock()
    repo.lock_server.return_value = OwnershipServer(transfer.server_id, owner.membership_id)
    repo.find_member_by_user.return_value = third
    repo.find_transfer.return_value = transfer

    with pytest.raises(OwnershipTransferNotFoundError):
        await service(repo).resolve(transfer.server_id, third.user_id, transfer.id, "accepted")

    repo.accept_transfer.assert_not_awaited()
    repo.reject_transfer.assert_not_awaited()
    repo.commit.assert_not_awaited()


@pytest.mark.parametrize("stale", ["owner", "target", "incarnation"])
async def test_stale_resolution_persists_cancellation_before_reporting_conflict(stale) -> None:
    repo, owner, target = repository()
    transfer, _ = await propose(repo, owner, target)
    repo.reset_mock()
    repo.lock_server.return_value = OwnershipServer(
        transfer.server_id,
        uuid4() if stale == "owner" else owner.membership_id,
    )
    repo.find_member_by_user.return_value = target
    repo.find_transfer.return_value = transfer
    if stale == "target":
        repo.find_member_by_id.return_value = None
    elif stale == "incarnation":
        repo.find_member_by_id.return_value = replace(target, user_id=uuid4())
    else:
        repo.find_member_by_id.return_value = target

    with pytest.raises(OwnershipTransferNotActionableError):
        await service(repo).resolve(transfer.server_id, target.user_id, transfer.id, "accepted")

    repo.cancel_transfer.assert_awaited_once_with(transfer, NOW)
    repo.commit.assert_awaited_once()
    repo.accept_transfer.assert_not_awaited()


@pytest.mark.parametrize("decision", ["accepted", "rejected"])
async def test_same_terminal_decision_replays_without_second_mutation(decision) -> None:
    repo, owner, target = repository()
    transfer, _ = await propose(repo, owner, target)
    terminal = replace(transfer, status=decision, resolved_at=NOW)
    repo.reset_mock()
    repo.lock_server.return_value = OwnershipServer(transfer.server_id, owner.membership_id)
    repo.find_member_by_user.return_value = target
    repo.find_transfer.return_value = terminal

    result = await service(repo).resolve(transfer.server_id, target.user_id, transfer.id, decision)

    assert result == terminal
    repo.accept_transfer.assert_not_awaited()
    repo.reject_transfer.assert_not_awaited()
    repo.cancel_transfer.assert_not_awaited()
    repo.commit.assert_awaited_once()


async def test_opposite_terminal_decision_is_a_conflict() -> None:
    repo, owner, target = repository()
    transfer, _ = await propose(repo, owner, target)
    repo.reset_mock()
    repo.lock_server.return_value = OwnershipServer(transfer.server_id, owner.membership_id)
    repo.find_member_by_user.return_value = target
    repo.find_transfer.return_value = replace(transfer, status="accepted", resolved_at=NOW)

    with pytest.raises(OwnershipTransferAlreadyResolvedError):
        await service(repo).resolve(transfer.server_id, target.user_id, transfer.id, "rejected")

    repo.commit.assert_not_awaited()


async def test_failed_transition_never_crosses_the_commit_boundary() -> None:
    repo, owner, target = repository()
    transfer, _ = await propose(repo, owner, target)
    repo.reset_mock()
    repo.lock_server.return_value = OwnershipServer(transfer.server_id, owner.membership_id)
    repo.find_member_by_user.return_value = target
    repo.find_member_by_id.return_value = target
    repo.find_transfer.return_value = transfer
    repo.accept_transfer.side_effect = RuntimeError("test transition failure")

    with pytest.raises(RuntimeError, match="test transition failure"):
        await service(repo).resolve(transfer.server_id, target.user_id, transfer.id, "accepted")

    repo.commit.assert_not_awaited()
