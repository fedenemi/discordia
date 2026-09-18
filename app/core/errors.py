"""Global exception handlers for domain and business exceptions."""

from fastapi import Request, status
from fastapi.responses import JSONResponse

from app.modules.messages.exceptions import (
    ChannelStreamFencedError,
    MessageValidationError,
)


async def channel_stream_fenced_handler(
    _request: Request,
    _exc: ChannelStreamFencedError,
) -> JSONResponse:
    """Return 404 when a channel stream is fenced or deleted."""
    return JSONResponse(
        status_code=status.HTTP_404_NOT_FOUND,
        content={"detail": "Channel not found or deleted"},
    )


async def message_validation_handler(
    _request: Request,
    exc: MessageValidationError,
) -> JSONResponse:
    """Return 422 when message domain validation fails."""
    return JSONResponse(
        status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
        content={"detail": str(exc)},
    )
