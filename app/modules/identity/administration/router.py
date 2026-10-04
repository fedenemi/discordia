"""Expose account discovery through Gateway-authenticated, non-cacheable HTTP.

The existing ingress middleware authenticates Gateway on public deployments.
This transport validates its identity headers; the application service authorizes
staff before any account lookup. Expected errors never echo query or account data.
"""

from typing import Annotated

from fastapi import APIRouter, Header, HTTPException, Request

from app.core.gateway_auth import get_authenticated_user_id
from app.modules.identity.administration.service import (
    AdministrativeActor,
)

router = APIRouter(prefix="/api/v1/users", tags=["administration"])


def get_administrative_actor(
    request: Request,
    staff_header: Annotated[str | None, Header(alias="X-Discordia-Is-Staff")] = None,
) -> AdministrativeActor:
    """Accept one canonical staff boolean after the existing Gateway ingress check.

    Gateway strips client values and replaces them with current Users-confirmed
    identity. Missing, duplicate, or permissively truthy headers fail closed. Local
    runtimes without ingress credentials require network isolation, as profiles do.
    """
    user_id = get_authenticated_user_id(request)
    values = request.headers.getlist("X-Discordia-Is-Staff")
    if len(values) != 1 or staff_header not in {"true", "false"}:
        raise HTTPException(
            status_code=401,
            detail="Invalid staff identity",
            headers={"Cache-Control": "no-store"},
        )
    return AdministrativeActor(user_id=user_id, is_staff=staff_header == "true")
