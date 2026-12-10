"""Coordinate idempotent staff suspension commands without depending on HTTP or SQLAlchemy."""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Protocol
from uuid import UUID

from fastapi import HTTPException, status

from app.core.action_log import log_action
from app.modules.community.administration import AdministrativeActor, StaffRequiredError
from app.modules.community.models import Server
from app.modules.community.schemas import ServerSuspensionResponse


@dataclass(frozen=True, slots=True)
class SuspensionMutation:
    """Describe the durable outcome of one serialized suspension command."""

    server: Server
    acted_at: datetime
    changed: bool


class ServerSuspensionRepository(Protocol):
    """Persist the state, access fence, and outbox event in one transaction."""

    async def set_suspension(
        self,
        *,
        server_id: UUID,
        actor_user_id: UUID,
        suspended: bool,
        reason: str | None,
        acted_at: datetime,
    ) -> SuspensionMutation | None: ...

    async def commit(self) -> None: ...


async def suspend_server(
    repository: ServerSuspensionRepository,
    actor: AdministrativeActor,
    server_id: UUID,
    reason: str | None,
    *,
    clock: Callable[[], datetime] | None = None,
) -> ServerSuspensionResponse:
    """Suspend a server without touching channels, roles, or memberships."""
    return await _set_suspension(repository, actor, server_id, True, reason, clock=clock)


async def reactivate_server(
    repository: ServerSuspensionRepository,
    actor: AdministrativeActor,
    server_id: UUID,
    *,
    clock: Callable[[], datetime] | None = None,
) -> ServerSuspensionResponse:
    """Restore normal access while preserving all existing community content."""
    return await _set_suspension(repository, actor, server_id, False, None, clock=clock)


async def _set_suspension(
    repository: ServerSuspensionRepository,
    actor: AdministrativeActor,
    server_id: UUID,
    suspended: bool,
    reason: str | None,
    *,
    clock: Callable[[], datetime] | None,
) -> ServerSuspensionResponse:
    """Use the shared DIS-241 staff actor before beginning any database work."""
    if not actor.is_staff:
        raise StaffRequiredError
    acted_at = (clock or (lambda: datetime.now(UTC)))()
    result = await repository.set_suspension(
        server_id=server_id,
        actor_user_id=actor.user_id,
        suspended=suspended,
        reason=reason,
        acted_at=acted_at,
    )
    if result is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Server not found")
    await repository.commit()
    if result.changed:
        log_action(
            "Server suspended" if suspended else "Server reactivated",
            server_id=server_id,
            actor_user_id=actor.user_id,
        )
    return ServerSuspensionResponse(
        server_id=result.server.id,
        suspended=result.server.suspended_at is not None,
        access_version=result.server.access_version,
        acted_at=result.acted_at,
    )
