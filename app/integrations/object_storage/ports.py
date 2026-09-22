"""Contract the profile module depends on to store avatar images.

The application depends on the external storage capability while adapters own
provider credentials, network deadlines, and the immutable object lifecycle.
"""

from dataclasses import dataclass
from typing import Protocol
from uuid import UUID


@dataclass(frozen=True)
class UploadedAvatar:
    """The public URL a caller can persist and show immediately."""

    url: str


class AvatarUploadError(Exception):
    """The storage provider rejected or failed the upload."""


class AvatarStorage(Protocol):
    """Store an immutable image; the profile transaction chooses its current reference."""

    async def upload(self, file_bytes: bytes, user_id: UUID) -> UploadedAvatar:
        """Upload ``file_bytes`` as the avatar for ``user_id``."""
        ...
