"""Authenticated attachment HTTP transport with bounded in-memory request reads.

Raw bytes avoid multipart spooling. The Gateway authenticates identity and this
service applies current resource policy. Every response, including errors, must
be noncacheable; neither provider locations nor upstream failure details escape.
"""

import asyncio
from typing import Annotated
from urllib.parse import quote
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pymongo.errors import PyMongoError

from app.integrations.channel_access import ChannelAccessUnavailable
from app.modules.attachments.repository import AttachmentNotFound
from app.modules.attachments.service import AttachmentService
from app.modules.attachments.storage import StorageUnavailable
from app.modules.messages.attachment_schemas import (
    MAX_ATTACHMENT_BYTES,
    AttachmentReference,
    AttachmentReservation,
)
from app.modules.messages.deps import get_current_user_id
from app.modules.messages.direct_service import DirectError
from app.modules.messages.exceptions import MessageValidationError

router = APIRouter(prefix="/api/v1/messages/attachments", tags=["attachments"])
User = Annotated[UUID, Depends(get_current_user_id)]


def service(request: Request) -> AttachmentService:
    return request.app.state.attachment_service


async def translate(operation):
    """Keep neutral absence and safe validation distinct from provider availability."""
    try:
        return await operation
    except AttachmentNotFound as exc:
        raise HTTPException(404, "Attachment not found") from exc
    except MessageValidationError as exc:
        raise HTTPException(422, str(exc)) from exc
    except (StorageUnavailable, ChannelAccessUnavailable, DirectError, PyMongoError) as exc:
        raise HTTPException(503, "Attachment service unavailable") from exc


@router.post("", response_model=AttachmentReference, status_code=201)
async def reserve(body: AttachmentReservation, user: User, request: Request):
    return await translate(service(request).reserve(user, body))


@router.put("/{identifier}/content", response_model=AttachmentReference)
async def upload(identifier: UUID, user: User, request: Request):
    """Enforce actual size while reading, independently of untrusted Content-Length."""
    data = bytearray()
    try:
        async with asyncio.timeout(55):
            async for chunk in request.stream():
                if len(data) + len(chunk) > MAX_ATTACHMENT_BYTES:
                    raise HTTPException(413, "Attachment exceeds 10 MiB")
                data.extend(chunk)
    except TimeoutError as exc:
        raise HTTPException(408, "Attachment upload timed out") from exc
    return await translate(service(request).upload(user, identifier, bytes(data)))


@router.get("/{identifier}/content")
async def download(identifier: UUID, user: User, request: Request):
    doc, data = await translate(service(request).download(user, identifier))
    filename = quote(doc["filename"], safe="")
    disposition = "attachment" if doc["content_type"] == "application/pdf" else "inline"
    return Response(
        data,
        media_type=doc["content_type"],
        headers={
            "Content-Disposition": f"{disposition}; filename*=UTF-8''{filename}",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.delete("/{identifier}", status_code=204)
async def cancel(identifier: UUID, user: User, request: Request):
    await translate(service(request).repository.cancel(identifier, user))
    return Response(status_code=204)
