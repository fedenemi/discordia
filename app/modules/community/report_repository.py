"""Persist moderation reports under Servers' existing community mutation fence.

The application service owns policy and external message validation. This adapter
owns current membership/grant reads, server-scoped row locks, pending uniqueness
lookups, newest-first keyset pages, and the atomic insert or terminal update. It
stores content-free message metadata only; profile and message bodies remain with
their owning services.
"""

from datetime import datetime
from uuid import UUID

from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.community import access_repository, repository
from app.modules.community.live_events import (
    record_server_live_event,
    server_permission_audience,
)
from app.modules.community.models import Membership, ModerationReport, Server
from app.modules.community.reports import (
    CreateReport,
    CreateUserReport,
    MessageReportTarget,
    ModerationReportDetails,
    ReportActor,
    ReportTarget,
    TerminalReportStatus,
    UserReportTarget,
)


class SqlAlchemyModerationReportRepository:
    """Implement one report operation on the request-scoped SQLAlchemy session.

    Mutations lock the active server root before reading actor, target, retry, or
    report rows. That order matches membership removal and terminal deletion, so a
    waiting report cannot commit from stale local authority. The database partial
    indexes remain a final defense for writers that do not follow this adapter.
    """

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def lock_server(self, server_id: UUID) -> bool:
        """Acquire the active-server fence shared by membership and deletion writers."""
        return (
            await self._session.scalar(
                select(Server.id)
                .where(
                    Server.id == server_id,
                    Server.suspended_at.is_(None),
                    Server.deleted_at.is_(None),
                )
                .with_for_update()
                .execution_options(populate_existing=True)
            )
            is not None
        )

    async def find_actor(self, server_id: UUID, user_id: UUID) -> ReportActor | None:
        """Read current membership and the audit-log moderation capability."""
        membership_id = await self._session.scalar(
            select(Membership.id)
            .join(Server, Server.id == Membership.server_id)
            .where(
                Membership.server_id == server_id,
                Membership.user_id == user_id,
                Server.suspended_at.is_(None),
                Server.deleted_at.is_(None),
            )
        )
        if membership_id is None:
            return None
        is_owner, grants = await repository.get_effective_permissions(
            self._session, server_id, user_id
        )
        return ReportActor(
            membership_id=membership_id,
            can_moderate=is_owner or "administrator" in grants or "ban_members" in grants,
        )

    async def can_view_message_channel(
        self, server_id: UUID, user_id: UUID, channel_id: UUID
    ) -> bool:
        """Require current access to a text channel before accepting its message ID."""
        result = await access_repository.find_internal_channel_access(
            self._session,
            user_id=user_id,
            server_id=server_id,
            channel_id=channel_id,
            permission="view_channels",
        )
        return result is not None and result.text_channel

    async def find_target_user(self, server_id: UUID, user_id: UUID) -> UUID | None:
        """Resolve a current same-server target after the server fence is held."""
        return await self._session.scalar(
            select(Membership.user_id).where(
                Membership.server_id == server_id,
                Membership.user_id == user_id,
            )
        )

    async def find_by_request(
        self, server_id: UUID, reporter_user_id: UUID, request_id: UUID
    ) -> ModerationReportDetails | None:
        """Recover retained command state independently of target lifecycle."""
        report = await self._session.scalar(
            select(ModerationReport).where(
                ModerationReport.server_id == server_id,
                ModerationReport.reporter_user_id == reporter_user_id,
                ModerationReport.request_id == request_id,
            )
        )
        return report_details(report) if report is not None else None

    async def find_pending_target(
        self, server_id: UUID, reporter_user_id: UUID, command: CreateReport
    ) -> ModerationReportDetails | None:
        """Detect the business duplicate while the server lock serializes creators."""
        target_filter = (
            ModerationReport.target_user_id == command.user_id
            if isinstance(command, CreateUserReport)
            else and_(
                ModerationReport.channel_id == command.channel_id,
                ModerationReport.message_id == command.message_id,
            )
        )
        report = await self._session.scalar(
            select(ModerationReport).where(
                ModerationReport.server_id == server_id,
                ModerationReport.reporter_user_id == reporter_user_id,
                ModerationReport.target_type
                == ("user" if isinstance(command, CreateUserReport) else "message"),
                ModerationReport.status == "pending",
                target_filter,
            )
        )
        return report_details(report) if report is not None else None

    async def insert(
        self,
        server_id: UUID,
        reporter_user_id: UUID,
        command: CreateReport,
        target: ReportTarget,
        created_at: datetime,
    ) -> ModerationReportDetails:
        """Stage one constrained content-free report; caller owns the commit boundary."""
        message = target if isinstance(target, MessageReportTarget) else None
        target_user_id = (
            target.user_id if isinstance(target, UserReportTarget) else target.author_user_id
        )
        report = ModerationReport(
            server_id=server_id,
            reporter_user_id=reporter_user_id,
            request_id=command.request_id,
            target_type=target.type,
            target_user_id=target_user_id,
            channel_id=message.channel_id if message is not None else None,
            message_id=message.message_id if message is not None else None,
            message_created_at=message.message_created_at if message is not None else None,
            reason=command.reason,
            status="pending",
            created_at=created_at,
        )
        self._session.add(report)
        await self._session.flush([report])
        await self._announce(server_id)
        return report_details(report)

    async def find_cursor(self, server_id: UUID, report_id: UUID) -> ModerationReportDetails | None:
        """Resolve a retained anchor even after it leaves the pending catalog."""
        report = await self._session.scalar(
            select(ModerationReport).where(
                ModerationReport.server_id == server_id,
                ModerationReport.id == report_id,
            )
        )
        return report_details(report) if report is not None else None

    async def list_pending(
        self,
        server_id: UUID,
        limit: int,
        anchor: ModerationReportDetails | None,
    ) -> list[ModerationReportDetails]:
        """Read at most one lookahead page in descending creation/UUID order."""
        statement = select(ModerationReport).where(
            ModerationReport.server_id == server_id,
            ModerationReport.status == "pending",
        )
        if anchor is not None:
            statement = statement.where(
                or_(
                    ModerationReport.created_at < anchor.created_at,
                    and_(
                        ModerationReport.created_at == anchor.created_at,
                        ModerationReport.id < anchor.id,
                    ),
                )
            )
        reports = await self._session.scalars(
            statement.order_by(
                ModerationReport.created_at.desc(), ModerationReport.id.desc()
            ).limit(limit + 1)
        )
        return [report_details(report) for report in reports]

    async def find_report(
        self, server_id: UUID, report_id: UUID, *, lock: bool
    ) -> ModerationReportDetails | None:
        """Resolve one same-server report and optionally serialize terminal review."""
        statement = select(ModerationReport).where(
            ModerationReport.server_id == server_id,
            ModerationReport.id == report_id,
        )
        if lock:
            statement = statement.with_for_update()
        report = await self._session.scalar(statement)
        return report_details(report) if report is not None else None

    async def resolve(
        self,
        report: ModerationReportDetails,
        status: TerminalReportStatus,
        actor_user_id: UUID,
        resolved_at: datetime,
    ) -> ModerationReportDetails:
        """Write the paired terminal state while preserving all creation evidence."""
        stored = await self._session.get(ModerationReport, report.id)
        assert stored is not None and stored.status == "pending"
        stored.status = status
        stored.resolved_at = resolved_at
        stored.resolved_by_user_id = actor_user_id
        await self._session.flush([stored])
        await self._announce(stored.server_id)
        return report_details(stored)

    async def _announce(self, server_id: UUID) -> None:
        """Tell current moderators the pending-report list changed, with no report data."""
        await record_server_live_event(
            self._session,
            server_id,
            server_permission_audience("ban_members"),
            "server.reports.changed",
            {},
        )

    async def commit(self) -> None:
        """Commit the report insert or terminal transition as the success boundary."""
        await self._session.commit()

    async def rollback(self) -> None:
        """Release read state and its connection before Communications network I/O."""
        await self._session.rollback()


def report_details(report: ModerationReport) -> ModerationReportDetails:
    """Translate one ORM row into a content-free application value."""
    target: ReportTarget
    if report.target_type == "user":
        target = UserReportTarget(type="user", user_id=report.target_user_id)
    else:
        assert (
            report.channel_id is not None
            and report.message_id is not None
            and report.message_created_at is not None
        )
        target = MessageReportTarget(
            type="message",
            channel_id=report.channel_id,
            message_id=report.message_id,
            author_user_id=report.target_user_id,
            message_created_at=report.message_created_at,
        )
    return ModerationReportDetails(
        id=report.id,
        server_id=report.server_id,
        reporter_user_id=report.reporter_user_id,
        request_id=report.request_id,
        target=target,
        reason=report.reason,
        status=report.status,  # type: ignore[arg-type]
        created_at=report.created_at,
        resolved_at=report.resolved_at,
        resolved_by_user_id=report.resolved_by_user_id,
    )
