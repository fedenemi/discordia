"""Coordinate staff-owned account suspension inside the Users identity boundary.

This capability owns the administrative state transition, while its router accepts
Gateway-trusted identity and its repository provides the account-first PostgreSQL
transaction. The service keeps authorization visible before target discovery so a
non-staff identity cannot use response differences to probe accounts.
"""

from collections.abc import Callable
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Protocol
from uuid import UUID


class StaffRequiredError(Exception):
    """Signal that an authenticated identity lacks Users-owned staff authorization."""


class AdministrativeAccountNotFoundError(Exception):
    """Signal that a staff-authorized suspension target does not exist."""


@dataclass(frozen=True)
class AdministrativeActor:
    """Carry the current Gateway-authenticated identity used for staff authorization.

    Gateway is trusted to remove public identity headers and inject this context only
    after current-session validation. The staff flag is still evaluated by Users,
    which owns the administrative authorization decision and must reject a false flag
    before persistence reveals whether a target account exists.
    """

    user_id: UUID
    is_staff: bool


@dataclass(frozen=True)
class LockedAdministrativeAccount:
    """Expose one account's locked security state without hiding suspension policy."""

    user_id: UUID
    status: str
    security_version: int


class AccountSuspensionTransaction(Protocol):
    """Provide the ordered writes that one account suspension needs to commit together.

    The service decides authorization, idempotency, and business ordering. Persistence
    locks the account before sessions and stages the audit plus durable outbox events
    in one transaction, so an intermediate failure cannot report a partial suspension.
    """

    async def lock_account(self, user_id: UUID) -> LockedAdministrativeAccount | None:
        """Lock and return the target before touching its sessions."""
        ...

    async def mark_suspended(
        self,
        user_id: UUID,
        security_version: int,
        updated_at: datetime,
    ) -> None:
        """Persist the one status and security-version transition selected by the service."""
        ...

    async def revoke_unrevoked_sessions(
        self,
        *,
        user_id: UUID,
        revoked_at: datetime,
        reason: str,
    ) -> list[UUID]:
        """Revoke only active sessions and identify the rows that changed."""
        ...

    def add_account_action(
        self,
        *,
        user_id: UUID,
        actor_user_id: UUID,
        security_version: int,
        created_at: datetime,
    ) -> None:
        """Stage the immutable staff-attributed audit action."""
        ...

    def add_session_revocation_event(
        self,
        *,
        user_id: UUID,
        session_id: UUID,
        revoked_at: datetime,
    ) -> None:
        """Stage the existing revocation event for one newly ended session."""
        ...


class AccountSuspensionRepository(Protocol):
    """Create the transaction boundary for one administrative account transition."""

    def transaction(self) -> AbstractAsyncContextManager[AccountSuspensionTransaction]:
        """Commit only completed suspension work and roll back every raised failure."""
        ...


async def suspend_account(
    *,
    actor: AdministrativeActor,
    target_user_id: UUID,
    repository: AccountSuspensionRepository,
    clock: Callable[[], datetime] | None = None,
) -> None:
    """Suspend one account while atomically invalidating all of its prior sessions.

    Users authorizes staff before discovering the target. It then locks the account
    before any session rows, matching login, refresh, and reset ordering: a login that
    commits first is revoked here, while a login that waits rechecks the suspended
    account and fails. Repeated or concurrent requests observe the locked suspended
    state and make no second version, audit, or outbox change.

    Status, security version, audit action, changed-session revocations, and their
    outbox rows share one transaction. RabbitMQ delivery is at-least-once and can be
    delayed while unavailable, so this operation guarantees durable revocation intent,
    not an instantaneous close of an already-established WebSocket.
    """
    if not actor.is_staff:
        raise StaffRequiredError

    suspended_at = (clock or (lambda: datetime.now(UTC)))()
    async with repository.transaction() as transaction:
        account = await transaction.lock_account(target_user_id)
        if account is None:
            raise AdministrativeAccountNotFoundError
        if account.status == "suspended":
            return

        next_security_version = account.security_version + 1
        await transaction.mark_suspended(
            target_user_id,
            next_security_version,
            suspended_at,
        )
        revoked_session_ids = await transaction.revoke_unrevoked_sessions(
            user_id=target_user_id,
            revoked_at=suspended_at,
            reason="suspension",
        )
        transaction.add_account_action(
            user_id=target_user_id,
            actor_user_id=actor.user_id,
            security_version=next_security_version,
            created_at=suspended_at,
        )
        for session_id in revoked_session_ids:
            transaction.add_session_revocation_event(
                user_id=target_user_id,
                session_id=session_id,
                revoked_at=suspended_at,
            )
