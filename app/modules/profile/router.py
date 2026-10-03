"""HTTP routes for the authenticated user's profile."""

from typing import Annotated
from uuid import UUID

from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    HTTPException,
    Request,
    Response,
    UploadFile,
    status,
)
from fastapi.responses import JSONResponse

from app.core.config import CloudinarySettings
from app.integrations.object_storage.ports import AvatarUploadError
from app.modules.profile.images import validate_avatar
from app.modules.profile.repository import ProfileRecord
from app.modules.profile.schemas import ProfileNameResponse, ProfileNamesRequest, ProfileResponse
from app.modules.profile.service import (
    ProfileNotFoundError,
    ProfileService,
    ProfileValidationError,
)

router = APIRouter(
    prefix="/api/v1/users",
    tags=["profiles"],
)


def get_profile_service(request: Request) -> ProfileService:
    """Return the startup-wired profile service."""
    return request.app.state.profile_service


def get_avatar_settings(request: Request) -> CloudinarySettings:
    """Return the avatar format/size policy wired at startup."""
    return request.app.state.settings.cloudinary


def get_authenticated_user_id(request: Request) -> UUID:
    """Consume the identity Gateway verified against the current Users session.

    Gateway strips public identity headers and Authorization before injecting its
    validated user ID. Public deployments also require the existing Gateway
    ingress credential middleware;
    checking a JWT here would both break proxied requests and omit revocation.
    Missing, duplicated, and noncanonical identities fail closed.
    """
    values = request.headers.getlist("X-Discordia-User-Id")
    try:
        if len(values) != 1:
            raise ValueError
        user_id = UUID(values[0])
        if str(user_id) != values[0]:
            raise ValueError
        return user_id
    except ValueError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required.",
            headers={"Cache-Control": "no-store"},
        ) from None


def _to_response(profile: ProfileRecord) -> ProfileResponse:
    return ProfileResponse(
        name=profile.name,
        avatar=profile.avatar,
        description=profile.description,
        registered_at=profile.registered_at,
    )


@router.post("/profile-names", status_code=status.HTTP_200_OK)
async def get_profile_names(
    body: ProfileNamesRequest,
    response: Response,
    user_id: Annotated[UUID, Depends(get_authenticated_user_id)],
    service: Annotated[ProfileService, Depends(get_profile_service)],
) -> list[ProfileNameResponse]:
    """Resolve explicit IDs for any authenticated account, without channel checks.

    Gateway verifies the current session and replaces public identity headers;
    the ingress middleware protects that trust on public backend deployments.
    Names are visible across accounts; this route does not reveal presence or
    grant channel access. Unknown IDs are omitted and responses are not cached.
    """
    response.headers["Cache-Control"] = "no-store"
    names = await service.get_profile_names(body.user_ids)
    return [ProfileNameResponse(user_id=target_id, name=name) for target_id, name in names.items()]


@router.get(
    "/me/profile",
    status_code=status.HTTP_200_OK,
)
async def get_my_profile(
    response: Response,
    user_id: Annotated[UUID, Depends(get_authenticated_user_id)],
    service: Annotated[ProfileService, Depends(get_profile_service)],
) -> ProfileResponse:
    """Return the authenticated user's own profile."""
    response.headers["Cache-Control"] = "no-store"
    profile = await service.get_my_profile(user_id)
    return _to_response(profile)


@router.patch(
    "/me/profile",
    status_code=status.HTTP_200_OK,
)
async def edit_my_profile(
    request: Request,
    response: Response,
    user_id: Annotated[UUID, Depends(get_authenticated_user_id)],
    service: Annotated[ProfileService, Depends(get_profile_service)],
    avatar_settings: Annotated[CloudinarySettings, Depends(get_avatar_settings)],
    name: Annotated[str | None, Form()] = None,
    description: Annotated[str | None, Form()] = None,
    avatar: Annotated[UploadFile | None, File()] = None,
) -> ProfileResponse:
    """Keep omitted fields unchanged while retaining explicitly empty form values.

    FastAPI maps empty optional form strings to None. Read presence from the
    cached parsed form so an empty name is rejected and an empty bio clears it.
    Image decoding checks the actual bytes before any external or database write.
    """
    response.headers["Cache-Control"] = "no-store"
    form = await request.form()
    if name is None and "name" in form:
        name = ""
    if description is None and "description" in form:
        description = ""
    avatar_bytes = (
        await _read_validated_avatar(avatar, settings=avatar_settings)
        if avatar is not None
        else None
    )

    profile = await service.edit_my_profile(
        user_id,
        name=name,
        description=description,
        avatar_bytes=avatar_bytes,
    )
    return _to_response(profile)


async def _read_validated_avatar(avatar: UploadFile, *, settings: CloudinarySettings) -> bytes:
    """Read the upload while enforcing the configured format and size limits."""
    if avatar.content_type not in settings.allowed_avatar_content_types:
        raise ProfileValidationError("Invalid image format; only JPG, WebP and PNG are allowed.")

    max_bytes = settings.max_avatar_size_bytes
    chunks: list[bytes] = []
    total = 0
    while chunk := await avatar.read(64 * 1024):
        total += len(chunk)
        if total > max_bytes:
            raise ProfileValidationError(
                f"The image is too large; the maximum allowed size is {max_bytes} bytes "
                f"({max_bytes // (1024 * 1024)} MB)."
            )
        chunks.append(chunk)

    content = b"".join(chunks)
    await validate_avatar(content, avatar.content_type)
    return content


async def profile_not_found_handler(_request: Request, _exc: ProfileNotFoundError) -> JSONResponse:
    """Translate a missing profile into a 404 instead of an unhandled 500."""
    return JSONResponse(
        status_code=status.HTTP_404_NOT_FOUND,
        headers={"Cache-Control": "no-store"},
        content={"detail": "Profile not found."},
    )


async def profile_validation_error_handler(
    _request: Request, exc: ProfileValidationError
) -> JSONResponse:
    """Translate invalid profile input into a 422 with the specific reason."""
    return JSONResponse(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        headers={"Cache-Control": "no-store"},
        content={"detail": str(exc)},
    )


async def avatar_upload_error_handler(_request: Request, _exc: AvatarUploadError) -> JSONResponse:
    """Translate a storage-provider failure into a 502, not a leaked 500."""
    return JSONResponse(
        status_code=status.HTTP_502_BAD_GATEWAY,
        headers={"Cache-Control": "no-store"},
        content={"detail": "Could not upload the image to the storage provider."},
    )
