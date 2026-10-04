"""Authorize global account reads and coordinate live cursor pagination.

Gateway authenticates current account/session identity; this Users capability owns
permission to enumerate private account emails. The narrow repository boundary
keeps authorization and continuation policy independent of SQLAlchemy.
"""

from dataclasses import dataclass
from uuid import UUID


@dataclass(frozen=True, slots=True)
class AdministrativeActor:
    """Carry current Gateway-confirmed identity within the trusted ingress.

    The router rejects ambiguous identity headers, and ingress authentication or
    local network isolation prevents clients from supplying authoritative values.
    Global staff authority is independent of any community role.
    """

    user_id: UUID
    is_staff: bool


class StaffRequiredError(Exception):
    """Reject authenticated actors without global platform staff authority."""


class InvalidUserListCursorError(Exception):
    """Require a fresh page when the anchor no longer matches the current filters."""
