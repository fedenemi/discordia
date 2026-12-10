"""Authorize account discovery and coordinate staff account reactivation.

Gateway authenticates current account/session identity; this Users capability owns
permission to enumerate private account emails. The narrow repository boundary
keeps authorization and continuation policy independent of SQLAlchemy.
Reactivation applies the same staff authority while coordinating one atomic
state, audit and credential transition through an operation-specific contract.
The staff grant at the end of this module is the one transition without a staff
actor: it is the operator bootstrap that creates the first staff account, and it
is reachable only from the ``grant_staff`` command, never from an HTTP route.
"""

from collections.abc import Callable
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Protocol
from uuid import UUID

from app.modules.identity.administration.schemas import (
    AccountStatus,
    AdminAccountAction,
    AdminUserActivity,
    AdminUserInvestigation,
    AdminUserListQuery,
    AdminUserListResponse,
    AdminUserSummary,
)

INVESTIGATION_ACTIVITY_DAYS = 30
INVESTIGATION_ACTION_LIMIT = 20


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


class UserInvestigationRepository(Protocol):
    """Read the Users-owned facts of one account dossier without locks or credentials.

    Each method is an independent bounded statement. Together they describe current
    committed state, not one frozen snapshot: an account changed between statements
    may show its new status beside an action list read a moment earlier.
    """

    async def find_account(self, user_id: UUID) -> AdminUserSummary | None: ...

    async def list_active_days(self, user_id: UUID, start: date, end: date) -> list[date]: ...

    async def activity_tracking_started_at(self) -> datetime | None: ...

    async def list_account_actions(self, user_id: UUID, limit: int) -> list[AdminAccountAction]: ...


async def read_user_investigation(
    repository: UserInvestigationRepository, actor: AdministrativeActor, user_id: UUID
) -> AdminUserInvestigation:
    """Return the Users part of a staff investigation dossier for one account.

    Staff is authorized before the target is looked up, so non-staff callers cannot
    probe which UUIDs exist. The dossier is deliberately bounded: activity covers
    the last 30 inclusive UTC days ending today, and only the newest 20 account
    actions are returned with a flag when older ones exist. A window keeps the
    activity query on the ``(day, user_id)`` primary key instead of scanning a
    user's entire history, which has no per-user index.

    Activity days come from validated requests and sign-ins only; they say a person
    used the platform that day, not what they did. Server memberships, reports and
    community moderation are owned by Servers and are composed by the client.
    """
    if not actor.is_staff:
        raise StaffRequiredError
    account = await repository.find_account(user_id)
    if account is None:
        raise AdministrativeAccountNotFoundError
    end = datetime.now(UTC).date()
    start = end - timedelta(days=INVESTIGATION_ACTIVITY_DAYS - 1)
    active_days = await repository.list_active_days(user_id, start, end)
    tracking_started_at = await repository.activity_tracking_started_at()
    actions = await repository.list_account_actions(user_id, INVESTIGATION_ACTION_LIMIT + 1)
    return AdminUserInvestigation(
        account=account,
        activity=AdminUserActivity(
            start_date=start,
            end_date=end,
            active_days=active_days,
            tracking_started_at=tracking_started_at,
        ),
        account_actions=actions[:INVESTIGATION_ACTION_LIMIT],
        more_account_actions=len(actions) > INVESTIGATION_ACTION_LIMIT,
    )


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


@dataclass(frozen=True, slots=True)
class LockedStaffCandidate:
    """Expose the locked account state that decides whether a grant changes anything."""

    user_id: UUID
    status: AccountStatus
    security_version: int
    is_staff: bool


@dataclass(frozen=True, slots=True)
class StaffGrantResult:
    """Report what one grant command changed, without credentials or the email."""

    user_id: UUID
    newly_granted: bool
    status: AccountStatus
    revoked_sessions: int


class StaffGrantRepository(Protocol):
    """Own the atomic writes of one operator staff grant.

    The account is found and locked by its normalized email before any session is
    touched, matching login, refresh, reset, suspension and reactivation. Audit and
    outbox rows are staged in the same transaction as the flag, so a failure leaves
    the account exactly as it was.
    """

    def transaction(self) -> AbstractAsyncContextManager: ...

    async def lock_account_by_email(self, email: str) -> LockedStaffCandidate | None: ...

    async def mark_staff(
        self, user_id: UUID, security_version: int, changed_at: datetime
    ) -> None: ...

    async def revoke_sessions(self, user_id: UUID, revoked_at: datetime) -> list[UUID]: ...

    def record_staff_grant(
        self, user_id: UUID, security_version: int, changed_at: datetime
    ) -> None: ...

    def add_revocation_event(
        self, user_id: UUID, session_id: UUID, revoked_at: datetime
    ) -> None: ...


async def grant_staff_by_email(repository: StaffGrantRepository, email: str) -> StaffGrantResult:
    """Give one existing account global staff authority as an operator bootstrap.

    Every other administrative transition requires a staff actor, so the first
    staff account cannot be created through the API. This function has no actor
    check on purpose: its authority is possession of the operator database
    identity used by the ``grant_staff`` command. It must never be wired to an
    HTTP route, because that would let any caller promote an account.

    The grant is a security transition like suspension. It advances the security
    version, which invalidates access tokens issued before the grant, and revokes
    the account's open sessions with reason ``staff_change`` so that no session or
    realtime socket keeps running with the staff state it was opened with. The
    account signs in again and that new session carries staff authority. The
    ``bootstrap`` audit action has no actor and is recorded at the new version;
    one revocation event per newly revoked session reuses the existing outbox
    contract so Communications closes sockets that are already open.

    An account that is already staff is a no-op: repeating the command does not
    advance the version, add audit history or revoke a later login. A suspended
    account can be granted staff, but it still cannot sign in until it is
    reactivated; the result carries the status so the operator is told. The email
    is normalized exactly as registration and login normalize it.
    """
    async with repository.transaction():
        account = await repository.lock_account_by_email(email.strip().lower())
        if account is None:
            raise AdministrativeAccountNotFoundError
        if account.is_staff:
            return StaffGrantResult(account.user_id, False, account.status, 0)
        changed_at = datetime.now(UTC)
        next_security_version = account.security_version + 1
        await repository.mark_staff(account.user_id, next_security_version, changed_at)
        revoked = await repository.revoke_sessions(account.user_id, changed_at)
        repository.record_staff_grant(account.user_id, next_security_version, changed_at)
        for session_id in revoked:
            repository.add_revocation_event(account.user_id, session_id, changed_at)
        return StaffGrantResult(account.user_id, True, account.status, len(revoked))
