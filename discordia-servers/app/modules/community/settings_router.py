"""Parse the protected settings contract without accepting partial media saves.

Transport owns strict JSON/multipart shapes and resource cleanup. The settings
service independently rechecks current authority and owns transaction policy.
All failures use safe, non-cacheable responses rather than echoing input.
"""

import json
from collections.abc import Callable
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.datastructures import UploadFile
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.db.session import get_session
from app.integrations.object_storage import (
    ServerIconStorageError,
    ServerIconStorageUnavailableError,
    ValidatedServerIcon,
)
from app.modules.community.deps import get_current_user_id
from app.modules.community.server_icons import (
    MAX_SERVER_ICON_BYTES,
    validate_server_banner,
    validate_server_icon,
)
from app.modules.community.settings import read_settings, save_settings
from app.modules.community.settings_schemas import ServerSettingsRequest, ServerSettingsResponse

router = APIRouter()
CurrentUserId = Annotated[UUID, Depends(get_current_user_id)]
DbSession = Annotated[AsyncSession, Depends(get_session)]
_TEXT_FIELDS = frozenset({"settings_version", "name", "icon_action", "banner_action"})
_FILE_FIELDS = frozenset({"icon", "banner"})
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


async def _parse_settings(
    request: Request,
) -> tuple[ServerSettingsRequest, ValidatedServerIcon | None, ValidatedServerIcon | None]:
    """Validate the whole command before authority checks or external uploads.

    JSON cannot carry replacement files. Multipart parsing owns temporary files
    until both images have been decoded into bounded immutable values, then
    closes them before the service can start provider work.
    """
    media_type = request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    try:
        if media_type == "application/json":
            value = json.loads(await request.body(), object_pairs_hook=_unique_json_fields)
            body = ServerSettingsRequest.model_validate(value)
            if "replace" in (body.icon_action, body.banner_action):
                raise invalid_settings_request()
            return body, None, None
        elif media_type == "multipart/form-data":
            return await _parse_multipart_settings(request)
        else:
            raise HTTPException(
                status_code=415, detail="Expected a JSON or multipart settings request"
            )
    except (ValueError, UnicodeError) as exc:
        raise invalid_settings_request() from exc
    except StarletteHTTPException as exc:
        if exc.status_code == 400:
            raise invalid_settings_request() from exc
        raise


async def _parse_multipart_settings(
    request: Request,
) -> tuple[ServerSettingsRequest, ValidatedServerIcon | None, ValidatedServerIcon | None]:
    """Bound field counts, reject ambiguous parts, and close uploads on every exit.

    Validate action/file relationships before reading either image. Both decoded
    images must pass before any external side effect; one invalid banner must
    not partially save a valid icon or rename.
    """
    async with request.form(max_files=2, max_fields=4, max_part_size=1024) as form:
        values = {}
        for key, part in form.multi_items():
            if key in values or key not in _TEXT_FIELDS | _FILE_FIELDS:
                raise invalid_settings_request()
            if isinstance(part, UploadFile) != (key in _FILE_FIELDS):
                raise invalid_settings_request()
            values[key] = part
        body = ServerSettingsRequest.model_validate(
            {key: value for key, value in values.items() if key in _TEXT_FIELDS}
        )
        for kind in ("icon", "banner"):
            if (getattr(body, f"{kind}_action") == "replace") != (kind in values):
                raise invalid_settings_request()
        icon = await _read_settings_image(values.get("icon"), validate_server_icon)
        banner = await _read_settings_image(values.get("banner"), validate_server_banner)
        return body, icon, banner


async def _read_settings_image(
    upload: UploadFile | None, validate: Callable[[bytes, str | None], ValidatedServerIcon]
) -> ValidatedServerIcon | None:
    """Read only the image limit plus one byte, including unreliable size metadata."""
    if upload is None:
        return None
    if upload.size is not None and upload.size > MAX_SERVER_ICON_BYTES:
        raise invalid_settings_request()
    return validate(await upload.read(MAX_SERVER_ICON_BYTES + 1), upload.content_type)


def _settings_body_schema(multipart: bool) -> dict:
    """Describe binary parts only for multipart, matching runtime action validation."""
    schema = ServerSettingsRequest.model_json_schema()
    if multipart:
        schema["properties"].update(
            {kind: {"type": "string", "format": "binary"} for kind in ("icon", "banner")}
        )
    else:
        for kind in ("icon_action", "banner_action"):
            schema["properties"][kind]["enum"] = ["keep", "remove"]
    return schema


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
    summary="Save server name and imagery with the observed settings revision",
    description=(
        "Atomic settings v1 with independent keep, replace or remove image operations. "
        "Replacements require multipart and both images validate before uploads. "
        "A real save commits one settings revision and outbox intent; a current no-op retains both."
    ),
    responses={
        **_RESPONSES,
        409: {"description": "Server settings version conflict or exhaustion"},
        415: {"description": "Expected a JSON or multipart settings request"},
        502: {"description": "Server settings upload failed"},
        503: {"description": "Server settings uploads are unavailable"},
    },
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {
                media_type: {"schema": _settings_body_schema(media_type == "multipart/form-data")}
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
    """Map safe storage failures and return only a fully committed settings result."""
    if request.query_params:
        raise invalid_settings_request()
    body, icon, banner = await _parse_settings(request)
    try:
        result = await save_settings(
            session,
            user_id,
            server_id,
            body,
            icon=icon,
            banner=banner,
            storage=getattr(request.app.state, "server_icon_storage", None),
        )
    except ServerIconStorageUnavailableError as exc:
        raise HTTPException(503, "Server settings uploads are unavailable") from exc
    except ServerIconStorageError as exc:
        raise HTTPException(502, "Server settings upload failed") from exc
    response.headers["Cache-Control"] = "no-store"
    return result
