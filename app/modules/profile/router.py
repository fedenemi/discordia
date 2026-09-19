"""HTTP routes for the authenticated user's profile."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, File, Form, Request, UploadFile, status
from fastapi.responses import JSONResponse

from app.core.config import CloudinarySettings
from app.integrations.object_storage.ports import AvatarUploadError
from app.modules.profile.repository import ProfileRecord
from app.modules.profile.schemas import ProfileResponse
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
    """Return the user identity established by the authentication layer."""
    user_id = getattr(request.state, "user_id", None)

    if user_id is None:
        raise RuntimeError("Authenticated user identity is not available")

    return user_id


def _to_response(profile: ProfileRecord) -> ProfileResponse:
    return ProfileResponse(
        name=profile.name,
        avatar=profile.avatar,
        description=profile.description,
        registered_at=profile.registered_at,
    )


@router.get(
    "/me/profile",
    status_code=status.HTTP_200_OK,
)
async def get_my_profile(
    user_id: Annotated[UUID, Depends(get_authenticated_user_id)],
    service: Annotated[ProfileService, Depends(get_profile_service)],
) -> ProfileResponse:
    """Return the authenticated user's own profile."""
    profile = await service.get_my_profile(user_id)
    return _to_response(profile)


@router.patch(
    "/me/profile",
    status_code=status.HTTP_200_OK,
)
async def edit_my_profile(
    user_id: Annotated[UUID, Depends(get_authenticated_user_id)],
    service: Annotated[ProfileService, Depends(get_profile_service)],
    avatar_settings: Annotated[CloudinarySettings, Depends(get_avatar_settings)],
    name: Annotated[str | None, Form()] = None,
    description: Annotated[str | None, Form()] = None,
    avatar: Annotated[UploadFile | None, File()] = None,
) -> ProfileResponse:
    """Edit the authenticated user's name, description, and/or avatar.

    Content-type and size are validated here, at the transport boundary, where
    the declared MIME type and stream length are known — not inside the
    service, which only receives raw bytes once this check has passed.
    """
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
        raise ProfileValidationError("Formato de imagen no soportado. Usá JPEG, PNG o WebP.")

    max_bytes = settings.max_avatar_size_bytes
    chunks: list[bytes] = []
    total = 0
    while chunk := await avatar.read(64 * 1024):
        total += len(chunk)
        if total > max_bytes:
            raise ProfileValidationError(
                f"La imagen supera el tamaño máximo permitido "
                f"({max_bytes // (1024 * 1024)} MB)."
            )
        chunks.append(chunk)

    return b"".join(chunks)


def profile_not_found_handler(_request: Request, _exc: ProfileNotFoundError) -> JSONResponse:
    """Translate a missing profile into a 404 instead of an unhandled 500."""
    return JSONResponse(
        status_code=status.HTTP_404_NOT_FOUND,
        content={"detail": "Profile not found."},
    )


def profile_validation_error_handler(
    _request: Request, exc: ProfileValidationError
) -> JSONResponse:
    """Translate invalid profile input into a 422 with the specific reason."""
    return JSONResponse(
        status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
        content={"detail": str(exc)},
    )


def avatar_upload_error_handler(_request: Request, _exc: AvatarUploadError) -> JSONResponse:
    """Translate a storage-provider failure into a 502, not a leaked 500."""
    return JSONResponse(
        status_code=status.HTTP_502_BAD_GATEWAY,
        content={"detail": "Could not upload the image to the storage provider."},
    )