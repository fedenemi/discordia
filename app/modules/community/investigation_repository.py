"""Read staff investigation evidence from Servers PostgreSQL through owned indexes.

The caller authorizes first. Every query is bounded by the caller's limit and
ordered by an index whose leading column is the investigated server or user:

- reports by server: ``ix_moderation_reports_server_created_at_id``;
- reports by reported user or message author: ``ix_moderation_reports_target_created_at_id``;
- audit by server: ``ix_moderation_audit_entries_server_occurred_at_id``;
- audit by target: ``ix_moderation_audit_entries_target_occurred_at_id``;
- memberships by user: ``ix_memberships_user_joined_at_id``.

Nothing here writes data, calls another service, or selects profile data.
"""

from contextlib import AbstractAsyncContextManager
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.db.transactions import read_only_repeatable_read
from app.modules.community.investigation_schemas import (
    InvestigationAuditEntryResponse,
    InvestigationServer,
    UserMembershipSummary,
)
from app.modules.community.models import Membership, ModerationAuditEntry, ModerationReport, Server
from app.modules.community.moderation_audit_schemas import ModerationAuditEntryResponse
from app.modules.community.report_repository import report_details
from app.modules.community.report_schemas import ModerationReportResponse


class SqlAlchemyInvestigationRepository:
    """Run one dossier's reads inside a single read-only repeatable-read snapshot."""

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    def snapshot(self) -> AbstractAsyncContextManager[None]:
        return read_only_repeatable_read(self._session)

    async def find_server(self, server_id: UUID) -> InvestigationServer | None:
        """Read metadata, current member count and owner without role or channel joins."""
        owner = aliased(Membership)
        member_count = (
            select(func.count(Membership.id))
            .where(Membership.server_id == Server.id)
            .scalar_subquery()
        )
        statement = (
            select(
                Server.id,
                Server.name,
                Server.created_at,
                Server.suspended_at,
                member_count.label("member_count"),
                owner.user_id.label("owner_user_id"),
            )
            .outerjoin(owner, owner.id == Server.owner_membership_id)
            .where(Server.id == server_id, Server.deleted_at.is_(None))
        )
        row = (await self._session.execute(statement)).mappings().one_or_none()
        return InvestigationServer.model_validate(dict(row)) if row else None

    async def list_server_reports(
        self, server_id: UUID, limit: int
    ) -> list[ModerationReportResponse]:
        return await self._reports(ModerationReport.server_id == server_id, limit)

    async def list_user_reports(self, user_id: UUID, limit: int) -> list[ModerationReportResponse]:
        """Message reports store the message author as ``target_user_id``."""
        return await self._reports(ModerationReport.target_user_id == user_id, limit)

    async def list_server_actions(
        self, server_id: UUID, limit: int
    ) -> list[ModerationAuditEntryResponse]:
        rows = await self._actions(ModerationAuditEntry.server_id == server_id, limit)
        return [ModerationAuditEntryResponse.model_validate(row) for row in rows]

    async def list_user_actions(
        self, user_id: UUID, limit: int
    ) -> list[InvestigationAuditEntryResponse]:
        rows = await self._actions(ModerationAuditEntry.target_user_id == user_id, limit)
        return [InvestigationAuditEntryResponse.model_validate(row) for row in rows]

    async def list_user_memberships(self, user_id: UUID, limit: int) -> list[UserMembershipSummary]:
        """List current memberships newest first, excluding terminally deleted servers."""
        statement = (
            select(
                Server.id.label("server_id"),
                Server.name.label("server_name"),
                Membership.joined_at,
                (Server.owner_membership_id == Membership.id).label("is_owner"),
                Server.suspended_at,
            )
            .join(Server, Server.id == Membership.server_id)
            .where(Membership.user_id == user_id, Server.deleted_at.is_(None))
            .order_by(Membership.joined_at.desc(), Membership.id.desc())
            .limit(limit)
        )
        rows = (await self._session.execute(statement)).mappings().all()
        return [
            UserMembershipSummary.model_validate(dict(row) | {"is_owner": bool(row["is_owner"])})
            for row in rows
        ]

    async def _reports(self, condition, limit: int) -> list[ModerationReportResponse]:
        rows = await self._session.scalars(
            select(ModerationReport)
            .where(condition)
            .order_by(ModerationReport.created_at.desc(), ModerationReport.id.desc())
            .limit(limit)
        )
        return [ModerationReportResponse.model_validate(report_details(row)) for row in rows]

    async def _actions(self, condition, limit: int) -> list[ModerationAuditEntry]:
        rows = await self._session.scalars(
            select(ModerationAuditEntry)
            .where(condition)
            .order_by(ModerationAuditEntry.occurred_at.desc(), ModerationAuditEntry.id.desc())
            .limit(limit)
        )
        return list(rows)
