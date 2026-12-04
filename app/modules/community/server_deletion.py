"""Authorize terminal staff/owner commands and private retained-operation recovery.

Staff commands reuse the Gateway-confirmed actor from DIS-241. Owner commands
recheck membership and current ownership under the same server fence. Recovery
uses the retained requester because the accepting transaction removes membership.
Persistence owns the lock and one PostgreSQL transaction that removes the active
graph, retains audit state, and stages the stable cross-service event.
"""

from collections.abc import Callable
from datetime import UTC, datetime
from typing import Protocol
from uuid import UUID

from fastapi import HTTPException, status

from app.core.action_log import log_action
from app.modules.community.administration import AdministrativeActor, StaffRequiredError
from app.modules.community.models import Membership, Server, ServerDeletion
from app.modules.community.server_deletion_schemas import (
    OwnerServerDeletionResponse,
    ServerDeletionResponse,
)


class ServerDeletionRepository(Protocol):
    """Expose the existing terminal writer and current/retained authorization facts.

    The root lock excludes terminal state but permits suspension for staff policy.
    Owner callers check suspension and resolve refreshed membership after that
    fence. Retained reads need no active graph; only a fresh accepting command
    calls start and commit. Request-scoped session cleanup rolls back denials.
    """

    async def find_deletion(self, server_id: UUID) -> ServerDeletion | None: ...

    async def lock_active_server(self, server_id: UUID) -> Server | None: ...

    async def find_membership(self, server_id: UUID, user_id: UUID) -> Membership | None: ...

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
    log_action("Server deleted", server_id=server_id, actor_user_id=actor.user_id, by_staff=True)
    return _response(deletion)


async def delete_server_as_owner(
    repository: ServerDeletionRepository,
    user_id: UUID,
    server_id: UUID,
    confirmation: str,
) -> OwnerServerDeletionResponse:
    """Authorize current ownership inside the same fence used by terminal cleanup.

    A fresh command requires an unsuspended server and current owner membership;
    role grants and staff flags cannot substitute. Ownership and name are checked
    after the lock wait, so transfer/rename winners change the authorization or
    confirmation outcome. The repository's existing terminal transaction remains
    the sole writer of the graph purge, operation, revision and stable event.

    Membership disappears on deletion. A terminal replay therefore checks the
    retained requester before comparing its name. A failed active lock rechecks
    retained state so concurrent duplicates return the winner without new writes.
    """
    deletion = await repository.find_deletion(server_id)
    if deletion is not None:
        return _owner_replay(deletion, user_id, confirmation)

    server = await repository.lock_active_server(server_id)
    if server is None:
        deletion = await repository.find_deletion(server_id)
        if deletion is not None:
            return _owner_replay(deletion, user_id, confirmation)
        raise HTTPException(status_code=404, detail="Server not found")
    if server.suspended_at is not None:
        raise HTTPException(status_code=404, detail="Server not found")
    membership = await repository.find_membership(server_id, user_id)
    if membership is None:
        raise HTTPException(status_code=404, detail="Server not found")
    if membership.id != server.owner_membership_id:
        raise HTTPException(status_code=403, detail="Current owner required")
    if confirmation != server.name:
        raise _confirmation_conflict()

    deletion = await repository.start_deletion(server, user_id, datetime.now(UTC))
    await repository.commit()
    log_action("Server deleted", server_id=server_id, actor_user_id=user_id, by_staff=False)
    return _owner_response(deletion)


async def get_server_deletion(
    repository: ServerDeletionRepository,
    actor: AdministrativeActor,
    server_id: UUID,
) -> OwnerServerDeletionResponse:
    """Read only retained progress for its requester or currently confirmed staff.

    No membership or active-server lookup is possible after the graph is purged.
    The event UUID is correlation, never a credential; missing and unauthorized
    operations deliberately share one error. An uncommitted command can still
    yield 404 here, so this read does not establish that an uncertain command failed.
    """
    deletion = await repository.find_deletion(server_id)
    if deletion is None or (deletion.requested_by_user_id != actor.user_id and not actor.is_staff):
        raise _deletion_not_found()
    return _owner_response(deletion)


def _owner_replay(
    deletion: ServerDeletion, user_id: UUID, confirmation: str
) -> OwnerServerDeletionResponse:
    """Check retained authority before the name, preventing terminal discovery.

    Even staff must be the recorded requester on this route. Other current staff
    retain the separate administrative DELETE replay. A successful owner replay
    projects progress only; it never commits, emits or reconstructs anything.
    """
    if deletion.requested_by_user_id != user_id:
        raise _deletion_not_found()
    if confirmation != deletion.server_name:
        raise _confirmation_conflict()
    return _owner_response(deletion)


def _deletion_not_found() -> HTTPException:
    """Use one non-disclosing result for absent or inaccessible terminal audit."""
    return HTTPException(status_code=404, detail="Server deletion not found")


def _owner_response(deletion: ServerDeletion) -> OwnerServerDeletionResponse:
    """Preserve the revision losslessly and disclose only operation-level progress."""
    return OwnerServerDeletionResponse(
        server_id=deletion.server_id,
        deletion_event_id=deletion.deletion_event_id,
        access_version=str(deletion.access_version),
        status="completed" if deletion.completed_at is not None else "pending",
        requested_at=deletion.requested_at,
        completed_at=deletion.completed_at,
    )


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
