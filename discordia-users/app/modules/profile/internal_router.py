"""Service-only snapshots for Communications reconciliation."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel, ConfigDict, Field

from app.modules.profile.router import get_profile_service
from app.modules.profile.service import ProfileService

router = APIRouter(prefix="/internal/v1", tags=["internal activity preferences"])


class ActivityPreferencesRequest(BaseModel):
    """Bound the number of requested IDs before deduplication."""

    model_config = ConfigDict(extra="forbid")
    user_ids: list[UUID] = Field(min_length=1, max_length=50)


class ActivityPreferenceResponse(BaseModel):
    user_id: UUID
    activity_preference: str
    activity_preference_version: str


@router.post("/activity-preferences")
async def activity_preferences(
    body: ActivityPreferencesRequest,
    response: Response,
    service: Annotated[ProfileService, Depends(get_profile_service)],
) -> list[ActivityPreferenceResponse]:
    """Return only existing profiles; the service credential protects manual choices."""
    response.headers["Cache-Control"] = "no-store"
    rows = await service.get_activity_preferences(body.user_ids)
    return [
        ActivityPreferenceResponse(
            user_id=user_id, activity_preference=value, activity_preference_version=str(version)
        )
        for user_id, value, version in rows
    ]
