"""Own moderation-report policy without importing HTTP or persistence details.

Servers owns report lifecycle and moderator authorization. Communications owns
message existence and authorship, exposed through a narrow metadata reader. The
service deliberately releases its PostgreSQL read transaction before that network
call, then takes the server mutation fence and repeats every local authorization
check before committing. A positive remote result is a snapshot, not a lease
against later message deletion.
"""

from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Literal, Protocol
from uuid import UUID

from app.core.action_log import log_action

ReportStatus = Literal["pending", "reviewed", "dismissed"]
TerminalReportStatus = Literal["reviewed", "dismissed"]


class ModerationReportUnavailableError(Exception):
    """Conceal a missing server, member, message target, report, or page anchor."""


class ModerationReportPermissionDeniedError(Exception):
    """Reject a current member who lacks general moderation authority."""


class ModerationReportDuplicateError(Exception):
    """Reject another request for the same target while one report is pending."""


class ModerationReportRequestConflictError(Exception):
    """Reject reuse of one request identity with different command input."""


class ModerationReportAlreadyResolvedError(Exception):
    """Reject an attempt to replace a retained terminal review decision."""


class InvalidModerationReportTargetError(Exception):
    """Reject self-reporting and other structurally valid but forbidden targets."""


class InvalidModerationReportCursorError(Exception):
    """Reject an unknown or foreign retained report-page position."""


class MessageReportValidationUnavailableError(Exception):
    """Fail closed when Communications cannot confirm a message target."""


class MessageReportTargetNotFoundError(Exception):
    """Represent Communications' neutral denial of an exact message target."""


class MessageReportTargetProviderError(Exception):
    """Represent an unavailable or invalid Communications decision."""


@dataclass(frozen=True, slots=True)
class ReportActor:
    """Carry current membership and general moderation authority."""

    membership_id: UUID
    can_moderate: bool


@dataclass(frozen=True, slots=True)
class UserReportTarget:
    """Identify one current same-server user selected for reporting."""

    type: Literal["user"]
    user_id: UUID


@dataclass(frozen=True, slots=True)
class MessageReportTarget:
    """Retain content-free message metadata confirmed by Communications."""

    type: Literal["message"]
    channel_id: UUID
    message_id: UUID
    author_user_id: UUID
    message_created_at: datetime


ReportTarget = UserReportTarget | MessageReportTarget


@dataclass(frozen=True, slots=True)
class CreateUserReport:
    """Describe a retry-safe user-report command after transport validation."""

    request_id: UUID
    user_id: UUID
    reason: str


@dataclass(frozen=True, slots=True)
class CreateMessageReport:
    """Describe a retry-safe message-report command after transport validation."""

    request_id: UUID
    channel_id: UUID
    message_id: UUID
    reason: str


CreateReport = CreateUserReport | CreateMessageReport


@dataclass(frozen=True, slots=True)
class ModerationReportDetails:
    """Expose retained report state without profile or message content."""

    id: UUID
    server_id: UUID
    reporter_user_id: UUID
    request_id: UUID
    target: ReportTarget
    reason: str
    status: ReportStatus
    created_at: datetime
    resolved_at: datetime | None
    resolved_by_user_id: UUID | None


class MessageReportTargetReader(Protocol):
    """Read one exact Communications-owned target through service authentication."""

    async def read(
        self, server_id: UUID, channel_id: UUID, message_id: UUID
    ) -> MessageReportTarget: ...


