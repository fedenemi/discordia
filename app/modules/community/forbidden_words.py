"""Define the wire contract for the server forbidden words list."""

import unicodedata
from typing import Annotated
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictStr, field_validator

from app.modules.community.member_read_schemas import MemberReadVersion


class ForbiddenWordsRequest(BaseModel):
    """Accept a bounded complete replacement and its previously observed revision."""

    model_config = ConfigDict(extra="forbid")
    words: Annotated[list[StrictStr], Field(max_length=500)]
    forbidden_words_version: MemberReadVersion

    @field_validator("words")
    @classmethod
    def normalize_words(cls, words: list[str]) -> list[str]:
        """Canonicalize case and Unicode while retaining accents and rejecting phrases."""
        normalized = set()
        for raw in words:
            if len(raw) > 128 or any(unicodedata.category(c).startswith("C") for c in raw):
                raise ValueError("Word too long")
            word = unicodedata.normalize(
                "NFC", unicodedata.normalize("NFC", raw.strip()).casefold()
            )
            if (
                not word
                or len(word) > 64
                or not all(unicodedata.category(c)[0] in "LNM" for c in word)
                or unicodedata.category(word[0])[0] == "M"
            ):
                raise ValueError("Invalid word")
            normalized.add(word)
        return sorted(normalized)


class ForbiddenWordsResponse(BaseModel):
    server_id: UUID
    words: list[str]
    forbidden_words_version: MemberReadVersion
