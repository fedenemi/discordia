"""Exercise owner authority, retained privacy and lossless deletion projection."""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from app.modules.community.administration import AdministrativeActor
from app.modules.community.server_deletion import (
    ServerDeletionRepository,
    delete_server_as_owner,
    get_server_deletion,
)
from app.modules.community.server_deletion_schemas import (
    DeleteServerRequest,
    OwnerServerDeletionResponse,
)


@pytest.fixture
def context():
    user_id, server_id, membership_id = uuid4(), uuid4(), uuid4()
    deletion = SimpleNamespace(
        server_id=server_id,
        deletion_event_id=uuid4(),
        server_name="Study group",
        requested_by_user_id=user_id,
        access_version=9007199254740993,
        requested_at=datetime(2026, 10, 19, tzinfo=UTC),
        completed_at=None,
    )
    repository = AsyncMock(spec=ServerDeletionRepository)
    repository.find_deletion.return_value = None
    repository.lock_active_server.return_value = SimpleNamespace(
        id=server_id, name="Study group", suspended_at=None, owner_membership_id=membership_id
    )
    repository.find_membership.return_value = SimpleNamespace(id=membership_id)
    repository.start_deletion.return_value = deletion
    return SimpleNamespace(user_id=user_id, server_id=server_id, deletion=deletion, repo=repository)


async def test_owner_checks_membership_after_fence_and_reuses_terminal_writer(context):
    result = await delete_server_as_owner(
        context.repo, context.user_id, context.server_id, "Study group"
    )
    assert result.access_version == "9007199254740993"
    assert result.status == "pending"
    assert [call[0] for call in context.repo.mock_calls] == [
        "find_deletion",
        "lock_active_server",
        "find_membership",
        "start_deletion",
        "commit",
    ]
    args = context.repo.start_deletion.await_args.args
    assert args[0] is context.repo.lock_active_server.return_value
    assert args[1] == context.user_id
    assert args[2].tzinfo is UTC
    context.repo.commit.assert_awaited_once()


@pytest.mark.parametrize(
    "case,expected",
    [("suspended", 404), ("nonmember", 404), ("nonowner", 403), ("name", 409), ("missing", 404)],
)
async def test_fresh_denials_never_write(context, case, expected):
    if case == "suspended":
        context.repo.lock_active_server.return_value.suspended_at = datetime.now(UTC)
    elif case == "nonmember":
        context.repo.find_membership.return_value = None
    elif case == "nonowner":
        context.repo.find_membership.return_value = SimpleNamespace(id=uuid4())
    elif case == "missing":
        context.repo.lock_active_server.return_value = None
    with pytest.raises(HTTPException) as error:
        await delete_server_as_owner(context.repo, context.user_id, context.server_id, "wrong")
    assert error.value.status_code == expected
    context.repo.start_deletion.assert_not_awaited()
    context.repo.commit.assert_not_awaited()


@pytest.mark.parametrize("completed", [False, True])
@pytest.mark.parametrize("lost_lock", [False, True])
async def test_requester_replay_returns_stable_operation_without_writes(
    context, completed, lost_lock
):
    if completed:
        context.deletion.completed_at = context.deletion.requested_at + timedelta(seconds=1)
    context.repo.find_deletion.side_effect = (
        [None, context.deletion] if lost_lock else [context.deletion]
    )
    context.repo.lock_active_server.return_value = None
    result = await delete_server_as_owner(
        context.repo, context.user_id, context.server_id, "Study group"
    )
    assert result.deletion_event_id == context.deletion.deletion_event_id
    assert result.status == ("completed" if completed else "pending")
    context.repo.find_membership.assert_not_awaited()
    context.repo.start_deletion.assert_not_awaited()
    context.repo.commit.assert_not_awaited()


