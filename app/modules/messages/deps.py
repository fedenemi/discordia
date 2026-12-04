"""FastAPI dependencies for the messages module."""

from typing import Annotated
from uuid import UUID

from fastapi import Depends, Header, HTTPException, status
from starlette.requests import HTTPConnection

from app.integrations.channel_access import ChannelAccessVerifier, get_channel_access_verifier
from app.integrations.channel_mentions import HttpChannelMentionDecisionsProvider
from app.integrations.forbidden_words import HttpForbiddenWordsProvider
from app.modules.messages.repository import MessageRepository
from app.modules.messages.search import MessageSearchService
from app.modules.messages.search_repository import MongoMessageSearchReader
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
    """Provide a MessageService instance wired with application state MongoDB resources.

    The Servers providers are built per request but borrow the process-wide read
    policy, so their failures and the access verifier's count on one breaker.
    """
    repository = MessageRepository(
        database=conn.app.state.mongo_database,
        client=conn.app.state.mongo_client,
    )
    forbidden_provider = HttpForbiddenWordsProvider(
        conn.app.state.settings.servers,
        conn.app.state.http_client,
        conn.app.state.servers_reads,
    )
    mentions_provider = HttpChannelMentionDecisionsProvider(
        conn.app.state.settings.servers,
        conn.app.state.http_client,
        conn.app.state.servers_reads,
    )
    return MessageService(
        repository=repository,
        forbidden_words=forbidden_provider,
        mentions_provider=mentions_provider,
    )


async def get_message_search_service(
    conn: HTTPConnection,
    verifier: Annotated[ChannelAccessVerifier, Depends(get_channel_access_verifier)],
) -> MessageSearchService:
    """Compose current Servers authority with request-local MongoDB search resources."""
    reader = MongoMessageSearchReader(conn.app.state.mongo_database, conn.app.state.mongo_client)
    return MessageSearchService(reader, verifier)
