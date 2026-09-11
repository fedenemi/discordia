"""Replace framework error detail that could reflect submitted credentials."""

from fastapi import Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel


class InvalidRequestErrorResponse(BaseModel):
    """Provide one stable malformed-input shape without field values or internals."""

    code: str = "invalid_request"
    message: str = "Request body is invalid."


async def invalid_request_handler(
    _request: Request,
    _exception: RequestValidationError,
) -> JSONResponse:
    """Discard FastAPI validation details because they may contain password input."""
    error = InvalidRequestErrorResponse()
    return JSONResponse(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        content=error.model_dump(),
        headers={"Cache-Control": "no-store"},
    )
