"""Exercise moderation-report policy independently of HTTP and PostgreSQL."""

from dataclasses import replace
from datetime import UTC, datetime
from uuid import UUID, uuid4

import pytest

from app.modules.community.reports import (
    CreateMessageReport,
    CreateUserReport,
    InvalidModerationReportCursorError,
    InvalidModerationReportTargetError,
    MessageReportTarget,
    MessageReportTargetNotFoundError,
    MessageReportTargetProviderError,
    MessageReportValidationUnavailableError,
    ModerationReportAlreadyResolvedError,
    ModerationReportDetails,
    ModerationReportDuplicateError,
    ModerationReportPermissionDeniedError,
    ModerationReportRequestConflictError,
    ModerationReportService,
    ModerationReportUnavailableError,
    ReportActor,
)

NOW = datetime(2026, 11, 7, 12, tzinfo=UTC)
SERVER = UUID("00000000-0000-4000-8000-000000000001")
REPORTER = UUID("00000000-0000-4000-8000-000000000002")
TARGET = UUID("00000000-0000-4000-8000-000000000003")
MODERATOR = UUID("00000000-0000-4000-8000-000000000004")
CHANNEL = UUID("00000000-0000-4000-8000-000000000005")
MESSAGE = UUID("00000000-0000-4000-8000-000000000006")


class FakeRepository:
    """Keep the service tests focused on policy and operation ordering."""

    def __init__(self) -> None:
        self.server_available = True
        self.actors = {
            REPORTER: ReportActor(uuid4(), False),
            MODERATOR: ReportActor(uuid4(), True),
        }
        self.visible = True
        self.target_users = {TARGET, REPORTER}
        self.reports: list[ModerationReportDetails] = []
        self.commits = 0
        self.rollbacks = 0

    async def lock_server(self, server_id):
        return self.server_available and server_id == SERVER

    async def find_actor(self, server_id, user_id):
        return self.actors.get(user_id) if server_id == SERVER else None

    async def can_view_message_channel(self, server_id, user_id, channel_id):
        return (
            server_id == SERVER
            and user_id in self.actors
            and channel_id == CHANNEL
            and self.visible
        )

    async def find_target_user(self, server_id, user_id):
        return user_id if server_id == SERVER and user_id in self.target_users else None

    async def find_by_request(self, server_id, reporter_user_id, request_id):
        return next(
            (
                report
                for report in self.reports
                if report.server_id == server_id
                and report.reporter_user_id == reporter_user_id
                and report.request_id == request_id
            ),
            None,
        )

    async def find_pending_target(self, server_id, reporter_user_id, command):
        for report in self.reports:
            if (
                report.server_id != server_id
                or report.reporter_user_id != reporter_user_id
                or report.status != "pending"
            ):
                continue
            if isinstance(command, CreateUserReport):
                if report.target.type == "user" and report.target.user_id == command.user_id:
                    return report
            elif (
                report.target.type == "message"
                and report.target.channel_id == command.channel_id
                and report.target.message_id == command.message_id
            ):
                return report
        return None

    async def insert(self, server_id, reporter_user_id, command, target, created_at):
        report = ModerationReportDetails(
            id=uuid4(),
            server_id=server_id,
            reporter_user_id=reporter_user_id,
            request_id=command.request_id,
            target=target,
            reason=command.reason,
            status="pending",
            created_at=created_at,
            resolved_at=None,
            resolved_by_user_id=None,
        )
        self.reports.append(report)
        return report

    async def find_cursor(self, server_id, report_id):
        return next(
            (row for row in self.reports if row.server_id == server_id and row.id == report_id),
            None,
        )

    async def list_pending(self, server_id, limit, anchor):
        rows = sorted(
            (row for row in self.reports if row.server_id == server_id and row.status == "pending"),
            key=lambda row: (row.created_at, row.id),
            reverse=True,
        )
        if anchor is not None:
            rows = [
                row for row in rows if (row.created_at, row.id) < (anchor.created_at, anchor.id)
            ]
        return rows[: limit + 1]

    async def find_report(self, server_id, report_id, *, lock):
        return await self.find_cursor(server_id, report_id)

    async def resolve(self, report, status, actor_user_id, resolved_at):
        updated = replace(
            report,
            status=status,
            resolved_at=resolved_at,
            resolved_by_user_id=actor_user_id,
        )
        self.reports[self.reports.index(report)] = updated
        return updated

    async def commit(self):
        self.commits += 1

    async def rollback(self):
        self.rollbacks += 1


