"""Translate framework validation failures into safe public error responses."""

from fastapi import Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel


class InvalidRequestErrorResponse(BaseModel):
    """Reject malformed input without reflecting sensitive submitted values."""

    code: str = "invalid_request"
    message: str = "Request body is invalid."


async def invalid_request_handler(
    _request: Request,
    _exception: RequestValidationError,
) -> JSONResponse:
    """Discard validation details that can contain submitted credentials."""
    error = InvalidRequestErrorResponse()
    return JSONResponse(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        content=error.model_dump(),
        headers={"Cache-Control": "no-store"},
    )
