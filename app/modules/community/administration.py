"""Authorize platform-wide server reads independently of membership navigation.

Users owns current staff identity, which Gateway authenticates on every request.
This service decides whether that identity may enumerate Servers-owned data. Its
persistence contract keeps SQLAlchemy out of the authorization and paging policy.
"""

from dataclasses import dataclass
from datetime import datetime
from typing import Protocol
from uuid import UUID

from app.modules.community.schemas import AdminServerListResponse, AdminServerSummary


@dataclass(frozen=True, slots=True)
class AdministrativeActor:
    """Carry Gateway-confirmed identity, never a client assertion of staff status.

    The HTTP boundary validates the reserved headers after ingress authentication.
    Community ownership and role grants cannot substitute for global staff identity.
    """

    user_id: UUID
    is_staff: bool


@dataclass(frozen=True, slots=True)
class ServerListPosition:
    """Identify the existing server anchoring a descending creation-order page."""

    id: UUID
    created_at: datetime


class StaffRequiredError(Exception):
    """The authenticated actor lacks current platform staff authority."""


class InvalidServerListCursorError(Exception):
    """The page anchor no longer exists within the requested search."""


class AdministrativeServerRepository(Protocol):
    """Expose only the database reads needed by the administrative listing.

    Cursor lookup must apply the same name filter as the page. Page reads include
    one lookahead row and counts from one database statement's committed snapshot;
    this contract does not promise a frozen snapshot across separate requests.
    """

    async def find_cursor(self, cursor: UUID, q: str) -> ServerListPosition | None: ...

    async def list_servers(
        self, limit: int, q: str, position: ServerListPosition | None
    ) -> list[AdminServerSummary]: ...


async def list_administrative_servers(
    repository: AdministrativeServerRepository,
    actor: AdministrativeActor,
    *,
    limit: int,
    q: str,
    cursor: UUID | None,
) -> AdminServerListResponse:
    """Authorize before any lookup and turn a bounded read into a client page.

    Staff can see servers without belonging to them. A cursor is only a position:
    staff is rechecked on every request, and an absent or filter-mismatched anchor
    requires the caller to restart pagination rather than silently change its scope.
    """

    if not actor.is_staff:
        raise StaffRequiredError
    position = None
    if cursor is not None:
        position = await repository.find_cursor(cursor, q)
        if position is None:
            raise InvalidServerListCursorError
    rows = await repository.list_servers(limit, q, position)
    page = rows[:limit]
    return AdminServerListResponse(
        servers=page,
        next_cursor=page[-1].id if len(rows) > limit else None,
    )
