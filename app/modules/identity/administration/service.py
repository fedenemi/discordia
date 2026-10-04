"""Authorize account discovery and coordinate staff account reactivation.

Gateway authenticates current account/session identity; this Users capability owns
permission to enumerate private account emails. The narrow repository boundary
keeps authorization and continuation policy independent of SQLAlchemy.
Reactivation applies the same staff authority while coordinating one atomic
state, audit and credential transition through an operation-specific contract.
"""

from collections.abc import Callable
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Protocol
from uuid import UUID

from app.modules.identity.administration.schemas import (
    AccountStatus,
    AdminUserListQuery,
    AdminUserListResponse,
    AdminUserSummary,
)


@dataclass(frozen=True, slots=True)
class AdministrativeActor:
    """Carry current Gateway-confirmed identity within the trusted ingress.

    The router rejects ambiguous identity headers, and ingress authentication or
    local network isolation prevents clients from supplying authoritative values.
    Global staff authority is independent of any community role.
    """

    user_id: UUID
    is_staff: bool


@dataclass(frozen=True, slots=True)
class UserListPosition:
    id: UUID
    created_at: datetime


class StaffRequiredError(Exception):
    """Reject authenticated actors without global platform staff authority."""


class InvalidUserListCursorError(Exception):
    """Require a fresh page when the anchor no longer matches the current filters."""


class AdministrativeUserRepository(Protocol):
    """Read minimal account projections using identical cursor and page filters.

    Page reads include one lookahead row, without a total count or credential data.
    Each read reflects current committed state, not a frozen cross-request snapshot.
    """

    async def find_cursor(
        self, cursor: UUID, q: str, status: AccountStatus | None
    ) -> UserListPosition | None: ...

    async def list_users(
        self, limit: int, q: str, status: AccountStatus | None, position: UserListPosition | None
    ) -> list[AdminUserSummary]: ...


async def list_administrative_users(
    repository: AdministrativeUserRepository,
    actor: AdministrativeActor,
    query: AdminUserListQuery,
) -> AdminUserListResponse:
    """Authorize before reading accounts and return one bounded continuation page.

    A UUID cursor is a position, never authority. Renaming or changing the state
    of its account may invalidate it under the selected filters; callers restart
    rather than silently change their search. Staff is checked on every request.
    """
    if not actor.is_staff:
        raise StaffRequiredError
    position = None
    if query.cursor is not None:
        position = await repository.find_cursor(query.cursor, query.q, query.status)
        if position is None:
            raise InvalidUserListCursorError
    rows = await repository.list_users(query.limit, query.q, query.status, position)
    page = rows[: query.limit]
    return AdminUserListResponse(
        users=page,
        next_cursor=page[-1].id if len(rows) > query.limit else None,
    )


class AdministrativeAccountNotFoundError(Exception):
    """Report an absent target only after the actor has passed staff authorization."""


@dataclass(frozen=True, slots=True)
class LockedAdministrativeAccount:
    """Expose only the state required for a serialized account transition."""

    status: AccountStatus
    security_version: int


class AccountReactivationRepository(Protocol):
    """Own one atomic transition without choosing administrative policy.

    The account lock precedes session writes, matching login, refresh and reset.
    Audit and outbox rows commit with the state change or roll back with it.
    """

    def transaction(self) -> AbstractAsyncContextManager: ...

    async def lock_account(self, user_id: UUID) -> LockedAdministrativeAccount | None: ...

    async def activate_account(self, user_id: UUID, changed_at: datetime) -> None: ...

    async def revoke_sessions(self, user_id: UUID, revoked_at: datetime) -> list[UUID]: ...

    def record_reactivation(
        self, user_id: UUID, actor_id: UUID, security_version: int, changed_at: datetime
    ) -> None: ...

    def add_revocation_event(
        self, user_id: UUID, session_id: UUID, revoked_at: datetime
    ) -> None: ...


async def reactivate_account(
    repository: AccountReactivationRepository, actor: AdministrativeActor, user_id: UUID
) -> None:
    """Restore account access without restoring credentials issued before suspension.

    Authorization precedes target discovery. An already-active account is a no-op,
    so retries cannot revoke a subsequent login or duplicate audit history.
    Account-first locking serializes competing reactivations and session mutations.
    Advancing the version invalidates access tokens; explicit session revocation is
    required because refresh otherwise issues tokens using the current version.
    Existing revocations remain untouched. Residual sessions get durable revocation
    events, while reactivation never creates a replacement login.
    """
    if not actor.is_staff:
        raise StaffRequiredError
    async with repository.transaction():
        account = await repository.lock_account(user_id)
        if account is None:
            raise AdministrativeAccountNotFoundError
        if account.status == "active":
            return
        changed_at = datetime.now(UTC)
        await repository.activate_account(user_id, changed_at)
        revoked = await repository.revoke_sessions(user_id, changed_at)
        repository.record_reactivation(
            user_id, actor.user_id, account.security_version + 1, changed_at
        )
        for session_id in revoked:
            repository.add_revocation_event(user_id, session_id, changed_at)


class AccountSuspensionTransaction(Protocol):
    """Provide the ordered writes that one suspension must commit together.

    The service owns authorization, idempotency, and ordering. Persistence locks the
    account before sessions and stages the audit plus durable outbox events in one
    transaction, so an intermediate failure cannot report a partial suspension.
    """

    async def lock_account(self, user_id: UUID) -> LockedAdministrativeAccount | None: ...

    async def mark_suspended(
        self, user_id: UUID, security_version: int, updated_at: datetime
    ) -> None: ...

    async def revoke_unrevoked_sessions(
        self, *, user_id: UUID, revoked_at: datetime, reason: str
    ) -> list[UUID]: ...

    def add_account_action(
        self,
        *,
        user_id: UUID,
        actor_user_id: UUID,
        security_version: int,
        created_at: datetime,
    ) -> None: ...

    def add_session_revocation_event(
        self, *, user_id: UUID, session_id: UUID, revoked_at: datetime
    ) -> None: ...


class AccountSuspensionRepository(Protocol):
    """Create the transaction boundary for one administrative suspension command."""

    def transaction(self) -> AbstractAsyncContextManager[AccountSuspensionTransaction]: ...


async def suspend_account(
    *,
    actor: AdministrativeActor,
    target_user_id: UUID,
    repository: AccountSuspensionRepository,
    clock: Callable[[], datetime] | None = None,
) -> None:
    """Suspend an account while atomically invalidating all prior sessions.

    Users authorizes staff before discovering the target, then locks the account
    before session rows. That ordering matches login, refresh, and reset: a login
    which commits first is revoked here, while one that waits rechecks suspension and
    fails. Repeated or concurrent requests observe the locked suspended state and do
    not create another version, audit record, or outbox event.

    Status, security version, audit action, changed-session revocations, and their
    outbox rows share one transaction. RabbitMQ delivery is at-least-once and may be
    delayed, so this guarantees durable revocation intent rather than an instantaneous
    close of an already-established WebSocket.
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
        await transaction.mark_suspended(target_user_id, next_security_version, suspended_at)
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
