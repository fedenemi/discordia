"""Apply Servers-owned forbidden words to channel message text.

The list is a per-operation snapshot, not a lease. Matching never changes the
original content, and the caller must not persist when the provider is unavailable.
"""

import unicodedata
from typing import Protocol
from uuid import UUID


def normalize(text: str) -> str:
    """Use the same case and canonical equivalence as the Servers contract."""
    return unicodedata.normalize("NFC", unicodedata.normalize("NFC", text).casefold())


def contains_forbidden_word(text: str, words: list[str]) -> bool:
    """Match complete Unicode letter, number and mark runs, preserving accents."""
    forbidden = set(words)
    token = ""
    for char in normalize(text):
        if unicodedata.category(char)[0] in "LNM":
            token += char
        else:
            if token in forbidden:
                return True
            token = ""
    return token in forbidden


class ForbiddenWordsProvider(Protocol):
    """Read the authoritative list without caching or retrying upstream failures."""

    async def get_words(self, server_id: UUID) -> list[str]: ...


class ForbiddenWordError(Exception):
    """Reject content without revealing the matching word to the client."""


class MessageFilterUnavailable(Exception):
    """Fail closed when the current list or its upstream authorization is unavailable."""
