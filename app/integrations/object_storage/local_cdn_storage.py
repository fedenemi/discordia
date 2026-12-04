"""Upload immutable development avatars to Infra's local image origin.

The profile service still owns the database reference. This adapter only writes
an object and returns a browser URL after the local server confirms persistence;
failed profile commits may therefore leave unreferenced objects, as with Cloudinary.
"""

import logging
from functools import partial
from http.client import HTTPConnection, HTTPException
from uuid import UUID, uuid4

import anyio

from app.core.config import CloudinarySettings, LocalCdnSettings
from app.integrations.object_storage.ports import AvatarUploadError, UploadedAvatar

logger = logging.getLogger(__name__)


class LocalCdnAvatarStorage:
    """Use a private upload URL and a separate loopback URL for browser delivery."""

    def __init__(self, settings: LocalCdnSettings, image_policy: CloudinarySettings) -> None:
        if not settings.configured:
            raise ValueError("Local CDN is not configured")
        self._settings = settings
        self._timeout = image_policy.upload_timeout_seconds
        self._limiter = anyio.CapacityLimiter(image_policy.upload_concurrency)

    async def upload(self, file_bytes: bytes, user_id: UUID) -> UploadedAvatar:
        """Confirm one immutable write before allowing the profile URL to change.

        The private credential stays in an HTTP header and is never included in
        the persisted URL. Network errors become safe provider failures; there is
        no retry because an ambiguous write may already have created an object.
        """
        suffix, content_type = _image_type(file_bytes)
        name = f"user-{user_id}-{uuid4()}.{suffix}"
        request = partial(self._post, name, content_type, file_bytes)
        try:
            await anyio.to_thread.run_sync(request, limiter=self._limiter)
        except (OSError, HTTPException) as error:
            logger.warning(
                "Local CDN avatar upload failed",
                extra={"user_id": user_id, "failure_type": type(error).__name__},
            )
            raise AvatarUploadError("Avatar storage failed.") from None
        logger.debug("Local CDN avatar upload stored", extra={"user_id": user_id})
        return UploadedAvatar(url=f"{str(self._settings.public_url).rstrip('/')}/avatars/{name}")

    def _post(self, name: str, content_type: str, file_bytes: bytes) -> None:
        """Close the per-upload connection after the bounded local HTTP exchange."""
        upload_url = self._settings.upload_url
        assert upload_url is not None
        connection = HTTPConnection(upload_url.host, upload_url.port or 80, timeout=self._timeout)
        try:
            connection.request(
                "POST",
                f"/upload/{name}",
                body=file_bytes,
                headers={
                    "Content-Type": content_type,
                    "X-Discordia-Cdn-Authorization": (
                        self._settings.upload_credential.get_secret_value()
                    ),
                },
            )
            response = connection.getresponse()
            response.read(1)
            if response.status != 201:
                raise AvatarUploadError("Avatar storage failed.")
        finally:
            connection.close()


def _image_type(content: bytes) -> tuple[str, str]:
    """Retain the decoded image's delivery type after the router validates it."""
    if content.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png", "image/png"
    if content.startswith(b"\xff\xd8\xff"):
        return "jpg", "image/jpeg"
    if content.startswith(b"RIFF") and content[8:12] == b"WEBP":
        return "webp", "image/webp"
    raise AvatarUploadError("Avatar storage rejected the image.")
