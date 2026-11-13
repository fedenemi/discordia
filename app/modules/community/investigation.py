"""Compose the Servers-owned part of platform staff investigation dossiers.

Backoffice staff investigate a user or a server with facts owned by three services.
Users owns the account, Communications owns message activity, and this module owns
the community side: memberships, member reports and the moderation audit log. The
Backoffice combines the three reads through Gateway; no service calls another, and
Gateway performs no aggregation.

Authority is the Gateway-confirmed global staff flag, the same one used by the
administrative server directory. Community ownership or moderation roles never
grant it, and staff need no membership in the investigated server.
"""

from contextlib import AbstractAsyncContextManager
from typing import Protocol
from uuid import UUID

from app.modules.community.administration import AdministrativeActor, StaffRequiredError
from app.modules.community.investigation_schemas import (
    InvestigationAuditEntryResponse,
    InvestigationServer,
    ServerInvestigationResponse,
    UserInvestigationResponse,
    UserMembershipSummary,
)
from app.modules.community.moderation_audit_schemas import ModerationAuditEntryResponse
from app.modules.community.report_schemas import ModerationReportResponse

INVESTIGATION_EVIDENCE_LIMIT = 20
INVESTIGATION_MEMBERSHIP_LIMIT = 50


class InvestigationServerNotFoundError(Exception):
    """The server never existed or was terminally deleted."""


class InvestigationRepository(Protocol):
    """Read dossier evidence newest first, each list capped by the caller's limit.

    ``snapshot`` scopes every read of one dossier to a single read-only PostgreSQL
    snapshot, so a report resolved during the request cannot appear both pending in
    one list and missing from another. It is not a lock and does not outlive the
    response.
    """

    def snapshot(self) -> AbstractAsyncContextManager[None]: ...

    async def find_server(self, server_id: UUID) -> InvestigationServer | None: ...

    async def list_server_reports(
        self, server_id: UUID, limit: int
    ) -> list[ModerationReportResponse]: ...

    async def list_server_actions(
        self, server_id: UUID, limit: int
    ) -> list[ModerationAuditEntryResponse]: ...

    async def list_user_memberships(
        self, user_id: UUID, limit: int
    ) -> list[UserMembershipSummary]: ...

    async def list_user_reports(
        self, user_id: UUID, limit: int
    ) -> list[ModerationReportResponse]: ...

    async def list_user_actions(
        self, user_id: UUID, limit: int
    ) -> list[InvestigationAuditEntryResponse]: ...


async def read_server_investigation(
    repository: InvestigationRepository, actor: AdministrativeActor, server_id: UUID
) -> ServerInvestigationResponse:
    """Return one server's metadata, member count, reports and moderation actions.

    Staff is checked before the server is looked up, so non-staff callers cannot
    probe server existence. Suspended servers remain visible because suspension is
    often the outcome of an investigation; terminally deleted servers are absent
    because their reports and audit history were purged with them.

    Reports include every status, unlike the moderator queue, which lists pending
    reports only. Each list reads one lookahead row and exposes a ``more_*`` flag
    instead of a cursor: the dossier is a summary, not a replacement for the
    paginated moderator views.
    """
    if not actor.is_staff:
        raise StaffRequiredError
    limit = INVESTIGATION_EVIDENCE_LIMIT
    async with repository.snapshot():
        server = await repository.find_server(server_id)
        if server is None:
            raise InvestigationServerNotFoundError
        reports = await repository.list_server_reports(server_id, limit + 1)
        actions = await repository.list_server_actions(server_id, limit + 1)
    return ServerInvestigationResponse(
        server=server,
        reports=reports[:limit],
        more_reports=len(reports) > limit,
        moderation_actions=actions[:limit],
        more_moderation_actions=len(actions) > limit,
    )


async def read_user_investigation(
    repository: InvestigationRepository, actor: AdministrativeActor, user_id: UUID
) -> UserInvestigationResponse:
    """Return a user's current memberships and community evidence across servers.

    Servers does not own accounts, so an unknown user yields empty lists rather than
    a 404; the Users dossier read is the authority for account existence. Reports
    count as "received" when the user is the reported user or the author of the
    reported message. Moderation actions are audit entries that name the user as
    target. Memberships include suspended servers and exclude deleted ones.
    """
    if not actor.is_staff:
        raise StaffRequiredError
    limit = INVESTIGATION_EVIDENCE_LIMIT
    membership_limit = INVESTIGATION_MEMBERSHIP_LIMIT
    async with repository.snapshot():
        memberships = await repository.list_user_memberships(user_id, membership_limit + 1)
        reports = await repository.list_user_reports(user_id, limit + 1)
        actions = await repository.list_user_actions(user_id, limit + 1)
    return UserInvestigationResponse(
        user_id=user_id,
        memberships=memberships[:membership_limit],
        more_memberships=len(memberships) > membership_limit,
        reports=reports[:limit],
        more_reports=len(reports) > limit,
        moderation_actions=actions[:limit],
        more_moderation_actions=len(actions) > limit,
    )
