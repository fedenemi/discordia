"""HTTP transport for server custom emoji catalogs and their internal decision.

Transport validates the multipart upload (field set, name pattern, media type,
byte cap and full image decode) before the service can lock the server or call
storage. The service independently rechecks authority, capacity and name
uniqueness. Responses never echo rejected input and are not cacheable.
"""

import re
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.datastructures import UploadFile
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.db.session import get_session
from app.integrations.object_storage import (
    ServerIconStorageError,
    ServerIconStorageUnavailableError,
    ValidatedServerIcon,
)
from app.modules.community.custom_emojis import (
    CUSTOM_EMOJI_NAME_PATTERN,
    CustomEmojiCatalogResponse,
    CustomEmojiDecisionRequest,
    CustomEmojiDecisionResponse,
    CustomEmojiResponse,
    create_emoji,
    delete_emoji,
    emoji_decision,
    read_catalog,
)
from app.modules.community.deps import get_current_user_id, require_internal_service_credential
from app.modules.community.server_icons import (
    MAX_SERVER_ICON_BYTES,
    InvalidServerIconError,
    validate_custom_emoji,
)

router = APIRouter()
internal_router = APIRouter(dependencies=[Depends(require_internal_service_credential)])
CurrentUserId = Annotated[UUID, Depends(get_current_user_id)]
DbSession = Annotated[AsyncSession, Depends(get_session)]
_NAME = re.compile(CUSTOM_EMOJI_NAME_PATTERN)
_IMAGE_TYPES = frozenset({"image/png", "image/webp", "image/gif"})
_RESPONSES = {
    401: {"description": "Invalid trusted identity"},
    403: {"description": "Missing required permission"},
    404: {"description": "Server not found"},
}


def _invalid(detail: str) -> HTTPException:
    return HTTPException(status_code=422, detail=detail)


async def _parse_upload(request: Request) -> tuple[str, ValidatedServerIcon]:
    """Accept exactly one ``name`` field and one ``image`` file, closing uploads on exit.

    Distinct safe details let clients explain CA-2 rejections (format, size or a
    damaged file) without reflecting the uploaded content.
    """
    media_type = request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    if media_type != "multipart/form-data":
        raise HTTPException(status_code=415, detail="Expected a multipart emoji upload")
    try:
        async with request.form(max_files=1, max_fields=1, max_part_size=1024) as form:
            items = form.multi_items()
            values = dict(items)
            if len(items) != 2 or set(values) != {"name", "image"}:
                raise _invalid("Invalid custom emoji request")
            name, image = values["name"], values["image"]
            if not isinstance(name, str) or not isinstance(image, UploadFile):
                raise _invalid("Invalid custom emoji request")
            if not _NAME.fullmatch(name):
                raise _invalid("Invalid custom emoji name")
            content_type = (image.content_type or "").split(";", 1)[0].strip().lower()
            if content_type not in _IMAGE_TYPES:
                raise _invalid("Unsupported custom emoji image format")
            if image.size is not None and image.size > MAX_SERVER_ICON_BYTES:
                raise _invalid("Custom emoji image is too large")
            content = await image.read(MAX_SERVER_ICON_BYTES + 1)
            if len(content) > MAX_SERVER_ICON_BYTES:
                raise _invalid("Custom emoji image is too large")
            try:
                return name, validate_custom_emoji(content, content_type)
            except InvalidServerIconError as exc:
                raise _invalid("Invalid custom emoji image") from exc
    except StarletteHTTPException as exc:
        if exc.status_code == 400:
            raise _invalid("Invalid custom emoji request") from exc
        raise


@router.get(
    "/{server_id}/emojis",
    response_model=CustomEmojiCatalogResponse,
    summary="List a server's custom emojis for any current member",
    responses=_RESPONSES,
)
async def read_catalog_endpoint(
    server_id: UUID, user_id: CurrentUserId, session: DbSession, response: Response
) -> CustomEmojiCatalogResponse:
    result = await read_catalog(session, user_id, server_id)
    response.headers["Cache-Control"] = "no-store"
    return result


@router.post(
    "/{server_id}/emojis",
    response_model=CustomEmojiResponse,
    status_code=201,
    summary="Upload a custom emoji as an owner, administrator or manage_emojis member",
    description=(
        "Multipart `name` (2-32 ASCII letters, digits or underscores) and `image` "
        "(PNG, WebP or GIF up to 5 MiB). Rejected requests never upload the file."
    ),
    responses={
        **_RESPONSES,
        409: {"description": "Custom emoji capacity reached or name already exists"},
        415: {"description": "Expected a multipart emoji upload"},
        422: {"description": "Invalid name, unsupported format, oversized or invalid image"},
        502: {"description": "Custom emoji upload failed"},
        503: {"description": "Custom emoji uploads are unavailable"},
    },
)
async def create_emoji_endpoint(
    server_id: UUID,
    request: Request,
    user_id: CurrentUserId,
    session: DbSession,
    response: Response,
) -> CustomEmojiResponse:
    if request.query_params:
        raise _invalid("Invalid custom emoji request")
    name, image = await _parse_upload(request)
    try:
        result = await create_emoji(
            session,
            user_id,
            server_id,
            name,
            image,
            getattr(request.app.state, "server_icon_storage", None),
        )
    except ServerIconStorageUnavailableError as exc:
        raise HTTPException(503, "Custom emoji uploads are unavailable") from exc
    except ServerIconStorageError as exc:
        raise HTTPException(502, "Custom emoji upload failed") from exc
    response.headers["Cache-Control"] = "no-store"
    return result


@router.delete(
    "/{server_id}/emojis/{emoji_id}",
    status_code=204,
    summary="Delete a custom emoji without altering historical messages or reactions",
    responses={**_RESPONSES, 404: {"description": "Server or custom emoji not found"}},
)
async def delete_emoji_endpoint(
    server_id: UUID, emoji_id: UUID, user_id: CurrentUserId, session: DbSession
) -> Response:
    await delete_emoji(session, user_id, server_id, emoji_id)
    return Response(status_code=204, headers={"Cache-Control": "no-store"})


@internal_router.post(
    "/internal/v1/custom-emoji-decisions",
    response_model=CustomEmojiDecisionResponse,
    summary="Report whether a custom emoji is currently available in a server",
    responses={404: {"description": "Emoji is missing, deleted or belongs elsewhere"}},
)
async def custom_emoji_decision_endpoint(
    body: CustomEmojiDecisionRequest, session: DbSession
) -> JSONResponse:
    result = await emoji_decision(session, body)
    return JSONResponse(
        status_code=200 if result is not None else 404,
        content=result.model_dump(mode="json") if result else {"allowed": False},
        headers={"Cache-Control": "no-store"},
    )
