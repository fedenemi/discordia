"""Define safe HTTP responses for requests that fail input validation.

FastAPI's normal validation response identifies invalid fields and may repeat part
of the submitted value. Login requests can contain passwords, so this module
replaces that detail with one stable public error. It deliberately records neither
which field failed nor the rejected value.
"""

from fastapi import Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel


class InvalidRequestError(Exception):
    """Reject an ambiguous transport shape without retaining sensitive input."""


class InvalidRequestErrorResponse(BaseModel):
    """Provide one stable malformed-input shape without field values or internals."""

    code: str = "invalid_request"
    message: str = "Request body is invalid."


async def invalid_request_handler(
    _request: Request,
    _exception: RequestValidationError | InvalidRequestError,
) -> JSONResponse:
    """Discard FastAPI validation details because they may contain password input."""
    error = InvalidRequestErrorResponse()
    return JSONResponse(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        content=error.model_dump(),
        headers={"Cache-Control": "no-store"},
    )
