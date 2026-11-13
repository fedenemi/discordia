"""Translate administrative failures and prevent scoped results being cached.

Member navigation, staff discovery and deletion, role-catalog, member-by-role listing,
default-selection,
permission-replacement, role-edit, role-deletion, member-assignment, and
privileged member-read responses must never enter shared caches, including
expected validation and identity failures. Other routes retain FastAPI's
existing exception behavior.
Ban, moderation-audit, and ownership-transfer routes use that same policy, including
malformed IDs, strict bodies, and trusted identity failures.
Self-membership reads, departures and expulsion also keep identity and validation failures private.
Settings routes use the same no-store policy, with one safe validation body for
their staged strict input rather than framework errors that echo rejected values.
Moderation-report routes apply that safe policy so rejected reasons are never
reflected by framework validation details. Staff investigation dossiers use the
same non-cacheable, value-free validation policy.
"""

from fastapi import FastAPI, Request
from fastapi.exception_handlers import http_exception_handler, request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException

from app.modules.community.administration import (
    InvalidServerListCursorError,
    StaffRequiredError,
)


def _is_administrative_path(request: Request) -> bool:
    """Identify scoped navigation, administrative, role, and member-read errors.

    These route families use fixed path shapes rather than parsing UUIDs.
    Malformed IDs, body validation failures, identity failures, and domain
    denials therefore remain non-cacheable without marking unrelated paths.
    """
    path = request.url.path
    if (
        request.scope.get("method") == "DELETE"
        and len(path.split("/")) == 5
        and path.startswith("/api/v1/servers/")
    ):
        return True
    if path == "/api/v1/servers/admin" or (
        path.startswith("/api/v1/servers/") and path.endswith("/suspension")
    ):
        return True
    if _is_investigation_path(request):
        return True
    prefix = "/api/v1/servers/"
    if not path.startswith(prefix):
        return False
    segments = path.split("/")
    return (
        (len(segments) == 5 and bool(segments[4]) and request.scope.get("method") == "GET")
        or _is_mention_options_path(request)
        or (len(segments) == 6 and segments[5] == "deletion")
        or (len(segments) == 6 and segments[5] == "bans")
        or (len(segments) == 6 and segments[5] in {"settings", "metrics"})
        or (len(segments) == 9 and segments[5] == "channels" and segments[7] == "role-overrides")
        or (len(segments) == 7 and segments[5] == "bans")
        or (len(segments) in {7, 8} and segments[5:7] == ["moderation", "reports"])
        or (len(segments) == 7 and segments[5:7] == ["moderation", "audit"])
        or (len(segments) == 8 and segments[5] == "bans" and segments[7] == "current")
        or (len(segments) in {6, 7} and segments[5] == "ownership-transfers")
        or (len(segments) in {6, 7} and segments[5] == "membership")
        or (len(segments) == 6 and segments[5] in {"roles", "default-role"})
        or (len(segments) == 6 and segments[5] == "members")
        or (
            len(segments) == 7
            and segments[5] == "members"
            and request.scope.get("method") == "DELETE"
        )
        or (len(segments) == 7 and segments[5] == "roles")
        or (
            len(segments) == 8
            and segments[5] == "roles"
            and segments[7] in {"permissions", "members"}
        )
        or (len(segments) == 8 and segments[5] == "members" and segments[7] == "roles")
        or (
            len(segments) == 9
            and segments[1:4] == ["api", "v1", "servers"]
            and segments[5] == "members"
            and segments[7] == "roles"
        )
    )


async def _staff_required(request: Request, error: StaffRequiredError) -> JSONResponse:
    """Deny enumeration without changing the meaning of an authenticated session."""
    return JSONResponse(
        status_code=403,
        content={"detail": "Platform staff required"},
        headers={"Cache-Control": "no-store"},
    )


async def _invalid_cursor(request: Request, error: InvalidServerListCursorError) -> JSONResponse:
    """Require a fresh page when the existing cursor cannot anchor this search."""
    return JSONResponse(
        status_code=422,
        content={"detail": "Invalid server list cursor"},
        headers={"Cache-Control": "no-store"},
    )


async def _http_error(request: Request, error: HTTPException):
    """Preserve error bodies and keep administrative or role denials non-cacheable."""
    response = await http_exception_handler(request, error)
    if _is_administrative_path(request):
        response.headers["Cache-Control"] = "no-store"
    return response


