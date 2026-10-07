"""Translate administrative domain failures without duplicating policy in routes.

Administrative responses and member-dependent role results must never enter
shared caches, including expected validation and identity failures. Other routes
retain FastAPI's existing exception behavior.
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
    """Identify staff and role paths whose expected errors must not be cached.

    Role catalog, default-selection, and nested deletion paths use fixed segment
    shapes rather than parsing UUIDs, so malformed IDs still receive
    non-cacheable validation errors without marking unrelated paths.
    """
    path = request.url.path
    if path == "/api/v1/servers/admin" or (
        path.startswith("/api/v1/servers/") and path.endswith("/suspension")
    ):
        return True
    prefix = "/api/v1/servers/"
    role_path = path.endswith("/roles") or path.endswith("/default-role")
    deletion_segments = path.lstrip("/").split("/")
    deletion_path = (
        path.startswith(prefix)
        and len(deletion_segments) == 6
        and deletion_segments[:3] == ["api", "v1", "servers"]
        and deletion_segments[4] == "roles"
    )
    return (path.startswith(prefix) and role_path and path.count("/") == 5) or deletion_path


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
    """Keep invalid administrative and role request responses out of shared caches."""
    response = await request_validation_exception_handler(request, error)
    if _is_administrative_path(request):
        response.headers["Cache-Control"] = "no-store"
    return response


def register_exception_handlers(application: FastAPI) -> None:
    """Install domain mappings and preserve existing errors outside administration."""
    application.add_exception_handler(StaffRequiredError, _staff_required)
    application.add_exception_handler(InvalidServerListCursorError, _invalid_cursor)
    application.add_exception_handler(HTTPException, _http_error)
    application.add_exception_handler(RequestValidationError, _validation_error)
