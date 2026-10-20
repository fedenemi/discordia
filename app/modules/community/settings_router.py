"""Parse the protected settings contract without accepting partial media saves.

Transport owns strict JSON/multipart shapes and resource cleanup. The settings
service independently rechecks current authority and owns transaction policy.
All failures use safe, non-cacheable responses rather than echoing input.
"""

import json
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.datastructures import UploadFile
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.db.session import get_session
from app.modules.community.deps import get_current_user_id
from app.modules.community.settings import read_settings, save_settings
from app.modules.community.settings_schemas import ServerSettingsRequest, ServerSettingsResponse

router = APIRouter()
CurrentUserId = Annotated[UUID, Depends(get_current_user_id)]
DbSession = Annotated[AsyncSession, Depends(get_session)]
_TEXT_FIELDS = frozenset({"settings_version", "name", "icon_action", "banner_action"})
_RESPONSES = {
    401: {"description": "Invalid trusted identity"},
    403: {"description": "Missing required permission"},
    404: {"description": "Server not found"},
    422: {"description": "Invalid server settings request"},
}


def invalid_settings_request() -> HTTPException:
    """Keep rejected input and framework validation details out of responses."""
    return HTTPException(status_code=422, detail="Invalid server settings request")


def _unique_json_fields(pairs: list[tuple[str, object]]) -> dict[str, object]:
    """Reject duplicate JSON keys before a decoder can discard earlier values."""
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate settings field")
        result[key] = value
    return result


async def _parse_settings(request: Request) -> ServerSettingsRequest:
    """Validate the complete staged request and close multipart uploads on all exits.

    Keep/remove/replace are not interchangeable. Until media saves are available,
    rejecting a file or non-keep action rejects the entire rename too. Parsing
    text bounds cover the canonical fields. Files are rejected at their headers
    before spooling; parsed form resources close on validation or cancellation.
    """
    media_type = request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    try:
        if media_type == "application/json":
            value = json.loads(await request.body(), object_pairs_hook=_unique_json_fields)
        elif media_type == "multipart/form-data":
            async with request.form(max_files=0, max_fields=4, max_part_size=1024) as form:
                value = {}
                for key, part in form.multi_items():
                    if key not in _TEXT_FIELDS or key in value or isinstance(part, UploadFile):
                        raise invalid_settings_request()
                    value[key] = part
        else:
            raise HTTPException(
                status_code=415, detail="Expected a JSON or multipart settings request"
            )
        return ServerSettingsRequest.model_validate(value)
    except (ValueError, UnicodeError) as exc:
        raise invalid_settings_request() from exc
    except StarletteHTTPException as exc:
        if exc.status_code == 400:
            raise invalid_settings_request() from exc
        raise


@router.get(
    "/{server_id}/settings",
    response_model=ServerSettingsResponse,
    summary="Read settings as a current owner or administrator",
    responses=_RESPONSES,
)
async def read_settings_endpoint(
    server_id: UUID,
    request: Request,
    user_id: CurrentUserId,
    session: DbSession,
    response: Response,
) -> ServerSettingsResponse:
    """Return one protected snapshot; bodies and query fields are not read options."""
    if request.query_params or await request.body():
        raise invalid_settings_request()
    result = await read_settings(session, user_id, server_id)
    response.headers["Cache-Control"] = "no-store"
    return result


@router.patch(
    "/{server_id}/settings",
    response_model=ServerSettingsResponse,
    summary="Save a server name with the observed settings revision",
    description=(
        "Staged name/keep-only implementation of settings v1. Media removal, replacement "
        "and files reject the entire request until atomic media support is available. "
        "A real save commits one settings revision and outbox intent; a current no-op retains both."
    ),
    responses={
        **_RESPONSES,
        409: {"description": "Server settings version conflict or exhaustion"},
        415: {"description": "Expected a JSON or multipart settings request"},
    },
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {
                media_type: {"schema": ServerSettingsRequest.model_json_schema()}
                for media_type in ("application/json", "multipart/form-data")
            },
        }
    },
)
async def save_settings_endpoint(
    server_id: UUID,
    request: Request,
    user_id: CurrentUserId,
    session: DbSession,
    response: Response,
) -> ServerSettingsResponse:
    """Return only a committed result; media saves remain unavailable in this stage."""
    if request.query_params:
        raise invalid_settings_request()
    body = await _parse_settings(request)
    result = await save_settings(session, user_id, server_id, body)
    response.headers["Cache-Control"] = "no-store"
    return result
