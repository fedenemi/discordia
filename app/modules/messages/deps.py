"""FastAPI dependencies for the messages module."""

from uuid import UUID

from fastapi import Header, HTTPException, status
from starlette.requests import HTTPConnection

from app.modules.messages.repository import MessageRepository
from app.modules.messages.service import MessageService


async def get_current_user_id(
    x_discordia_user_id: str | None = Header(
        default=None,
        alias="X-Discordia-User-Id",
        description="Authenticated user UUID set by the API gateway (DIS-98/DIS-99 contract).",
    ),
) -> UUID:
    """Extract and validate the trusted user identity from the gateway header.

    The API gateway is responsible for authenticating the user and setting the
    ``X-Discordia-User-Id`` header. Backend services trust this value without
    re-validating the JWT.
    """
    if not x_discordia_user_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid user identity",
        )

    try:
        return UUID(x_discordia_user_id)
    except (ValueError, AttributeError, TypeError):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid user identity",
        ) from None


async def get_message_service(conn: HTTPConnection) -> MessageService:
    """Provide a MessageService instance wired with application state MongoDB resources."""
    repository = MessageRepository(
        database=conn.app.state.mongo_database,
        client=conn.app.state.mongo_client,
    )
    return MessageService(repository=repository)
