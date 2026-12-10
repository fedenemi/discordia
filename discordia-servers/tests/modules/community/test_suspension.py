"""Exercise staff suspension policy independently from HTTP and SQLAlchemy."""

from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.modules.community.administration import AdministrativeActor, StaffRequiredError
from app.modules.community.suspension import (
    ServerSuspensionRepository,
    SuspensionMutation,
    reactivate_server,
    suspend_server,
)


def _server(*, suspended: bool, access_version: int = 2):
    """Build just the persisted server facts returned by the repository boundary."""
    return SimpleNamespace(
        id=uuid4(),
        suspended_at=datetime(2026, 10, 3, tzinfo=UTC) if suspended else None,
        access_version=access_version,
    )


async def test_non_staff_is_rejected_before_a_suspension_lookup() -> None:
    repository = AsyncMock(spec=ServerSuspensionRepository)

    with pytest.raises(StaffRequiredError):
        await suspend_server(
            repository,
            AdministrativeActor(uuid4(), False),
            uuid4(),
            "Pending investigation",
        )

    repository.set_suspension.assert_not_awaited()
    repository.commit.assert_not_awaited()


async def test_suspend_persists_the_actor_reason_and_access_fence() -> None:
    repository = AsyncMock(spec=ServerSuspensionRepository)
    actor = AdministrativeActor(uuid4(), True)
    server_id = uuid4()
    acted_at = datetime(2026, 10, 3, 12, tzinfo=UTC)
    server = _server(suspended=True)
    server.id = server_id
    repository.set_suspension.return_value = SuspensionMutation(server, acted_at, changed=True)

    result = await suspend_server(
        repository,
        actor,
        server_id,
        "Pending investigation",
        clock=lambda: acted_at,
    )

    assert result.server_id == server_id
    assert result.suspended is True
    assert result.access_version == 2
    assert result.acted_at == acted_at
    repository.set_suspension.assert_awaited_once_with(
        server_id=server_id,
        actor_user_id=actor.user_id,
        suspended=True,
        reason="Pending investigation",
        acted_at=acted_at,
    )
    repository.commit.assert_awaited_once()


async def test_reactivate_is_idempotent_when_the_repository_reports_current_state() -> None:
    repository = AsyncMock(spec=ServerSuspensionRepository)
    actor = AdministrativeActor(uuid4(), True)
    server = _server(suspended=False, access_version=3)
    acted_at = datetime(2026, 10, 3, 13, tzinfo=UTC)
    repository.set_suspension.return_value = SuspensionMutation(server, acted_at, changed=False)

    result = await reactivate_server(repository, actor, server.id, clock=lambda: acted_at)

    assert result.suspended is False
    assert result.access_version == 3
    repository.set_suspension.assert_awaited_once_with(
        server_id=server.id,
        actor_user_id=actor.user_id,
        suspended=False,
        reason=None,
        acted_at=acted_at,
    )
    repository.commit.assert_awaited_once()


async def test_missing_server_is_not_committed() -> None:
    repository = AsyncMock(spec=ServerSuspensionRepository)
    repository.set_suspension.return_value = None

    with pytest.raises(HTTPException) as error:
        await reactivate_server(repository, AdministrativeActor(uuid4(), True), uuid4())

    assert error.value.status_code == 404
    repository.commit.assert_not_awaited()
