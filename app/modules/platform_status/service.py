"""Authorize staff commands and derive declared platform state from active incidents.

Gateway authenticates the session; this module owns permission to publish or resolve.
Polling clients read saved announcements, not inferred health. The persistence
boundary provides atomic publication/repetition and a consistent bounded snapshot.
"""

from typing import Protocol
from uuid import UUID

from app.modules.identity.administration.service import AdministrativeActor, StaffRequiredError
from app.modules.platform_status.schemas import Incident, PublishIncident, StatusSnapshot


class IncidentConflict(Exception):
    """Reject a publication ID reused for different content or by another actor."""


class IncidentNotFound(Exception):
    """Report a missing incident only after staff authorization."""


class IncidentRepository(Protocol):
    """Expose owned database operations; neither transport nor policy knows SQL."""

    async def snapshot(self, cursor: UUID | None, limit: int) -> StatusSnapshot: ...
    async def publish(self, actor: UUID, command: PublishIncident) -> Incident: ...
    async def resolve(self, actor: UUID, incident_id: UUID) -> Incident: ...


async def publish_incident(
    repository: IncidentRepository, actor: AdministrativeActor, command: PublishIncident
) -> Incident:
    """Authorize before looking up the retry ID, then commit exactly one announcement.

    A repeated command returns its retained result, including a later resolution.
    Transport uncertainty therefore requires checking/retrying the same ID, never
    generating a fresh ID automatically and risking a duplicate public notice.
    """
    if not actor.is_staff:
        raise StaffRequiredError
    return await repository.publish(actor.user_id, command)


async def resolve_incident(
    repository: IncidentRepository, actor: AdministrativeActor, incident_id: UUID
) -> Incident:
    """Authorize the one-way transition; repeats retain the first resolver and time."""
    if not actor.is_staff:
        raise StaffRequiredError
    return await repository.resolve(actor.user_id, incident_id)


def declared_state(count: int, degraded: bool) -> str:
    """A degradation outranks maintenance; no notices means no declared incident.

    This is deliberately not an assertion that the underlying services are healthy.
    Failed reads cannot be converted into an operational state by clients.
    """
    return "degraded" if degraded else "maintenance" if count else "operational"
