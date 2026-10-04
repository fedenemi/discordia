"""Verify administrative reactivation policy and its non-cacheable HTTP contract."""

from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from app.modules.identity.administration.service import (
    AccountReactivationRepository,
    AdministrativeAccountNotFoundError,
    AdministrativeActor,
    LockedAdministrativeAccount,
    StaffRequiredError,
    reactivate_account,
)


@pytest.fixture
def repository():
    result = AsyncMock(spec=AccountReactivationRepository)
    result.lock_account.return_value = LockedAdministrativeAccount("suspended", 5)
    result.revoke_sessions.return_value = [uuid4(), uuid4()]
    return result


async def test_non_staff_denied_before_transaction_or_target_discovery(repository):
    with pytest.raises(StaffRequiredError):
        await reactivate_account(repository, AdministrativeActor(uuid4(), False), uuid4())
    repository.transaction.assert_not_called()
    repository.lock_account.assert_not_awaited()


async def test_unknown_target_does_not_write(repository):
    repository.lock_account.return_value = None
    with pytest.raises(AdministrativeAccountNotFoundError):
        await reactivate_account(repository, AdministrativeActor(uuid4(), True), uuid4())
    repository.activate_account.assert_not_awaited()
    repository.record_reactivation.assert_not_called()


async def test_active_target_preserves_sessions_and_history(repository):
    repository.lock_account.return_value = LockedAdministrativeAccount("active", 6)
    await reactivate_account(repository, AdministrativeActor(uuid4(), True), uuid4())
    repository.activate_account.assert_not_awaited()
    repository.revoke_sessions.assert_not_awaited()
    repository.record_reactivation.assert_not_called()
    repository.add_revocation_event.assert_not_called()


@pytest.mark.parametrize("remaining_sessions", [0, 2])
async def test_transition_attributes_audit_and_only_new_revocations(repository, remaining_sessions):
    actor = AdministrativeActor(uuid4(), True)
    target = uuid4()
    sessions = [uuid4() for _ in range(remaining_sessions)]
    repository.revoke_sessions.return_value = sessions
    await reactivate_account(repository, actor, target)
    repository.lock_account.assert_awaited_once_with(target)
    changed_at = repository.activate_account.call_args.args[1]
    assert changed_at.tzinfo is not None
    repository.revoke_sessions.assert_awaited_once_with(target, changed_at)
    repository.record_reactivation.assert_called_once_with(target, actor.user_id, 6, changed_at)
    assert repository.add_revocation_event.call_count == remaining_sessions
    for session_id in sessions:
        repository.add_revocation_event.assert_any_call(target, session_id, changed_at)


async def test_write_failure_exits_transaction_with_error(repository):
    repository.revoke_sessions.side_effect = RuntimeError("test-only-write-failure")
    with pytest.raises(RuntimeError, match="test-only-write-failure"):
        await reactivate_account(repository, AdministrativeActor(uuid4(), True), uuid4())
    context = repository.transaction.return_value
    assert context.__aexit__.call_args.args[0] is RuntimeError
    repository.record_reactivation.assert_not_called()
