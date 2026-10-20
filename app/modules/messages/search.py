"""Authorize a server-wide search before persistence and again before disclosure.

Servers owns membership and text visibility. No client cursor, database row, or
cached socket admission grants search access. Persistence receives only the
complete allowed channel scope; this also protects pagination metadata.
"""

import asyncio
from typing import Protocol
from uuid import UUID

from app.integrations.channel_access import ChannelAccessUnavailable, ChannelAccessVerifier
from app.integrations.schemas import ChannelVisibilityResponse
from app.modules.messages.search_schemas import (
    MessageSearchItem,
    MessageSearchQuery,
    MessageSearchResponse,
    SearchPosition,
)


class SearchAccessDenied(Exception):
    """Hide both missing resources and confirmed loss of server access."""


class SearchUnavailable(Exception):
    """Expose only a safe failure when dependency truth cannot be established."""


class MessageSearchReader(Protocol):
    """Persistence boundary for one authorized, bounded, descending search page."""

    async def search(
        self,
        server_id: UUID,
        channel_ids: list[UUID],
        query: MessageSearchQuery,
        position: SearchPosition | None,
    ) -> list[MessageSearchItem]:
        """Return at most limit + 1 current messages; never broaden channel_ids."""
        ...


class MessageSearchService:
    """Keep authorization policy outside HTTP and the MongoDB adapter.

    Fresh complete visibility is required on every page. A second check discards
    results if admission changed during the read; it is not a distributed lease
    against a revocation committed after that final decision. The entire operation
    has a deadline so paged authorization cannot retain request resources forever.
    """

    def __init__(self, reader: MessageSearchReader, verifier: ChannelAccessVerifier) -> None:
        self._reader = reader
        self._verifier = verifier

    async def search(
        self, user_id: UUID, server_id: UUID, query: MessageSearchQuery
    ) -> MessageSearchResponse:
        scope = query.fingerprint(server_id)
        position = SearchPosition.decode(query.cursor, scope) if query.cursor else None
        try:
            async with asyncio.timeout(15):
                admission = await self._visibility(user_id, server_id)
                rows = (
                    await self._reader.search(
                        server_id, admission.text_channel_ids, query, position
                    )
                    if admission.text_channel_ids
                    else []
                )
                current = await self._visibility(user_id, server_id)
                if self._admission_key(current) != self._admission_key(admission):
                    raise SearchUnavailable("Search access changed; retry the request")
        except (ChannelAccessUnavailable, TimeoutError) as exc:
            raise SearchUnavailable("Message search is unavailable") from exc
        items = rows[: query.limit]
        more = len(rows) > query.limit
        cursor = (
            SearchPosition(scope=scope, created_at=items[-1].created_at, id=items[-1].id).encode()
            if more
            else None
        )
        return MessageSearchResponse(items=items, has_more=more, next_cursor=cursor)

    async def _visibility(self, user_id: UUID, server_id: UUID) -> ChannelVisibilityResponse:
        """Require complete visibility for the requested resource, failing closed.

        Production HTTP authorization already validates pages and incarnations.
        This boundary also refuses incomplete or mismatched custom adapters rather
        than accidentally treating their partial channel lists as complete truth.
        """
        page = await self._verifier.get_server_visibility(user_id, server_id)
        if page is None:
            raise SearchAccessDenied("Access denied to server")
        if page.server_id != server_id or page.next_cursor is not None or page.access_version <= 0:
            raise SearchUnavailable("Message search is unavailable")
        return page

    @staticmethod
    def _admission_key(page: ChannelVisibilityResponse) -> tuple[UUID, int, frozenset[UUID]]:
        return page.membership_id, page.access_version, frozenset(page.text_channel_ids)
