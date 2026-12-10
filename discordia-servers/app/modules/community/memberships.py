"""Own voluntary membership departure without changing account authentication.

Gateway supplies the actor; this service can remove only that actor's exact
membership incarnation. Persistence supplies the shared server lock and commits
departure with its access-versioned outbox intent. Existing event consumers own
later socket eviction and read-state cleanup, not the immediate access decision.
"""

from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Protocol
from uuid import UUID

from app.core.action_log import log_action


class MembershipNotFoundError(Exception):
    """Conceal missing, terminal, and non-member servers behind the same read error."""


class OwnerCannotLeaveError(Exception):
    """Require completed ownership resolution before removing the owner's membership."""


@dataclass(frozen=True)
class CurrentMembership:
    """Identify the caller's current incarnation without granting future authority."""

    server_id: UUID
    membership_id: UUID
    is_owner: bool


class MembershipRepository(Protocol):
    """Persist one departure under the server-first mutation fence.

    Reads include suspended communities but never terminal ones. A locked removal
    cancels the incarnation's pending ownership proposal and stages its versioned
    event in the same transaction. Commit is explicit; session cleanup must roll
    back failures. No method waits for another service to apply the event.
    """

    async def find_current(self, server_id: UUID, user_id: UUID) -> CurrentMembership | None: ...

    async def lock_server(self, server_id: UUID) -> bool: ...

    async def remove_membership(
        self, server_id: UUID, user_id: UUID, membership_id: UUID, changed_at: datetime
    ) -> None: ...

    async def commit(self) -> None: ...


class MembershipService:
    """Remove community access while preserving the independent Users login session."""

    def __init__(self, repository: MembershipRepository) -> None:
        self._repository = repository

    async def current(self, server_id: UUID, user_id: UUID) -> CurrentMembership:
        """Return only the authenticated actor's current membership snapshot.

        The client retains its ID as the departure target. Suspension does not
        trap a member, so this minimal read intentionally grants no navigation
        or channel permission and remains available while participation is blocked.
        """
        result = await self._repository.find_current(server_id, user_id)
        if result is None:
            raise MembershipNotFoundError
        return result

    async def leave(self, server_id: UUID, user_id: UUID, membership_id: UUID) -> None:
        """Commit one self-departure, or safely acknowledge an obsolete target.

        Lock the server before reading mutable membership and ownership, matching
        invitation, ban, transfer and deletion writers. A retry targets the old ID
        and cannot delete a later rejoin. Unknown, foreign, removed and terminal
        targets are indistinguishable no-ops, without a version bump or new event.

        An owner must complete a transfer or resolve server deletion first; merely
        proposing a transfer is insufficient. Suspended members may leave. Success
        proves the Servers commit, not broker delivery or immediate socket closure.
        """
        if not await self._repository.lock_server(server_id):
            await self._repository.commit()
            return
        current = await self._repository.find_current(server_id, user_id)
        if current is None or current.membership_id != membership_id:
            await self._repository.commit()
            return
        if current.is_owner:
            raise OwnerCannotLeaveError
        await self._repository.remove_membership(
            server_id, user_id, membership_id, datetime.now(UTC)
        )
        await self._repository.commit()
        log_action("Member left", server_id=server_id, membership_id=membership_id, user_id=user_id)
