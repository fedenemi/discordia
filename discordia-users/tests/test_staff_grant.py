"""Verify the operator staff-grant policy and its command-line translation."""

from unittest.mock import AsyncMock
from uuid import uuid4

import asyncpg
import pytest

from app.modules.identity.administration import grant_staff
from app.modules.identity.administration.service import (
    AdministrativeAccountNotFoundError,
    LockedStaffCandidate,
    StaffGrantRepository,
    StaffGrantResult,
    grant_staff_by_email,
)

EMAIL = "learner@example.test"


@pytest.fixture
def repository():
    result = AsyncMock(spec=StaffGrantRepository)
    result.lock_account_by_email.return_value = LockedStaffCandidate(uuid4(), "active", 5, False)
    result.revoke_sessions.return_value = [uuid4(), uuid4()]
    return result


async def test_unknown_email_does_not_write(repository):
    repository.lock_account_by_email.return_value = None
    with pytest.raises(AdministrativeAccountNotFoundError):
        await grant_staff_by_email(repository, EMAIL)
    repository.mark_staff.assert_not_awaited()
    repository.revoke_sessions.assert_not_awaited()
    repository.record_staff_grant.assert_not_called()


async def test_existing_staff_preserves_version_sessions_and_history(repository):
    account = LockedStaffCandidate(uuid4(), "active", 7, True)
    repository.lock_account_by_email.return_value = account
    result = await grant_staff_by_email(repository, EMAIL)
    assert result == StaffGrantResult(account.user_id, False, "active", 0)
    repository.mark_staff.assert_not_awaited()
    repository.revoke_sessions.assert_not_awaited()
    repository.record_staff_grant.assert_not_called()
    repository.add_revocation_event.assert_not_called()


@pytest.mark.parametrize("open_sessions", [0, 2])
async def test_grant_advances_version_audits_and_revokes_open_sessions(repository, open_sessions):
    account = repository.lock_account_by_email.return_value
    sessions = [uuid4() for _ in range(open_sessions)]
    repository.revoke_sessions.return_value = sessions
    result = await grant_staff_by_email(repository, "  Learner@Example.TEST ")
    repository.lock_account_by_email.assert_awaited_once_with(EMAIL)
    changed_at = repository.mark_staff.call_args.args[2]
    assert changed_at.tzinfo is not None
    repository.mark_staff.assert_awaited_once_with(account.user_id, 6, changed_at)
    repository.revoke_sessions.assert_awaited_once_with(account.user_id, changed_at)
    repository.record_staff_grant.assert_called_once_with(account.user_id, 6, changed_at)
    assert repository.add_revocation_event.call_count == open_sessions
    for session_id in sessions:
        repository.add_revocation_event.assert_any_call(account.user_id, session_id, changed_at)
    assert result == StaffGrantResult(account.user_id, True, "active", open_sessions)


async def test_suspended_account_is_granted_and_reported_as_suspended(repository):
    account = LockedStaffCandidate(uuid4(), "suspended", 2, False)
    repository.lock_account_by_email.return_value = account
    result = await grant_staff_by_email(repository, EMAIL)
    assert result.newly_granted is True and result.status == "suspended"
    assert "suspended" in grant_staff.describe(result)


async def test_write_failure_exits_transaction_with_error(repository):
    repository.revoke_sessions.side_effect = RuntimeError("test-only-write-failure")
    with pytest.raises(RuntimeError, match="test-only-write-failure"):
        await grant_staff_by_email(repository, EMAIL)
    context = repository.transaction.return_value
    assert context.__aexit__.call_args.args[0] is RuntimeError
    repository.record_staff_grant.assert_not_called()


@pytest.fixture
def command_environment(monkeypatch, tmp_path):
    """Give the command complete disposable settings and no ``.env`` to read."""
    monkeypatch.chdir(tmp_path)
    values = {
        "DATABASE_HOST": "database.invalid",
        "DATABASE_PORT": "5432",
        "DATABASE_NAME": "discordia_users_test",
        "DATABASE_MIGRATION_USER": "discordia_users_test_migration",
        "DATABASE_MIGRATION_PASSWORD": "test-only-migration-password",
        "DATABASE_RUNTIME_ROLE": "discordia_users_test_app",
    }
    for name, value in values.items():
        monkeypatch.setenv(name, value)
    return values


def run_main(monkeypatch, outcome):
    runner = AsyncMock(side_effect=[outcome])
    monkeypatch.setattr(grant_staff, "run_grant", runner)
    return grant_staff.main([EMAIL]), runner


def test_command_reports_a_new_grant_by_account_id_only(command_environment, monkeypatch, capsys):
    user_id = uuid4()
    code, runner = run_main(monkeypatch, StaffGrantResult(user_id, True, "active", 1))
    output = capsys.readouterr()
    assert code == 0 and output.err == ""
    assert f"Granted platform staff to account {user_id}" in output.out
    assert "Revoked 1 open session(s)" in output.out and "sign in again" in output.out
    assert EMAIL not in output.out
    settings, email = runner.await_args.args
    assert settings.database_migration_user == command_environment["DATABASE_MIGRATION_USER"]
    assert email == EMAIL


def test_command_reports_existing_staff_as_success(command_environment, monkeypatch, capsys):
    user_id = uuid4()
    code, _ = run_main(monkeypatch, StaffGrantResult(user_id, False, "active", 0))
    assert code == 0
    assert f"Account {user_id} is already platform staff" in capsys.readouterr().out


def test_command_fails_clearly_for_an_unknown_email(command_environment, monkeypatch, capsys):
    code, _ = run_main(monkeypatch, AdministrativeAccountNotFoundError())
    output = capsys.readouterr()
    assert code == 1 and output.out == ""
    assert "No account is registered with that email" in output.err
    assert EMAIL not in output.err


def test_command_names_missing_settings_without_values(command_environment, monkeypatch, capsys):
    monkeypatch.delenv("DATABASE_MIGRATION_PASSWORD")
    monkeypatch.delenv("DATABASE_HOST")
    runner = AsyncMock()
    monkeypatch.setattr(grant_staff, "run_grant", runner)
    assert grant_staff.main([EMAIL]) == 2
    error = capsys.readouterr().err
    assert "DATABASE_HOST, DATABASE_MIGRATION_PASSWORD" in error
    assert command_environment["DATABASE_MIGRATION_USER"] not in error
    runner.assert_not_awaited()


@pytest.mark.parametrize(
    "failure",
    [
        ConnectionRefusedError("database.invalid:5432 refused"),
        # asyncpg raises a rejected connection itself, outside SQLAlchemy's error types.
        asyncpg.InvalidPasswordError("rejected discordia_users_test_migration at database.invalid"),
    ],
)
def test_command_hides_driver_details_on_database_failure(
    command_environment, monkeypatch, capsys, failure
):
    code, _ = run_main(monkeypatch, failure)
    output = capsys.readouterr()
    assert code == 3 and output.out == ""
    assert type(failure).__name__ in output.err and "run the command again" in output.err
    assert "database.invalid" not in output.err
    assert command_environment["DATABASE_MIGRATION_USER"] not in output.err


def test_command_requires_the_email_argument(command_environment, capsys):
    with pytest.raises(SystemExit) as exit_info:
        grant_staff.main([])
    assert exit_info.value.code == 2
    assert "email" in capsys.readouterr().err
