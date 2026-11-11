"""Define the public incident contract, independent of machine health probes.

The service catalog names deployed API services with liveness/readiness probes.
Clients select these IDs rather than supplying URLs or interpreting probe failures
as staff announcements. Public responses omit staff identity and private audit data.
"""

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

ServiceId = Literal["gateway", "users", "servers", "communications", "notifications"]
IncidentKind = Literal["degraded", "maintenance"]
PlatformState = Literal["operational", "degraded", "maintenance"]
SERVICES = [
    {"id": "gateway", "name": "Gateway"},
    {"id": "users", "name": "Accounts and sessions"},
    {"id": "servers", "name": "Communities and channels"},
    {"id": "communications", "name": "Messaging and calls"},
    {"id": "notifications", "name": "Notifications"},
]


class PublishIncident(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    id: UUID
    title: str = Field(min_length=1, max_length=120)
    description: str = Field(min_length=1, max_length=2000)
    kind: IncidentKind
    services: list[ServiceId] = Field(min_length=1, max_length=5)

    @field_validator("title", "description")
    @classmethod
    def printable_text(cls, value: str) -> str:
        if any(not character.isprintable() and character not in "\n\t" for character in value):
            raise ValueError("Use printable text")
        return value

    @field_validator("services")
    @classmethod
    def distinct_services(cls, value: list[ServiceId]) -> list[ServiceId]:
        if len(value) != len(set(value)):
            raise ValueError("Select each service once")
        return sorted(value)


class Incident(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    title: str
    description: str
    kind: IncidentKind
    services: list[ServiceId]
    created_at: datetime
    resolved_at: datetime | None


class StatusSnapshot(BaseModel):
    status: PlatformState
    active_count: int
    incidents: list[Incident]
    next_cursor: UUID | None
    services: list[dict[str, str]] = Field(default_factory=lambda: SERVICES.copy())