class FakeMessageTargets:
    def __init__(self) -> None:
        self.calls = 0
        self.failure: Exception | None = None

    async def read(self, server_id, channel_id, message_id):
        self.calls += 1
        if self.failure is not None:
            raise self.failure
        return MessageReportTarget(
            type="message",
            channel_id=channel_id,
            message_id=message_id,
            author_user_id=TARGET,
            message_created_at=NOW,
        )


def user_command(*, request_id=None, user_id=TARGET, reason="reason"):
    return CreateUserReport(request_id=request_id or uuid4(), user_id=user_id, reason=reason)


def message_command(*, request_id=None, reason="reason"):
    return CreateMessageReport(
        request_id=request_id or uuid4(),
        channel_id=CHANNEL,
        message_id=MESSAGE,
        reason=reason,
    )


@pytest.mark.asyncio
async def test_user_report_creation_exact_retry_and_pending_duplicate() -> None:
    repository = FakeRepository()
    service = ModerationReportService(repository, None, clock=lambda: NOW)
    command = user_command()

    created, is_new = await service.create(SERVER, REPORTER, command)
    replay, replay_is_new = await service.create(SERVER, REPORTER, command)

    assert is_new is True
    assert replay_is_new is False
    assert replay == created
    assert repository.commits == 2
    with pytest.raises(ModerationReportDuplicateError):
        await service.create(SERVER, REPORTER, user_command())


@pytest.mark.asyncio
async def test_request_identity_cannot_change_original_input() -> None:
    repository = FakeRepository()
    service = ModerationReportService(repository, None, clock=lambda: NOW)
    request_id = uuid4()
    await service.create(SERVER, REPORTER, user_command(request_id=request_id))

    with pytest.raises(ModerationReportRequestConflictError):
        await service.create(
            SERVER,
            REPORTER,
            user_command(request_id=request_id, reason="different"),
        )


@pytest.mark.asyncio
async def test_user_report_rejects_self_and_missing_target() -> None:
    repository = FakeRepository()
    service = ModerationReportService(repository, None, clock=lambda: NOW)

    with pytest.raises(InvalidModerationReportTargetError):
        await service.create(SERVER, REPORTER, user_command(user_id=REPORTER))
    with pytest.raises(ModerationReportUnavailableError):
        await service.create(SERVER, REPORTER, user_command(user_id=uuid4()))


@pytest.mark.asyncio
async def test_message_report_releases_preflight_then_rechecks_and_commits() -> None:
    repository = FakeRepository()
    targets = FakeMessageTargets()
    service = ModerationReportService(repository, targets, clock=lambda: NOW)

    report, created = await service.create(SERVER, REPORTER, message_command())

    assert created is True
    assert report.target == MessageReportTarget(
        type="message",
        channel_id=CHANNEL,
        message_id=MESSAGE,
        author_user_id=TARGET,
        message_created_at=NOW,
    )
    assert targets.calls == 1
    assert repository.rollbacks == 1
    assert repository.commits == 1


@pytest.mark.asyncio
async def test_message_retry_recovers_without_provider() -> None:
    repository = FakeRepository()
    targets = FakeMessageTargets()
    service = ModerationReportService(repository, targets, clock=lambda: NOW)
    command = message_command()
    created, _ = await service.create(SERVER, REPORTER, command)
    targets.failure = MessageReportTargetProviderError()
    repository.visible = False

    replay, is_new = await service.create(SERVER, REPORTER, command)

    assert replay == created
    assert is_new is False
    assert targets.calls == 1


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("failure", "expected"),
    [
        (MessageReportTargetNotFoundError(), ModerationReportUnavailableError),
        (MessageReportTargetProviderError(), MessageReportValidationUnavailableError),
    ],
)
async def test_message_provider_failures_create_no_report(failure, expected) -> None:
    repository = FakeRepository()
    targets = FakeMessageTargets()
    targets.failure = failure
    service = ModerationReportService(repository, targets, clock=lambda: NOW)

    with pytest.raises(expected):
        await service.create(SERVER, REPORTER, message_command())
    assert repository.reports == []
    assert repository.commits == 0


