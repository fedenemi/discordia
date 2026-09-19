"""Cloudinary adapter for avatar storage.

Cloudinary's Python client performs synchronous network I/O. Uploads run in a
worker thread so they do not block the event loop shared by other requests —
the same pattern ``LoginService`` uses to keep Argon2 verification off the loop.
"""

import asyncio
from uuid import UUID

import cloudinary
import cloudinary.uploader

from app.core.config import CloudinarySettings
from app.integrations.object_storage.ports import AvatarStorage, AvatarUploadError, UploadedAvatar


class CloudinaryAvatarStorage(AvatarStorage):
    """Upload avatar images through Cloudinary.

    Each user's avatar is stored under a deterministic ``public_id`` with
    ``overwrite=True``: uploading a new avatar replaces the previous file at the
    provider without the application tracking or deleting an old reference.
    """

    def __init__(self, settings: CloudinarySettings) -> None:
        """Configure the shared Cloudinary SDK client for this process."""
        self._settings = settings
        cloudinary.config(
            cloud_name=settings.cloud_name,
            api_key=settings.api_key,
            api_secret=settings.api_secret.get_secret_value(),
            secure=True,
        )

    async def upload(self, file_bytes: bytes, user_id: UUID) -> UploadedAvatar:
        """Upload ``file_bytes`` as ``user_id``'s avatar, replacing any previous one."""
        try:
            result = await asyncio.to_thread(
                cloudinary.uploader.upload,
                file_bytes,
                folder=self._settings.avatars_folder,
                public_id=f"user-{user_id}",
                overwrite=True,
                resource_type="image",
            )
        except Exception as exc:  # the SDK does not expose a stable exception hierarchy
            raise AvatarUploadError(str(exc)) from exc

        return UploadedAvatar(url=result["secure_url"])
