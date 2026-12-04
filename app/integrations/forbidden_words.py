"""Read and validate the Servers-owned forbidden-word snapshot over HTTP."""

import unicodedata
from uuid import UUID

import httpx

from app.core.config import ResilienceSettings, ServersSettings
from app.core.request_context import request_id_headers
from app.integrations.resilience import DependencyReads
from app.modules.messages.forbidden_words import MessageFilterUnavailable, normalize


class HttpForbiddenWordsProvider:
    """Borrow the lifespan client and existing credential; never cache a snapshot.

    A malformed response or any non-success status fails closed. The response is
    untrusted even on success; accepting a partial list would silently permit text.

    The GET is idempotent, so it runs through the shared Servers
    ``DependencyReads`` policy: only connection errors, timeouts and HTTP
    502/503/504 are retried, within a bounded budget, and an open circuit rejects
    the read. Both end as ``MessageFilterUnavailable``, which blocks the write.
    """

    def __init__(
        self,
        settings: ServersSettings,
        client: httpx.AsyncClient,
        reads: DependencyReads | None = None,
    ) -> None:
        self._settings = settings
        self._client = client
        self._reads = reads or DependencyReads(
            "servers", ResilienceSettings(), settings.timeout_seconds
        )

    async def get_words(self, server_id: UUID) -> list[str]:
        """Fetch a bounded, canonical snapshot for exactly the requested server."""
        if not self._settings.base_url:
            raise MessageFilterUnavailable("Message filter unavailable")
        headers = request_id_headers()
        if self._settings.service_credential:
            headers[self._settings.service_auth_header] = self._settings.service_credential
        url = (
            f"{self._settings.base_url.rstrip('/')}/internal/v1/servers/{server_id}/forbidden-words"
        )
        try:
            response = await self._reads.run(
                lambda: self._client.get(
                    url, headers=headers, timeout=self._settings.timeout_seconds
                )
            )
            response.raise_for_status()
            body = response.json()
            if not isinstance(body, dict) or set(body) != {
                "server_id",
                "words",
                "forbidden_words_version",
            }:
                raise ValueError("invalid response")
            version, words = body["forbidden_words_version"], body["words"]
            if (
                body["server_id"] != str(server_id)
                or not isinstance(version, str)
                or not version.isascii()
                or not version.isdecimal()
                or version.startswith("0")
                or int(version) > 2**63 - 1
                or not isinstance(words, list)
                or len(words) > 500
            ):
                raise ValueError("invalid response")
            if any(
                not isinstance(word, str)
                or not word
                or len(word) > 64
                or normalize(word) != word
                or unicodedata.category(word[0])[0] == "M"
                or any(unicodedata.category(char)[0] not in "LNM" for char in word)
                for word in words
            ) or words != sorted(set(words)):
                raise ValueError("invalid words")
            return words
        except (httpx.HTTPError, ValueError, TypeError, KeyError) as exc:
            raise MessageFilterUnavailable("Message filter unavailable") from exc
