"""HTTP routes for the authenticated user's profile."""

from functools import lru_cache
from pathlib import Path
from typing import Annotated
from uuid import UUID

import jwt
from cryptography.hazmat.primitives.asymmetric.rsa import RSAPrivateKey, RSAPublicKey
from cryptography.hazmat.primitives.serialization import load_pem_private_key
from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile, status
from fastapi.responses import JSONResponse

from app.core.config import CloudinarySettings, Settings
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


def get_settings(request: Request) -> Settings:
    """Return the startup-wired settings."""
    return request.app.state.settings


@lru_cache(maxsize=4)
def _load_verification_key(private_key_path: str) -> RSAPublicKey:
    """Derive the public key from the private key so this module can verify
    tokens on its own, without depending on a running Gateway.

    Cached because parsing PEM key material on every request would be wasteful;
    the key never changes while the process is running.
    """
    private_key = load_pem_private_key(Path(private_key_path).read_bytes(), password=None)
    if not isinstance(private_key, RSAPrivateKey):
        raise ValueError("access-token signing key must be an RSA private key")
    return private_key.public_key()


def get_authenticated_user_id(
    request: Request,
    settings: Annotated[Settings, Depends(get_settings)],
) -> UUID:
    """Verify the caller's access token directly and return its subject.

    This intentionally bypasses the Gateway-trusted-header contract the rest
    of the identity module expects (see docs/architecture.md): the profile
    module can verify a Users-issued RS256 token by itself, since Users already
    holds the signing key pair. This makes profile endpoints testable in
    isolation, with no Gateway, middleware, or extra process required.
    """
    authorization = request.headers.get("Authorization", "")
    if not authorization.startswith("Bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required.",
        )

    token = authorization.removeprefix("Bearer ")
    public_key = _load_verification_key(str(settings.auth.private_key_path))

    try:
        claims = jwt.decode(
            token,
            public_key,
            algorithms=["RS256"],
            issuer=settings.auth.issuer,
            audience=settings.auth.audience,
        )
    except jwt.InvalidTokenError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required.",
        ) from exc

    return UUID(claims["sub"])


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

    return b"".join(chunks)


async def profile_not_found_handler(_request: Request, _exc: ProfileNotFoundError) -> JSONResponse:
    """Translate a missing profile into a 404 instead of an unhandled 500."""
    return JSONResponse(
        status_code=status.HTTP_404_NOT_FOUND,
        content={"detail": "Profile not found."},
    )


async def profile_validation_error_handler(
    _request: Request, exc: ProfileValidationError
) -> JSONResponse:
    """Translate invalid profile input into a 422 with the specific reason."""
    return JSONResponse(
        status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
        content={"detail": str(exc)},
    )


async def avatar_upload_error_handler(_request: Request, _exc: AvatarUploadError) -> JSONResponse:
    """Translate a storage-provider failure into a 502, not a leaked 500."""
    return JSONResponse(
        status_code=status.HTTP_502_BAD_GATEWAY,
        content={"detail": "Could not upload the image to the storage provider."},
    )