@pytest.mark.asyncio
async def test_message_report_requires_configuration_and_current_visibility() -> None:
    repository = FakeRepository()
    service = ModerationReportService(repository, None, clock=lambda: NOW)
    with pytest.raises(MessageReportValidationUnavailableError):
        await service.create(SERVER, REPORTER, message_command())

    repository.visible = False
    targets = FakeMessageTargets()
    with pytest.raises(ModerationReportUnavailableError):
        await ModerationReportService(repository, targets).create(
            SERVER, REPORTER, message_command()
        )
    assert targets.calls == 0


@pytest.mark.asyncio
async def test_pending_catalog_requires_moderation_and_uses_retained_cursor() -> None:
    repository = FakeRepository()
    service = ModerationReportService(repository, None, clock=lambda: NOW)
    first, _ = await service.create(SERVER, REPORTER, user_command())
    repository.target_users.add(UUID("00000000-0000-4000-8000-000000000099"))
    second, _ = await service.create(
        SERVER,
        REPORTER,
        user_command(user_id=UUID("00000000-0000-4000-8000-000000000099")),
    )

    page, cursor = await service.list_pending(SERVER, MODERATOR, limit=1, cursor=None)
    continuation, _ = await service.list_pending(SERVER, MODERATOR, limit=1, cursor=cursor)
    newest, oldest = sorted(
        (first, second), key=lambda report: (report.created_at, report.id), reverse=True
    )

    assert page == [newest]
    assert continuation == [oldest]
    with pytest.raises(ModerationReportPermissionDeniedError):
        await service.list_pending(SERVER, REPORTER, limit=50, cursor=None)
    with pytest.raises(InvalidModerationReportCursorError):
        await service.list_pending(SERVER, MODERATOR, limit=50, cursor=uuid4())


@pytest.mark.asyncio
async def test_resolution_preserves_first_decision_and_allows_new_report() -> None:
    repository = FakeRepository()
    service = ModerationReportService(repository, None, clock=lambda: NOW)
    pending, _ = await service.create(SERVER, REPORTER, user_command())

    resolved = await service.resolve(SERVER, MODERATOR, pending.id, "reviewed")
    replay = await service.resolve(SERVER, MODERATOR, pending.id, "reviewed")
    replacement, created = await service.create(SERVER, REPORTER, user_command())

    assert resolved == replay
    assert resolved.resolved_by_user_id == MODERATOR
    assert replacement.id != pending.id
    assert created is True
    with pytest.raises(ModerationReportAlreadyResolvedError):
        await service.resolve(SERVER, MODERATOR, pending.id, "dismissed")


@pytest.mark.asyncio
async def test_report_lines_record_each_decision_once_and_never_the_reason(action_lines) -> None:
    repository = FakeRepository()
    service = ModerationReportService(repository, None, clock=lambda: NOW)
    command = user_command(reason="private accusation text")

    report, _ = await service.create(SERVER, REPORTER, command)
    await service.create(SERVER, REPORTER, command)
    await service.resolve(SERVER, MODERATOR, report.id, "reviewed")
    await service.resolve(SERVER, MODERATOR, report.id, "reviewed")

    assert action_lines() == [
        {
            "message": "Moderation report created",
            "server_id": str(SERVER),
            "report_id": str(report.id),
            "target_type": "user",
            "reporter_user_id": str(REPORTER),
        },
        {
            "message": "Moderation report resolved",
            "server_id": str(SERVER),
            "report_id": str(report.id),
            "status": "reviewed",
            "actor_user_id": str(MODERATOR),
        },
    ]