class ModerationReportRepository(Protocol):
    """Describe server-fenced report persistence and current authority reads.

    Creation and resolution lock the server root before mutable local facts. The
    message preflight is the sole exception: it performs read-only authorization,
    then rolls back before external I/O. Final persistence repeats those checks
    under the root lock. Pending uniqueness also exists in PostgreSQL so an
    accidental noncooperating writer cannot violate the duplicate rule.
    """

    async def lock_server(self, server_id: UUID) -> bool: ...

    async def find_actor(self, server_id: UUID, user_id: UUID) -> ReportActor | None: ...

    async def can_view_message_channel(
        self, server_id: UUID, user_id: UUID, channel_id: UUID
    ) -> bool: ...

    async def find_target_user(self, server_id: UUID, user_id: UUID) -> UUID | None: ...

    async def find_by_request(
        self, server_id: UUID, reporter_user_id: UUID, request_id: UUID
    ) -> ModerationReportDetails | None: ...

    async def find_pending_target(
        self, server_id: UUID, reporter_user_id: UUID, command: CreateReport
    ) -> ModerationReportDetails | None: ...

    async def insert(
        self,
        server_id: UUID,
        reporter_user_id: UUID,
        command: CreateReport,
        target: ReportTarget,
        created_at: datetime,
    ) -> ModerationReportDetails: ...

    async def find_cursor(
        self, server_id: UUID, report_id: UUID
    ) -> ModerationReportDetails | None: ...

    async def list_pending(
        self,
        server_id: UUID,
        limit: int,
        anchor: ModerationReportDetails | None,
    ) -> list[ModerationReportDetails]: ...

    async def find_report(
        self, server_id: UUID, report_id: UUID, *, lock: bool
    ) -> ModerationReportDetails | None: ...

    async def resolve(
        self,
        report: ModerationReportDetails,
        status: TerminalReportStatus,
        actor_user_id: UUID,
        resolved_at: datetime,
    ) -> ModerationReportDetails: ...

    async def commit(self) -> None: ...

    async def rollback(self) -> None: ...


