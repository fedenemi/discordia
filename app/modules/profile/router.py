"""HTTP routes for the authenticated user's profile."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Request, status

from app.modules.profile.schemas import ProfileResponse
from app.modules.profile.service import ProfileService


router = APIRouter(
    prefix="/api/v1/users",
    tags=["profiles"],
)


def get_profile_service(request: Request) -> ProfileService:
    """Return the startup-wired profile service."""
    return request.app.state.profile_service


def get_authenticated_user_id(request: Request) -> UUID:
    """Return the user identity established by the authentication layer."""
    user_id = getattr(request.state, "user_id", None)

    if user_id is None:
        raise RuntimeError("Authenticated user identity is not available")

    return user_id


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

    return ProfileResponse(
        name=profile.name,
        avatar=profile.avatar,
        description=profile.description,
        registered_at=profile.registered_at,
    )