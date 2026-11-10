"""HTTP profile operations keep public and own-only response boundaries distinct.

Gateway authenticates each observer. The new explicit-target read delegates
active-account admission and returns only public fields, while existing own
editing and bounded identity summaries retain their separate DTOs and policy.
"""

from typing import Annotated
from uuid import UUID

from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    Request,
    Response,
    UploadFile,
    status,
)
from fastapi.responses import JSONResponse

from app.core.config import CloudinarySettings
from app.core.gateway_auth import get_authenticated_user_id
from app.integrations.object_storage.ports import AvatarUploadError
from app.modules.profile.contracts import ProfileReadUnavailableError
from app.modules.profile.images import validate_avatar
from app.modules.profile.repository import ProfileRecord
from app.modules.profile.schemas import (
    ProfileNameResponse,
    ProfileNamesRequest,
    ProfileResponse,
    PublicProfileResponse,
)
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


def _to_response(profile: ProfileRecord) -> ProfileResponse:
    return ProfileResponse(
        name=profile.name,
        custom_status=profile.custom_status,
        avatar=profile.avatar,
        description=profile.description,
        registered_at=profile.registered_at,
        activity_preference=profile.activity_preference,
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
    Names, custom statuses and avatar references are visible across accounts, even without shared
    membership. This route does not reveal presence or grant channel access.
    Unknown IDs are omitted and responses are not cached. The nullable avatar is
    additive: existing clients may continue consuming only user_id and name.
    """
    response.headers["Cache-Control"] = "no-store"
    names = await service.get_profile_names(body.user_ids)
    return [
        ProfileNameResponse(
            user_id=target_id,
            name=profile.name,
            avatar=profile.avatar,
            custom_status=profile.custom_status,
        )
        for target_id, profile in names.items()
    ]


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


@router.get("/{target_user_id}/profile", response_model=PublicProfileResponse)
async def get_public_profile(
    target_user_id: UUID,
    response: Response,
    _actor: Annotated[UUID, Depends(get_authenticated_user_id)],
    service: Annotated[ProfileService, Depends(get_profile_service)],
) -> PublicProfileResponse | JSONResponse:
    """Any current Gateway-authenticated account may read this minimal public view.

    Account availability remains Users policy; effective state and common servers
    belong to their existing owners. Never accept another viewer or infer absence
    from an uncertain projection. All responses are private to this read.
    """
    response.headers["Cache-Control"] = "no-store"
    try:
        profile = await service.get_public_profile(target_user_id)
    except ProfileReadUnavailableError:
        return JSONResponse(
            status_code=503,
            headers={"Cache-Control": "no-store"},
            content={"detail": "Could not read the public profile."},
        )
    return PublicProfileResponse(
        user_id=profile.user_id,
        name=profile.name,
        avatar=profile.avatar,
        description=profile.description,
    )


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
    custom_status: Annotated[str | None, Form()] = None,
    avatar: Annotated[UploadFile | None, File()] = None,
    activity_preference: Annotated[str | None, Form()] = None,
) -> ProfileResponse:
    """Keep omitted fields unchanged while retaining explicitly empty form values.

    FastAPI maps empty optional form strings to None. Read presence from the
    cached parsed form so an empty name is rejected and empty bio/status clears it.
    Image decoding checks the actual bytes before any external or database write.
    """
    response.headers["Cache-Control"] = "no-store"
    form = await request.form()
    if name is None and "name" in form:
        name = ""
    if description is None and "description" in form:
        description = ""
    if custom_status is None and "custom_status" in form:
        custom_status = ""
    if activity_preference is None and "activity_preference" in form:
        activity_preference = ""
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
        custom_status=custom_status,
        activity_preference=activity_preference,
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
