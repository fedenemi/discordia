"""Expose only account existence to authenticated internal service callers.

Communications needs to reject unknown recipients before creating durable private
history. This is an indexed boolean lookup, not profile disclosure, session
validation or a contact/block decision. A suspended account still exists.
"""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel, ConfigDict
from sqlalchemy import exists, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import get_session
from app.modules.identity.models import User

router = APIRouter(prefix="/internal/v1", tags=["internal account directory"])


class AccountExistenceRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    user_id: UUID


class AccountExistenceResponse(BaseModel):
    exists: bool


async def account_exists(session: AsyncSession, user_id: UUID) -> bool:
    """Select only existence using the Users-owned primary key and request session."""
    return bool(await session.scalar(select(exists().where(User.id == user_id))))


@router.post("/account-existence", response_model=AccountExistenceResponse)
async def account_existence(
    body: AccountExistenceRequest,
    session: Annotated[AsyncSession, Depends(get_session)],
    response: Response,
) -> AccountExistenceResponse:
    """Return a service-only boolean without account attributes or contact authority."""
    response.headers["Cache-Control"] = "no-store"
    return AccountExistenceResponse(exists=await account_exists(session, body.user_id))