async def _validation_error(request: Request, error: RequestValidationError):
    """Keep scoped validation private without echoing submitted data.

    FastAPI's default validation data includes rejected input, which can contain
    an owner deletion confirmation or a strict settings body. Those routes use
    stable safe errors for path, body, and identity validation. Other scoped
    routes retain their established validation representation.
    """
    if request.url.path.startswith("/api/v1/servers/mutual/"):
        return JSONResponse(
            status_code=422,
            content={"detail": "Invalid mutual servers request"},
            headers={"Cache-Control": "no-store"},
        )
    segments = request.url.path.split("/")
    if _is_mention_options_path(request):
        return JSONResponse(
            status_code=422,
            content={"detail": "Invalid mention options query"},
            headers={"Cache-Control": "no-store"},
        )
    if (
        segments[1:4] == ["api", "v1", "servers"]
        and len(segments) == 6
        and segments[5] == "deletion"
    ):
        return JSONResponse(
            status_code=422,
            content={"detail": "Invalid server deletion request"},
            headers={"Cache-Control": "no-store"},
        )
    if (
        len(segments) == 9
        and segments[1:4] == ["api", "v1", "servers"]
        and segments[5] == "channels"
        and segments[7] == "role-overrides"
    ):
        return JSONResponse(
            status_code=422,
            content={"detail": "Invalid channel permission request"},
            headers={"Cache-Control": "no-store"},
        )
    if (
        len(segments) == 6
        and segments[1:4] == ["api", "v1", "servers"]
        and segments[5] == "forbidden-words"
    ):
        return JSONResponse(
            status_code=422,
            content={"detail": "Invalid forbidden words request"},
            headers={"Cache-Control": "no-store"},
        )
    if _is_settings_path(request):
        return JSONResponse(
            status_code=422,
            content={"detail": "Invalid server settings request"},
            headers={"Cache-Control": "no-store"},
        )
    if _is_reports_path(request):
        return JSONResponse(
            status_code=422,
            content={"detail": "Invalid moderation report request"},
            headers={"Cache-Control": "no-store"},
        )
    if _is_investigation_path(request):
        return JSONResponse(
            status_code=422,
            content={"detail": "Invalid investigation request"},
            headers={"Cache-Control": "no-store"},
        )
    response = await request_validation_exception_handler(request, error)
    if _is_administrative_path(request):
        response.headers["Cache-Control"] = "no-store"
    return response


def _is_mention_options_path(request: Request) -> bool:
    """Recognize the selector even when its UUIDs fail transport validation."""
    parts = request.url.path.split("/")
    return (
        len(parts) == 8
        and parts[1:4] == ["api", "v1", "servers"]
        and parts[5] == "channels"
        and parts[7] == "mention-options"
    )


def _is_settings_path(request: Request) -> bool:
    """Identify settings validation without parsing potentially malformed UUIDs.

    Framework path and identity validation must use the same safe settings error
    as body parsing, without leaking rejected input. Other routes retain their
    existing validation representation.
    """
    segments = request.url.path.split("/")
    return (
        len(segments) == 6
        and segments[1:4] == ["api", "v1", "servers"]
        and segments[5] == "settings"
    )


def _is_reports_path(request: Request) -> bool:
    """Identify report routes without parsing an untrusted server or report UUID."""
    segments = request.url.path.split("/")
    return (
        len(segments) in {7, 8}
        and segments[1:4] == ["api", "v1", "servers"]
        and segments[5:7] == ["moderation", "reports"]
    )


def _is_investigation_path(request: Request) -> bool:
    """Identify staff dossier routes without parsing an untrusted server or user UUID."""
    segments = request.url.path.split("/")
    return segments[1:5] == ["api", "v1", "servers", "admin"] and (
        (len(segments) == 7 and segments[6] == "investigation")
        or (len(segments) == 8 and segments[5] == "users" and segments[7] == "investigation")
    )


def register_exception_handlers(application: FastAPI) -> None:
    """Install domain mappings and preserve existing errors outside administration."""
    application.add_exception_handler(StaffRequiredError, _staff_required)
    application.add_exception_handler(InvalidServerListCursorError, _invalid_cursor)
    application.add_exception_handler(HTTPException, _http_error)
    application.add_exception_handler(RequestValidationError, _validation_error)
