"""Apply ownership-transfer policy independently of HTTP and SQLAlchemy.

The service coordinates one transaction-scoped repository. Every mutation begins
with the server fence, then rechecks current membership incarnations and retained
transfer state before deciding whether to replay, conflict, cancel, or transition.
HTTP success acknowledges the repository commit only; publication of the existing
permission-invalidation intent remains asynchronous.
"""

from collections.abc import Callable
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from typing import Literal, Protocol
from uuid import UUID

from app.core.action_log import log_action

OwnershipTransferStatus = Literal["pending", "accepted", "rejected", "cancelled"]
OwnershipDecision = Literal["accepted", "rejected"]


class OwnershipTransferUnavailableError(Exception):
    """Hide an absent, suspended, or inaccessible server behind one result."""


class OwnershipTransferPermissionDeniedError(Exception):
    """Reject a current member who is not the current owner."""


class OwnershipTransferTargetError(Exception):
    """Hide an absent, departed, or cross-server target membership."""


class OwnershipTransferSelfTargetError(Exception):
    """Reject a proposal that does not change the owner membership."""


class OwnershipTransferPendingConflictError(Exception):
    """Reject another live target while one valid proposal remains pending."""


class OwnershipTransferNotFoundError(Exception):
    """Hide missing transfers and transfers not visible to the current actor."""


class OwnershipTransferNotActionableError(Exception):
    """Report a proposal cancelled because its participants are no longer current."""


class OwnershipTransferAlreadyResolvedError(Exception):
    """Reject a decision that contradicts the retained terminal audit."""


@dataclass(frozen=True, slots=True)
class OwnershipServer:
    """Current ownership pointer read under the server mutation fence."""

    server_id: UUID
    owner_membership_id: UUID
    owner_user_id: UUID | None = None


@dataclass(frozen=True, slots=True)
class OwnershipMember:
    """Stable user identity paired with one current membership incarnation."""

    membership_id: UUID
    user_id: UUID


@dataclass(frozen=True, slots=True)
class OwnershipTransferDetails:
    """Persistence-neutral transfer state used by policy and transport."""

    id: UUID
    server_id: UUID
    from_user_id: UUID
    to_user_id: UUID
    target_membership_id: UUID
    status: OwnershipTransferStatus
    created_at: datetime
    resolved_at: datetime | None
    from_membership_id: UUID | None = None


def _log_transfer(action: str, transfer: OwnershipTransferDetails) -> None:
    """Record one committed lifecycle step by the identifiers the transfer retains.

    The proposer and the target are named by their stable user identifiers, so a
    proposal, its automatic cancellation and its resolution can be followed as
    one history even after either membership has ended.
    """
    log_action(
        action,
        server_id=transfer.server_id,
        transfer_id=transfer.id,
        from_user_id=transfer.from_user_id,
        to_user_id=transfer.to_user_id,
    )


class OwnershipTransferRepository(Protocol):
    """Persist one transfer workflow inside the request-owned transaction."""

    async def lock_server(self, server_id: UUID) -> OwnershipServer | None: ...

    async def find_member_by_user(
        self, server_id: UUID, user_id: UUID
    ) -> OwnershipMember | None: ...

    async def find_member_by_id(
        self, server_id: UUID, membership_id: UUID
    ) -> OwnershipMember | None: ...

    async def find_pending(self, server_id: UUID) -> OwnershipTransferDetails | None: ...

    async def find_transfer(
        self, server_id: UUID, transfer_id: UUID
    ) -> OwnershipTransferDetails | None: ...

    async def insert_pending(
        self,
        *,
        server_id: UUID,
        from_user_id: UUID,
        target: OwnershipMember,
        created_at: datetime,
    ) -> OwnershipTransferDetails: ...

    async def cancel_transfer(
        self, transfer: OwnershipTransferDetails, resolved_at: datetime
    ) -> OwnershipTransferDetails: ...

    async def reject_transfer(
        self, transfer: OwnershipTransferDetails, resolved_at: datetime
    ) -> OwnershipTransferDetails: ...

    async def accept_transfer(
        self,
        *,
        transfer: OwnershipTransferDetails,
        outgoing_owner_membership_id: UUID,
        actor_user_id: UUID,
        resolved_at: datetime,
    ) -> OwnershipTransferDetails: ...

    async def commit(self) -> None: ...


