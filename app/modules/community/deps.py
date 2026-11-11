"""Community module dependencies for FastAPI injection."""

import hmac
from collections.abc import AsyncIterator
from typing import Annotated
from uuid import UUID

from fastapi import Depends, Header, HTTPException, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import get_session
from app.modules.community.administration import AdministrativeActor
from app.modules.community.invitations import (
    InvalidInvitationExpiryError,
    InvitationLinksDisabledError,
    InvitationService,
    InvitationUnavailableError,
)
from app.modules.community.moderation import (
    ActiveMuteConflictError,
    InvalidBanListCursorError,
    InvalidMuteExpiryError,
    ModerationPermissionDeniedError,
    ModerationService,
    ModerationUnavailableError,
    ServerBanConflictError,
)
from app.modules.community.moderation_audit import (
    InvalidModerationAuditCursorError,
    ModerationAuditPermissionDeniedError,
    ModerationAuditService,
    ModerationAuditUnavailableError,
)
from app.modules.community.moderation_audit_repository import (
    SqlAlchemyModerationAuditRepository,
)
from app.modules.community.moderation_repository import SqlAlchemyModerationRepository
from app.modules.community.ownership_transfer_repository import (
    SqlAlchemyOwnershipTransferRepository,
)
from app.modules.community.ownership_transfers import (
    OwnershipTransferAlreadyResolvedError,
    OwnershipTransferNotActionableError,
    OwnershipTransferNotFoundError,
    OwnershipTransferPendingConflictError,
    OwnershipTransferPermissionDeniedError,
    OwnershipTransferSelfTargetError,
    OwnershipTransferService,
    OwnershipTransferTargetError,
    OwnershipTransferUnavailableError,
)
from app.modules.community.report_repository import SqlAlchemyModerationReportRepository
from app.modules.community.reports import (
    InvalidModerationReportCursorError,
    InvalidModerationReportTargetError,
    MessageReportValidationUnavailableError,
    ModerationReportAlreadyResolvedError,
    ModerationReportDuplicateError,
    ModerationReportPermissionDeniedError,
    ModerationReportRequestConflictError,
    ModerationReportService,
    ModerationReportUnavailableError,
)
from app.modules.community.repository import SqlAlchemyInvitationRepository


async def get_current_user_id(
    x_discordia_user_id: str = Header(
        ...,
        alias="X-Discordia-User-Id",
        description="Authenticated user UUID set by the API gateway (DIS-98 contract).",
    ),
) -> UUID:
    """Extract and validate the trusted user identity from the gateway header.

    The API gateway is responsible for authenticating the user and setting the
    reserved ``X-Discordia-User-Id`` header. Backend services trust this value
    without re-validating the JWT.
    """
    try:
        return UUID(x_discordia_user_id)
    except (ValueError, AttributeError):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid user identity",
        ) from None


async def get_administrative_actor(
    request: Request,
    user_id: Annotated[UUID, Depends(get_current_user_id)],
    staff_header: Annotated[
        str | None,
        Header(alias="X-Discordia-Is-Staff", description="Current staff identity set by Gateway."),
    ] = None,
) -> AdministrativeActor:
    """Accept exactly one canonical staff header within the trusted Gateway ingress.

    Gateway strips client versions and supplies Users' current boolean. Reject
    duplicates and missing or permissively truthy values instead of allowing an
    ambiguous identity to authorize enumeration. Network isolation or the existing
    ingress credential must prevent direct callers from impersonating Gateway.
    """
    values = request.headers.getlist("X-Discordia-Is-Staff")
    if len(values) != 1 or staff_header not in {"true", "false"}:
        raise HTTPException(status_code=401, detail="Invalid staff identity")
    return AdministrativeActor(user_id=user_id, is_staff=staff_header == "true")


def require_internal_service_credential(request: Request) -> None:
    """Reject internal calls unless exactly one configured secret matches.

    This check stays at the Servers transport boundary because the caller is a
    service, not an end-user session. Reading all raw header values prevents a
    proxy or framework from turning duplicate credentials into an ambiguous
    authorization decision. Constant-time comparison limits the useful timing
    signal when an approved service presents a wrong credential, and the
    credential is never included in an exception or log message.
    """

    application_settings = getattr(request.app.state, "settings", None)
    internal_settings = getattr(application_settings, "internal", None)
    if internal_settings is None:
        raise _unauthorized_internal_request()

    values = request.headers.getlist(internal_settings.service_auth_header)
    if len(values) != 1:
        raise _unauthorized_internal_request()

    supplied_credential = values[0].encode("utf-8")
    configured_credential = internal_settings.service_credential.get_secret_value().encode("utf-8")
    if not hmac.compare_digest(supplied_credential, configured_credential):
        raise _unauthorized_internal_request()


