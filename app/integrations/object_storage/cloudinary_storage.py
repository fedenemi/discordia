"""Store immutable avatar uploads with bounded Cloudinary network work.

Credentials are passed per request rather than written to the SDK's global
configuration. Unique object IDs keep concurrent uploads and failed database
commits from overwriting the avatar currently referenced by a profile.
"""

import logging
from functools import partial
from urllib.parse import urlsplit
from uuid import UUID, uuid4

import anyio
import cloudinary.uploader
from cloudinary.exceptions import Error

from app.core.config import CloudinarySettings
from app.integrations.object_storage.ports import AvatarUploadError, UploadedAvatar

logger = logging.getLogger(__name__)


class CloudinaryAvatarStorage:
    """Publish immutable images; database persistence owns which URL is current.

    Old and unreferenced assets are retained. Removing them safely requires a
    separate retention policy; attempting to undo an upload must never delete
    an asset another successful profile transaction may reference.
    """

    def __init__(self, settings: CloudinarySettings) -> None:
        self._settings = settings
        self._configured = settings.configured
        self._limiter = anyio.CapacityLimiter(settings.upload_concurrency)

    async def upload(self, file_bytes: bytes, user_id: UUID) -> UploadedAvatar:
        """Bound worker concurrency and socket timeout without automatic retries.

        Cancellation waits for the SDK worker to finish, retaining its capacity
        slot. A failed/ambiguous request can leave an orphan, but never overwrites
        an existing image. Provider details are not included in the public error,
        and the log records only the failure class: a Cloudinary error message can
        repeat request parameters.
        """
        if not self._configured:
            raise AvatarUploadError("Avatar storage is unavailable.")
        settings = self._settings
        upload = partial(
            cloudinary.uploader.upload,
            file_bytes,
            cloud_name=settings.cloud_name,
            api_key=settings.api_key,
            api_secret=settings.api_secret.get_secret_value(),
            secure=True,
            folder=settings.avatars_folder,
            public_id=f"user-{user_id}-{uuid4()}",
            overwrite=False,
            resource_type="image",
            allowed_formats=["jpg", "png", "webp"],
            timeout=settings.upload_timeout_seconds,
        )
        try:
            result = await anyio.to_thread.run_sync(upload, limiter=self._limiter)
        except Error as error:
            logger.warning(
                "Cloudinary avatar upload failed",
                extra={"user_id": user_id, "failure_type": type(error).__name__},
            )
            raise AvatarUploadError("Avatar storage failed.") from None
        url = result.get("secure_url") if isinstance(result, dict) else None
        if not isinstance(url, str) or not self._valid_url(url):
            logger.warning(
                "Cloudinary avatar upload failed",
                extra={"user_id": user_id, "failure_type": "invalid_image_reference"},
            )
            raise AvatarUploadError("Avatar storage returned an invalid image reference.")
        logger.debug("Cloudinary avatar upload stored", extra={"user_id": user_id})
        return UploadedAvatar(url=url)

    def _valid_url(self, url: str) -> bool:
        """Persist only credential-free HTTPS URLs in this account's delivery path."""
        try:
            parsed = urlsplit(url)
            return (
                parsed.scheme == "https"
                and parsed.netloc == "res.cloudinary.com"
                and parsed.path.startswith(f"/{self._settings.cloud_name}/image/upload/")
                and not parsed.query
                and not parsed.fragment
                and len(url) <= 2048
            )
        except ValueError:
            return False
