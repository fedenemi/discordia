"""Authorize and coordinate terminal administrative server deletion.

The application service reuses the Gateway-confirmed staff actor from DIS-241.
Persistence owns the server row lock and one PostgreSQL transaction that removes
the active graph, retains audit state, and stages the stable cross-service event.
"""

from collections.abc import Callable
from datetime import UTC, datetime
from typing import Protocol
from uuid import UUID

from fastapi import HTTPException, status

from app.modules.community.administration import AdministrativeActor, StaffRequiredError
from app.modules.community.models import Server, ServerDeletion
from app.modules.community.server_deletion_schemas import ServerDeletionResponse


class ServerDeletionRepository(Protocol):
    """Expose the serialized start and idempotent replay operations."""

    async def find_deletion(self, server_id: UUID) -> ServerDeletion | None: ...

    async def lock_active_server(self, server_id: UUID) -> Server | None: ...

    async def start_deletion(
        self, server: Server, actor_user_id: UUID, requested_at: datetime
    ) -> ServerDeletion: ...

    async def commit(self) -> None: ...


async def delete_server(
    repository: ServerDeletionRepository,
    actor: AdministrativeActor,
    server_id: UUID,
    confirmation: str,
    *,
    clock: Callable[[], datetime] | None = None,
) -> ServerDeletionResponse:
    """Start one terminal deletion or return its stable idempotent state.

    Authorization happens before persistence. A competing command can remove the
    active row while this call waits, so a failed active lock is followed by one
    tombstone lookup. The retained name keeps explicit confirmation enforceable on
    retries without recreating any deleted community data.
    """
    if not actor.is_staff:
        raise StaffRequiredError

    deletion = await repository.find_deletion(server_id)
    if deletion is not None:
        return _confirmed_response(deletion, confirmation)

    server = await repository.lock_active_server(server_id)
    if server is None:
        deletion = await repository.find_deletion(server_id)
        if deletion is not None:
            return _confirmed_response(deletion, confirmation)
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Server not found")
    if confirmation != server.name:
        raise _confirmation_conflict()

    requested_at = (clock or (lambda: datetime.now(UTC)))()
    deletion = await repository.start_deletion(server, actor.user_id, requested_at)
    await repository.commit()
    return _response(deletion)


def _confirmed_response(deletion: ServerDeletion, confirmation: str) -> ServerDeletionResponse:
    """Apply the same destructive confirmation rule to every command retry."""
    if confirmation != deletion.server_name:
        raise _confirmation_conflict()
    return _response(deletion)


def _confirmation_conflict() -> HTTPException:
    """Return the stable mismatch without revealing any additional server data."""
    return HTTPException(
        status_code=status.HTTP_409_CONFLICT,
        detail="Server name confirmation does not match",
    )


def _response(deletion: ServerDeletion) -> ServerDeletionResponse:
    """Project the durable operation without exposing individual consumer timing."""
    return ServerDeletionResponse(
        server_id=deletion.server_id,
        deletion_event_id=deletion.deletion_event_id,
        access_version=deletion.access_version,
        status="completed" if deletion.completed_at is not None else "pending",
        requested_at=deletion.requested_at,
        completed_at=deletion.completed_at,
    )