@pytest.mark.parametrize("confirmation", ["Study group", "wrong"])
@pytest.mark.parametrize("lost_lock", [False, True])
async def test_terminal_nonrequester_cannot_probe_confirmation(context, confirmation, lost_lock):
    context.repo.find_deletion.side_effect = (
        [None, context.deletion] if lost_lock else [context.deletion]
    )
    context.repo.lock_active_server.return_value = None
    with pytest.raises(HTTPException) as error:
        await delete_server_as_owner(context.repo, uuid4(), context.server_id, confirmation)
    assert (error.value.status_code, error.value.detail) == (404, "Server deletion not found")
    assert context.repo.lock_active_server.await_count == int(lost_lock)
    context.repo.commit.assert_not_awaited()


@pytest.mark.parametrize(
    "raw,normalized",
    [
        ("\tStudy group\n", "Study group"),
        (" Study  group ", "Study  group"),
        ("e\u0301", "e\u0301"),
        ("Équipe", "Équipe"),
    ],
)
def test_confirmation_preserves_case_internal_spacing_and_unicode(raw, normalized):
    assert DeleteServerRequest(confirm_server_name=raw).confirm_server_name == normalized


async def test_requester_terminal_mismatch_does_not_write(context):
    context.repo.find_deletion.return_value = context.deletion
    with pytest.raises(HTTPException) as error:
        await delete_server_as_owner(context.repo, context.user_id, context.server_id, "wrong")
    assert error.value.status_code == 409
    context.repo.commit.assert_not_awaited()


@pytest.mark.parametrize(
    "requester,staff,exists,allowed",
    [
        (True, False, True, True),
        (False, True, True, True),
        (False, False, True, False),
        (True, False, False, False),
        (False, True, False, False),
    ],
)
async def test_recovery_uses_only_retained_requester_or_current_staff(
    context, requester, staff, exists, allowed
):
    context.repo.find_deletion.return_value = context.deletion if exists else None
    actor = AdministrativeActor(context.user_id if requester else uuid4(), staff)
    if allowed:
        result = await get_server_deletion(context.repo, actor, context.server_id)
        assert result.access_version == "9007199254740993"
        assert set(result.model_dump()) == {
            "server_id",
            "deletion_event_id",
            "access_version",
            "status",
            "requested_at",
            "completed_at",
        }
    else:
        with pytest.raises(HTTPException) as error:
            await get_server_deletion(context.repo, actor, context.server_id)
        assert (error.value.status_code, error.value.detail) == (404, "Server deletion not found")
    context.repo.lock_active_server.assert_not_awaited()
    context.repo.find_membership.assert_not_awaited()
    context.repo.commit.assert_not_awaited()


@pytest.mark.parametrize(
    "revision",
    [
        1,
        "0",
        "01",
        "+1",
        "-1",
        " 1",
        "1 ",
        "1.0",
        "1\n",
        "9223372036854775808",
        "99999999999999999999",
    ],
)
def test_lossless_result_rejects_noncanonical_or_overflow_revision(context, revision):
    values = vars(context.deletion) | {"access_version": revision, "status": "pending"}
    values.pop("server_name")
    values.pop("requested_by_user_id")
    with pytest.raises(ValidationError):
        OwnerServerDeletionResponse(**values)


@pytest.mark.parametrize("revision", ["1", "9007199254740993", "9223372036854775807"])
def test_lossless_result_accepts_exact_bigint_boundaries(context, revision):
    result = OwnerServerDeletionResponse(
        server_id=context.server_id,
        deletion_event_id=context.deletion.deletion_event_id,
        access_version=revision,
        status="pending",
        requested_at=context.deletion.requested_at,
        completed_at=None,
    )
    assert result.model_dump(mode="json")["access_version"] == revision


@pytest.mark.parametrize("status,offset", [("completed", None), ("pending", 1), ("completed", -1)])
def test_result_rejects_inconsistent_completion(context, status, offset):
    with pytest.raises(ValidationError):
        OwnerServerDeletionResponse(
            server_id=context.server_id,
            deletion_event_id=context.deletion.deletion_event_id,
            access_version="1",
            status=status,
            requested_at=context.deletion.requested_at,
            completed_at=None
            if offset is None
            else context.deletion.requested_at + timedelta(seconds=offset),
        )