def _unauthorized_internal_request() -> HTTPException:
    """Return the stable response used for every internal-authentication failure."""

    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Unauthorized",
        headers={"Cache-Control": "no-store"},
    )


async def get_invitation_service(
    request: Request,
    session: Annotated[AsyncSession, Depends(get_session)],
) -> AsyncIterator[InvitationService]:
    """Compose invitation policy and translate only its expected failures to HTTP.

    The existing request dependency owns session cleanup and rollback. Keeping
    this translation at the transport boundary lets policy remain independent of
    FastAPI, while all invitation routes share non-discoverable, non-cacheable
    failures. Unexpected database errors are not disguised as permission denials.
    """
    landing_url = request.app.state.settings.invitations.landing_url
    service = InvitationService(
        SqlAlchemyInvitationRepository(session),
        str(landing_url) if landing_url else None,
    )
    try:
        yield service
    except InvitationUnavailableError as exc:
        raise HTTPException(
            status_code=404,
            detail="Invitation unavailable",
            headers={"Cache-Control": "no-store"},
        ) from exc
    except InvalidInvitationExpiryError as exc:
        raise HTTPException(
            status_code=422,
            detail="Invitation expiry must be in the future",
            headers={"Cache-Control": "no-store"},
        ) from exc
    except InvitationLinksDisabledError as exc:
        raise HTTPException(
            status_code=503,
            detail="Invitation link creation is unavailable",
            headers={"Cache-Control": "no-store"},
        ) from exc


async def get_moderation_service(
    session: Annotated[AsyncSession, Depends(get_session)],
) -> AsyncIterator[ModerationService]:
    """Compose moderation policy and expose only its stable HTTP failures.

    The request session rolls back unexpected or rejected mutations. Translation
    stays here so authorization and concurrency policy remain independent of
    FastAPI, and every route keeps missing resources non-discoverable and private.
    """
    service = ModerationService(SqlAlchemyModerationRepository(session))
    try:
        yield service
    except ModerationPermissionDeniedError as exc:
        raise _moderation_error(403, "Missing required permission") from exc
    except ModerationUnavailableError as exc:
        raise _moderation_error(404, "Member mute unavailable") from exc
    except ActiveMuteConflictError as exc:
        raise _moderation_error(409, "Member already has an active mute") from exc
    except InvalidMuteExpiryError as exc:
        raise _moderation_error(422, "Mute expiry must be in the future") from exc


async def get_kick_service(
    session: Annotated[AsyncSession, Depends(get_session)],
) -> AsyncIterator[ModerationService]:
    """Compose expulsion with private, non-cacheable operation-specific errors.

    Missing servers and current actors share a safe unavailable response; target
    no-ops are decided only after authorization in the service. The scoped session
    rolls back rejected or unexpected failures rather than acknowledging removal.
    """
    try:
        yield ModerationService(SqlAlchemyModerationRepository(session))
    except ModerationPermissionDeniedError as exc:
        raise _moderation_error(403, "Missing required permission") from exc
    except ModerationUnavailableError as exc:
        raise _moderation_error(404, "Server member unavailable") from exc


async def get_ban_service(
    session: Annotated[AsyncSession, Depends(get_session)],
) -> AsyncIterator[ModerationService]:
    """Compose shared moderation policy with the ban-specific public failures.

    The scoped session rolls back a rejected or failed command. Missing servers,
    actors, targets and bans deliberately share one non-discoverable error; unexpected
    persistence failures retain their cause rather than masquerading as a conflict.
    """
    service = ModerationService(SqlAlchemyModerationRepository(session))
    try:
        yield service
    except ModerationPermissionDeniedError as exc:
        raise _moderation_error(403, "Missing required permission") from exc
    except ModerationUnavailableError as exc:
        raise _moderation_error(404, "Server ban unavailable") from exc
    except ServerBanConflictError as exc:
        raise _moderation_error(409, "Server ban command conflict") from exc
    except InvalidBanListCursorError as exc:
        raise _moderation_error(422, "Invalid server ban list cursor") from exc