class OwnershipTransferService:
    """Coordinate proposal visibility and one-time ownership transitions.

    Proposals bind to ``target_membership_id`` rather than only a stable user ID so
    departure and rejoin cannot inherit authority from an earlier incarnation. The
    server is always locked first; repository child reads and writes occur only after
    that fence. Exact retries return retained state, opposite terminal decisions
    conflict, and stale pending proposals are cancelled with audit before failure.

    Acceptance commits ownership, outgoing-role demotion, one access-version advance,
    and one existing permission event together. The commit does not promise broker
    delivery, downstream refresh, or socket eviction.
    """

    def __init__(
        self,
        repository: OwnershipTransferRepository,
        *,
        clock: Callable[[], datetime] | None = None,
    ) -> None:
        self._repository = repository
        self._clock = clock or (lambda: datetime.now(UTC))

    async def propose(
        self, server_id: UUID, actor_user_id: UUID, target_membership_id: UUID
    ) -> tuple[OwnershipTransferDetails, bool]:
        """Create one pending proposal or return its exact checked replay."""
        server, actor = await self._require_owner(server_id, actor_user_id)
        target = await self._repository.find_member_by_id(server_id, target_membership_id)
        if target is None:
            raise OwnershipTransferTargetError
        if target.membership_id == actor.membership_id:
            raise OwnershipTransferSelfTargetError

        pending = await self._repository.find_pending(server_id)
        if pending is not None:
            result = await self._handle_existing_proposal(server, actor, target, pending)
            if result is not None:
                return result, False

        created = await self._repository.insert_pending(
            server_id=server_id,
            from_user_id=actor.user_id,
            target=target,
            created_at=self._clock(),
        )
        if created.from_membership_id is None:
            created = replace(created, from_membership_id=actor.membership_id)
        await self._repository.commit()
        _log_transfer("Ownership transfer proposed", created)
        return created, True

    async def pending(self, server_id: UUID, actor_user_id: UUID) -> OwnershipTransferDetails:
        """Return a valid pending proposal only to its current owner or exact target."""
        server = await self._repository.lock_server(server_id)
        if server is None:
            raise OwnershipTransferNotFoundError
        actor = await self._repository.find_member_by_user(server_id, actor_user_id)
        transfer = await self._repository.find_pending(server_id)
        if actor is None or transfer is None:
            raise OwnershipTransferNotFoundError
        if actor.user_id not in {transfer.from_user_id, transfer.to_user_id}:
            raise OwnershipTransferNotFoundError
        if not await self._is_current(server, transfer):
            await self._cancel_and_commit(transfer)
            raise OwnershipTransferNotFoundError
        if actor.membership_id not in {
            server.owner_membership_id,
            transfer.target_membership_id,
        }:
            raise OwnershipTransferNotFoundError
        return transfer

    async def resolve(
        self,
        server_id: UUID,
        actor_user_id: UUID,
        transfer_id: UUID,
        decision: OwnershipDecision,
    ) -> OwnershipTransferDetails:
        """Apply one terminal decision after locked lifecycle and participant checks.

        Once the retained transfer identifies the caller as its target user, a pending
        proposal is revalidated and cancelled before requiring that caller's current
        membership. This ordering keeps a departed target's retained audit terminal
        and returns the lifecycle conflict rather than disguising the cancellation as
        an ordinary non-discoverable request. Actors who are not the retained target,
        and absent or foreign transfers, remain indistinguishable 404s.
        """
        server = await self._repository.lock_server(server_id)
        if server is None:
            raise OwnershipTransferNotFoundError
        transfer = await self._repository.find_transfer(server_id, transfer_id)
        if transfer is None or transfer.to_user_id != actor_user_id:
            raise OwnershipTransferNotFoundError
        if transfer.status == "cancelled":
            raise OwnershipTransferNotActionableError
        if transfer.status == "pending" and not await self._is_current(server, transfer):
            await self._cancel_and_commit(transfer)
            raise OwnershipTransferNotActionableError

        actor = await self._repository.find_member_by_user(server_id, actor_user_id)
        if actor is None or actor.membership_id != transfer.target_membership_id:
            raise OwnershipTransferNotFoundError
        if transfer.status != "pending":
            return await self._replay_terminal(transfer, decision)

        resolved_at = self._clock()
        if decision == "rejected":
            resolved = await self._repository.reject_transfer(transfer, resolved_at)
        else:
            resolved = await self._repository.accept_transfer(
                transfer=transfer,
                outgoing_owner_membership_id=server.owner_membership_id,
                actor_user_id=actor_user_id,
                resolved_at=resolved_at,
            )
        await self._repository.commit()
        _log_transfer(f"Ownership transfer {decision}", resolved)
        return resolved

    async def _require_owner(
        self, server_id: UUID, actor_user_id: UUID
    ) -> tuple[OwnershipServer, OwnershipMember]:
        """Recheck current ownership only after acquiring the shared server fence."""
        server = await self._repository.lock_server(server_id)
        if server is None:
            raise OwnershipTransferUnavailableError
        actor = await self._repository.find_member_by_user(server_id, actor_user_id)
        if actor is None:
            raise OwnershipTransferUnavailableError
        if actor.membership_id != server.owner_membership_id:
            raise OwnershipTransferPermissionDeniedError
        return server, actor

    async def _handle_existing_proposal(
        self,
        server: OwnershipServer,
        actor: OwnershipMember,
        target: OwnershipMember,
        transfer: OwnershipTransferDetails,
    ) -> OwnershipTransferDetails | None:
        """Replay one live target, conflict with another, or retire stale audit."""
        if transfer.from_user_id != actor.user_id or not await self._is_current(
            server, transfer, known_target=target
        ):
            await self._repository.cancel_transfer(transfer, self._clock())
            return None
        if (
            transfer.from_user_id == actor.user_id
            and transfer.target_membership_id == target.membership_id
            and transfer.to_user_id == target.user_id
        ):
            await self._repository.commit()
            return transfer
        raise OwnershipTransferPendingConflictError

    async def _is_current(
        self,
        server: OwnershipServer,
        transfer: OwnershipTransferDetails,
        *,
        known_target: OwnershipMember | None = None,
    ) -> bool:
        """Revalidate both retained participants without trusting stable user IDs alone."""
        if server.owner_membership_id == transfer.target_membership_id:
            return False
        if server.owner_user_id is not None and server.owner_user_id != transfer.from_user_id:
            return False
        if (
            transfer.from_membership_id is not None
            and server.owner_membership_id != transfer.from_membership_id
        ):
            return False
        target = known_target
        if target is None or target.membership_id != transfer.target_membership_id:
            target = await self._repository.find_member_by_id(
                server.server_id, transfer.target_membership_id
            )
        return target is not None and target.user_id == transfer.to_user_id

    async def _cancel_and_commit(self, transfer: OwnershipTransferDetails) -> None:
        """Persist automatic cancellation before returning a lifecycle conflict."""
        await self._repository.cancel_transfer(transfer, self._clock())
        await self._repository.commit()
        _log_transfer("Ownership transfer cancelled", transfer)

    async def _replay_terminal(
        self, transfer: OwnershipTransferDetails, decision: OwnershipDecision
    ) -> OwnershipTransferDetails:
        """Return an exact terminal retry without repeating any mutation or event."""
        if transfer.status != decision:
            raise OwnershipTransferAlreadyResolvedError
        await self._repository.commit()
        return transfer
