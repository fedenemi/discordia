"""Contract the profile module depends on to store avatar images.

Kept separate from any concrete provider so ``ProfileService`` can be tested with
a fake and so swapping Cloudinary for another object-storage provider later stays
a change confined to ``app/integrations``.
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
    """Store one avatar image per user, replacing any previous one."""

    async def upload(self, file_bytes: bytes, user_id: UUID) -> UploadedAvatar:
        """Upload ``file_bytes`` as the avatar for ``user_id``."""
        ...