class ModerationReportService:
    """Coordinate report creation, moderator paging, and terminal review state."""

    def __init__(
        self,
        repository: ModerationReportRepository,
        message_targets: MessageReportTargetReader | None,
        *,
        clock=lambda: datetime.now(UTC),
    ) -> None:
        self._repository = repository
        self._message_targets = message_targets
        self._clock = clock

    async def create(
        self, server_id: UUID, reporter_user_id: UUID, command: CreateReport
    ) -> tuple[ModerationReportDetails, bool]:
        """Commit one report or return its exact retry without duplicating work.

        Message creation first proves current membership and recovers an exact
        retry if present. A new request also proves current local visibility before
        releasing PostgreSQL and contacting Communications.
        The final transaction locks the server and repeats membership, visibility,
        retry, and duplicate checks. Provider failure therefore creates no report,
        while a lost-response retry can recover an existing row without the provider.
        """
        if isinstance(command, CreateMessageReport):
            replay = await self._message_preflight(server_id, reporter_user_id, command)
            if replay is not None:
                return replay, False
            target = await self._read_message_target(server_id, command)
        else:
            target = UserReportTarget(type="user", user_id=command.user_id)
        return await self._commit_creation(server_id, reporter_user_id, command, target)

    async def list_pending(
        self,
        server_id: UUID,
        actor_user_id: UUID,
        *,
        limit: int,
        cursor: UUID | None,
    ) -> tuple[list[ModerationReportDetails], UUID | None]:
        """Authorize every current page before resolving its server-scoped anchor."""
        await self._require_moderator(server_id, actor_user_id)
        anchor = None
        if cursor is not None:
            anchor = await self._repository.find_cursor(server_id, cursor)
            if anchor is None:
                raise InvalidModerationReportCursorError
        rows = await self._repository.list_pending(server_id, limit, anchor)
        page = rows[:limit]
        return page, page[-1].id if len(rows) > limit else None

    async def resolve(
        self,
        server_id: UUID,
        actor_user_id: UUID,
        report_id: UUID,
        status: TerminalReportStatus,
    ) -> ModerationReportDetails:
        """Retain the first terminal decision after fresh server-fenced authority.

        A same-state repeat is an authorized no-op and preserves its first reviewer.
        A different later decision conflicts rather than rewriting moderation audit.
        No sanction, message deletion, access version, or event is coupled to review.
        """
        if not await self._repository.lock_server(server_id):
            raise ModerationReportUnavailableError
        await self._require_moderator(server_id, actor_user_id)
        report = await self._repository.find_report(server_id, report_id, lock=True)
        if report is None:
            raise ModerationReportUnavailableError
        if report.status != "pending":
            if report.status != status:
                raise ModerationReportAlreadyResolvedError
            await self._repository.commit()
            return report
        result = await self._repository.resolve(
            report,
            status,
            actor_user_id,
            max(self._clock(), report.created_at),
        )
        await self._repository.commit()
        log_action(
            "Moderation report resolved",
            server_id=server_id,
            report_id=report_id,
            status=status,
            actor_user_id=actor_user_id,
        )
        return result

    async def _message_preflight(
        self,
        server_id: UUID,
        reporter_user_id: UUID,
        command: CreateMessageReport,
    ) -> ModerationReportDetails | None:
        """Authorize before external I/O and recover retries without provider access."""
        actor = await self._repository.find_actor(server_id, reporter_user_id)
        if actor is None:
            raise ModerationReportUnavailableError
        replay = await self._repository.find_by_request(
            server_id, reporter_user_id, command.request_id
        )
        if replay is not None:
            self._require_exact_replay(replay, command)
        elif not await self._repository.can_view_message_channel(
            server_id, reporter_user_id, command.channel_id
        ):
            raise ModerationReportUnavailableError
        await self._repository.rollback()
        return replay

    async def _read_message_target(
        self, server_id: UUID, command: CreateMessageReport
    ) -> MessageReportTarget:
        """Translate only the provider's neutral target and availability outcomes."""
        if self._message_targets is None:
            raise MessageReportValidationUnavailableError
        try:
            return await self._message_targets.read(
                server_id, command.channel_id, command.message_id
            )
        except MessageReportTargetNotFoundError as exc:
            raise ModerationReportUnavailableError from exc
        except MessageReportTargetProviderError as exc:
            raise MessageReportValidationUnavailableError from exc

    async def _commit_creation(
        self,
        server_id: UUID,
        reporter_user_id: UUID,
        command: CreateReport,
        target: ReportTarget,
    ) -> tuple[ModerationReportDetails, bool]:
        """Repeat local checks under the root lock, then commit the constrained row."""
        if not await self._repository.lock_server(server_id):
            raise ModerationReportUnavailableError
        actor = await self._repository.find_actor(server_id, reporter_user_id)
        if actor is None:
            raise ModerationReportUnavailableError
        replay = await self._repository.find_by_request(
            server_id, reporter_user_id, command.request_id
        )
        if replay is not None:
            self._require_exact_replay(replay, command)
            await self._repository.commit()
            return replay, False
        await self._validate_final_target(server_id, reporter_user_id, command, target)
        if await self._repository.find_pending_target(server_id, reporter_user_id, command):
            raise ModerationReportDuplicateError
        result = await self._repository.insert(
            server_id, reporter_user_id, command, target, self._clock()
        )
        await self._repository.commit()
        log_action(
            "Moderation report created",
            server_id=server_id,
            report_id=result.id,
            target_type=target.type,
            reporter_user_id=reporter_user_id,
        )
        return result, True

    async def _validate_final_target(
        self,
        server_id: UUID,
        reporter_user_id: UUID,
        command: CreateReport,
        target: ReportTarget,
    ) -> None:
        """Recheck local scope while accepting remote metadata only as its own fact."""
        if isinstance(command, CreateUserReport):
            current = await self._repository.find_target_user(server_id, command.user_id)
            if current is None:
                raise ModerationReportUnavailableError
            if current == reporter_user_id:
                raise InvalidModerationReportTargetError
            return
        if not await self._repository.can_view_message_channel(
            server_id, reporter_user_id, command.channel_id
        ):
            raise ModerationReportUnavailableError
        if (
            target.type != "message"
            or target.channel_id != command.channel_id
            or target.message_id != command.message_id
        ):
            raise MessageReportValidationUnavailableError
        if target.author_user_id == reporter_user_id:
            raise InvalidModerationReportTargetError

    async def _require_moderator(self, server_id: UUID, user_id: UUID) -> ReportActor:
        """Separate missing membership from a known member without report authority."""
        actor = await self._repository.find_actor(server_id, user_id)
        if actor is None:
            raise ModerationReportUnavailableError
        if not actor.can_moderate:
            raise ModerationReportPermissionDeniedError
        return actor

    @staticmethod
    def _require_exact_replay(report: ModerationReportDetails, command: CreateReport) -> None:
        """Compare only original command input, never provider-added message metadata."""
        same = report.reason == command.reason
        if isinstance(command, CreateUserReport):
            same &= report.target.type == "user" and report.target.user_id == command.user_id
        else:
            same &= (
                report.target.type == "message"
                and report.target.channel_id == command.channel_id
                and report.target.message_id == command.message_id
            )
        if not same:
            raise ModerationReportRequestConflictError