async def get_moderation_report_service(
    request: Request,
    session: Annotated[AsyncSession, Depends(get_session)],
) -> AsyncIterator[ModerationReportService]:
    """Compose report policy with its optional Communications metadata reader.

    Missing provider configuration disables only new message reports. The service
    can still create user reports, recover an exact committed message-report retry,
    list pending work, and resolve it. This boundary exposes stable neutral errors
    without returning upstream bodies, report reasons, or persistence details.
    """
    reader = getattr(request.app.state, "message_report_target_reader", None)
    service = ModerationReportService(
        SqlAlchemyModerationReportRepository(session),
        reader,
    )
    try:
        yield service
    except ModerationReportPermissionDeniedError as exc:
        raise _moderation_error(403, "Missing required permission") from exc
    except ModerationReportUnavailableError as exc:
        raise _moderation_error(404, "moderation_report_unavailable") from exc
    except ModerationReportDuplicateError as exc:
        raise _moderation_error(409, "report_already_pending") from exc
    except ModerationReportRequestConflictError as exc:
        raise _moderation_error(409, "report_request_conflict") from exc
    except ModerationReportAlreadyResolvedError as exc:
        raise _moderation_error(409, "report_already_resolved") from exc
    except InvalidModerationReportTargetError as exc:
        raise _moderation_error(422, "invalid_report_target") from exc
    except InvalidModerationReportCursorError as exc:
        raise _moderation_error(422, "invalid_moderation_report_cursor") from exc
    except MessageReportValidationUnavailableError as exc:
        raise _moderation_error(503, "message_report_validation_unavailable") from exc


async def get_moderation_audit_service(
    session: Annotated[AsyncSession, Depends(get_session)],
) -> AsyncIterator[ModerationAuditService]:
    """Compose current audit reads and translate their non-disclosing failures."""
    service = ModerationAuditService(SqlAlchemyModerationAuditRepository(session))
    try:
        yield service
    except ModerationAuditPermissionDeniedError as exc:
        raise _moderation_error(403, "Missing required permission") from exc
    except ModerationAuditUnavailableError as exc:
        raise _moderation_error(404, "Moderation audit unavailable") from exc
    except InvalidModerationAuditCursorError as exc:
        raise _moderation_error(422, "Invalid moderation audit cursor") from exc


async def get_ownership_transfer_service(
    session: Annotated[AsyncSession, Depends(get_session)],
) -> AsyncIterator[OwnershipTransferService]:
    """Compose ownership policy and expose its stable non-cacheable failures.

    The scoped session rolls back unexpected or rejected work. Domain authorization,
    participant privacy, idempotency, and lifecycle decisions remain independent of
    FastAPI; this boundary only assigns the approved public status and detail.
    """
    service = OwnershipTransferService(SqlAlchemyOwnershipTransferRepository(session))
    try:
        yield service
    except OwnershipTransferPermissionDeniedError as exc:
        raise _ownership_transfer_error(403, "Current owner required") from exc
    except OwnershipTransferUnavailableError as exc:
        raise _ownership_transfer_error(404, "Server not found") from exc
    except OwnershipTransferTargetError as exc:
        raise _ownership_transfer_error(404, "Member not found") from exc
    except OwnershipTransferNotFoundError as exc:
        raise _ownership_transfer_error(404, "Ownership transfer not found") from exc
    except OwnershipTransferPendingConflictError as exc:
        raise _ownership_transfer_error(409, "Ownership transfer already pending") from exc
    except OwnershipTransferNotActionableError as exc:
        raise _ownership_transfer_error(409, "Ownership transfer no longer actionable") from exc
    except OwnershipTransferAlreadyResolvedError as exc:
        raise _ownership_transfer_error(409, "Ownership transfer already resolved") from exc
    except OwnershipTransferSelfTargetError as exc:
        raise _ownership_transfer_error(
            422, "Ownership transfer target must differ from owner"
        ) from exc


def _moderation_error(status_code: int, detail: str) -> HTTPException:
    """Build the non-cacheable response shared by moderation routes."""
    return HTTPException(
        status_code=status_code,
        detail=detail,
        headers={"Cache-Control": "no-store"},
    )


def _ownership_transfer_error(status_code: int, detail: str) -> HTTPException:
    """Build the private response shared by ownership-transfer routes."""
    return HTTPException(
        status_code=status_code,
        detail=detail,
        headers={"Cache-Control": "no-store"},
    )
