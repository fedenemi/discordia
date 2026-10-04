"""Authorize global account reads and coordinate live cursor pagination.

Gateway authenticates current account/session identity; this Users capability owns
permission to enumerate private account emails. The narrow repository boundary
keeps authorization and continuation policy independent of SQLAlchemy.
"""

from dataclasses import dataclass
from datetime import datetime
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
