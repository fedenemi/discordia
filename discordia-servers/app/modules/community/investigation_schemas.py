"""Define the Servers-owned transport shapes of staff investigation dossiers."""

from datetime import datetime
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field

from app.modules.community.moderation_audit_schemas import ModerationAuditEntryResponse
from app.modules.community.report_schemas import ModerationReportResponse


class InvestigationServer(BaseModel):
    """Summarize one existing server, including a suspended one, for staff review."""

    model_config = ConfigDict(extra="forbid")

    id: UUID
    name: str
    created_at: AwareDatetime
    suspended_at: datetime | None
    member_count: int = Field(ge=0)
    owner_user_id: UUID | None


class InvestigationAuditEntryResponse(ModerationAuditEntryResponse):
    """Add the owning server to an audit entry read across communities."""

    server_id: UUID


class UserMembershipSummary(BaseModel):
    """Describe one current membership without roles, profiles or channel data."""

    model_config = ConfigDict(extra="forbid")

    server_id: UUID
    server_name: str
    joined_at: AwareDatetime
    is_owner: bool
    suspended_at: datetime | None


class ServerInvestigationResponse(BaseModel):
    """Return bounded, newest-first community evidence for one server."""

    model_config = ConfigDict(extra="forbid")

    server: InvestigationServer
    reports: list[ModerationReportResponse]
    more_reports: bool
    moderation_actions: list[ModerationAuditEntryResponse]
    more_moderation_actions: bool


class UserInvestigationResponse(BaseModel):
    """Return bounded, newest-first evidence about one user across all servers."""

    model_config = ConfigDict(extra="forbid")

    user_id: UUID
    memberships: list[UserMembershipSummary]
    more_memberships: bool
    reports: list[ModerationReportResponse]
    more_reports: bool
    moderation_actions: list[InvestigationAuditEntryResponse]
    more_moderation_actions: bool
