"""Exercise terminal staff deletion policy independently from HTTP and SQLAlchemy."""

from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.modules.community.administration import AdministrativeActor, StaffRequiredError
from app.modules.community.server_deletion import ServerDeletionRepository, delete_server
from app.modules.community.server_deletion_repository import (
    record_server_purge_acknowledgement,
)


def _deletion(server_id, name="Study group", *, completed=False):
    requested_at = datetime(2026, 10, 11, 15, tzinfo=UTC)
    return SimpleNamespace(
        server_id=server_id,
        deletion_event_id=uuid4(),
        server_name=name,
        access_version=4,
        requested_at=requested_at,
        completed_at=requested_at if completed else None,
    )


async def test_non_staff_is_rejected_before_any_deletion_lookup() -> None:
    repository = AsyncMock(spec=ServerDeletionRepository)

    with pytest.raises(StaffRequiredError):
        await delete_server(
            repository,
            AdministrativeActor(uuid4(), False),
            uuid4(),
            "Study group",
        )

    repository.find_deletion.assert_not_awaited()
    repository.lock_active_server.assert_not_awaited()


async def test_staff_starts_one_confirmed_terminal_operation() -> None:
    repository = AsyncMock(spec=ServerDeletionRepository)
    actor = AdministrativeActor(uuid4(), True)
    server = SimpleNamespace(id=uuid4(), name="Study group")
    requested_at = datetime(2026, 10, 11, 15, tzinfo=UTC)
    deletion = _deletion(server.id)
    deletion.requested_at = requested_at
    repository.find_deletion.return_value = None
    repository.lock_active_server.return_value = server
    repository.start_deletion.return_value = deletion

    response = await delete_server(
        repository,
        actor,
        server.id,
        "Study group",
        clock=lambda: requested_at,
    )

    assert response.server_id == server.id
    assert response.deletion_event_id == deletion.deletion_event_id
    assert response.status == "pending"
    repository.start_deletion.assert_awaited_once_with(server, actor.user_id, requested_at)
    repository.commit.assert_awaited_once()


async def test_confirmation_mismatch_never_starts_or_commits() -> None:
    repository = AsyncMock(spec=ServerDeletionRepository)
    repository.find_deletion.return_value = None
    repository.lock_active_server.return_value = SimpleNamespace(id=uuid4(), name="Exact Name")

    with pytest.raises(HTTPException) as error:
        await delete_server(
            repository,
            AdministrativeActor(uuid4(), True),
            uuid4(),
            "exact name",
        )

    assert error.value.status_code == 409
    repository.start_deletion.assert_not_awaited()
    repository.commit.assert_not_awaited()


async def test_retry_returns_the_same_completed_operation_without_another_write() -> None:
    repository = AsyncMock(spec=ServerDeletionRepository)
    server_id = uuid4()
    deletion = _deletion(server_id, completed=True)
    repository.find_deletion.return_value = deletion

    response = await delete_server(
        repository,
        AdministrativeActor(uuid4(), True),
        server_id,
        deletion.server_name,
    )

    assert response.deletion_event_id == deletion.deletion_event_id
    assert response.status == "completed"
    repository.lock_active_server.assert_not_awaited()
    repository.start_deletion.assert_not_awaited()
    repository.commit.assert_not_awaited()


async def test_lost_active_lock_rechecks_a_concurrent_tombstone() -> None:
    repository = AsyncMock(spec=ServerDeletionRepository)
    deletion = _deletion(uuid4())
    repository.find_deletion.side_effect = [None, deletion]
    repository.lock_active_server.return_value = None

    response = await delete_server(
        repository,
        AdministrativeActor(uuid4(), True),
        deletion.server_id,
        deletion.server_name,
    )

    assert response.deletion_event_id == deletion.deletion_event_id
    assert repository.find_deletion.await_count == 2


async def test_receipts_are_correlated_idempotent_and_close_after_both_owners() -> None:
    server_id, source_id = uuid4(), uuid4()
    deletion = _deletion(server_id)
    deletion.deletion_event_id = source_id
    deletion.communications_acknowledged_at = None
    deletion.notifications_acknowledged_at = None
    source = SimpleNamespace(
        server_id=server_id,
        event_type="servers.server_deleted.v1",
        payload={"server_id": str(server_id)},
    )
    session = SimpleNamespace(
        scalar=AsyncMock(return_value=deletion),
        get=AsyncMock(
            side_effect=lambda _model, event_id: source if event_id == source_id else None
        ),
        flush=AsyncMock(),
    )

    with pytest.raises(ValueError):
        await record_server_purge_acknowledgement(session, server_id, uuid4(), "communications")
    await record_server_purge_acknowledgement(session, server_id, source_id, "communications")
    first = deletion.communications_acknowledged_at
    await record_server_purge_acknowledgement(session, server_id, source_id, "communications")
    assert deletion.communications_acknowledged_at == first
    assert deletion.completed_at is None

    await record_server_purge_acknowledgement(session, server_id, source_id, "notifications")
    assert deletion.notifications_acknowledged_at is not None
    assert deletion.completed_at is not None
