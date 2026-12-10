"""Store immutable server icons through Cloudinary with bounded network work."""

import asyncio
import logging
from functools import partial
from io import BytesIO
from urllib.parse import urlsplit
from uuid import uuid4

from cloudinary import uploader

from app.core.config import CloudinarySettings
from app.integrations.object_storage.bounded_thread import run_bounded_thread
from app.integrations.object_storage.ports import (
    ServerIconStorageError,
    ValidatedServerIcon,
)

logger = logging.getLogger(__name__)


class NamedBytesIO(BytesIO):
    """Give the Cloudinary SDK a filename while retaining in-memory bytes."""

    def __init__(self, content: bytes, name: str) -> None:
        super().__init__(content)
        self.name = name


class CloudinaryServerIconStorage:
    """Publish unique icons with request-scoped credentials and bounded SDK work.

    The SDK receives credentials as call arguments rather than global configuration.
    Its timeout and the worker slot bound provider work, while unique IDs and
    ``overwrite=False`` avoid replacing an existing object after an ambiguous call.
    """

    def __init__(self, settings: CloudinarySettings) -> None:
        self._cloud_name = settings.cloud_name
        self._api_key = settings.api_key.get_secret_value()
        self._api_secret = settings.api_secret.get_secret_value()
        self._slots = asyncio.Semaphore(2)

    async def upload(self, icon: ValidatedServerIcon) -> str:
        """Upload one icon while retaining its source until the SDK thread returns.

        Cancelling the request does not stop a running SDK thread. Its semaphore
        slot remains occupied and the in-memory source stays open until the worker
        exits. A provider timeout or lost response can still leave an unreferenced
        object; there are no retries, and unique IDs with ``overwrite=False`` prevent
        that object from replacing a stored icon.
        """
        public_id = uuid4().hex
        source = NamedBytesIO(icon.content, f"server-icon.{icon.extension}")
        upload = partial(
            uploader.upload,
            source,
            cloud_name=self._cloud_name,
            api_key=self._api_key,
            api_secret=self._api_secret,
            secure=True,
            folder="server-icons",
            public_id=public_id,
            overwrite=False,
            resource_type="image",
            allowed_formats=["jpg", "png", "webp", "gif"],
            timeout=2,
        )
        try:
            result = await run_bounded_thread(
                self._slots,
                upload,
                on_done=source.close,
            )
        except Exception as error:
            raise ServerIconStorageError("Cloudinary icon upload failed") from error
        secure_url = result.get("secure_url") if isinstance(result, dict) else None
        if not isinstance(secure_url, str) or not self._is_safe_url(secure_url):
            raise ServerIconStorageError("Cloudinary returned an unsafe image URL")
        logger.debug("Image stored provider=cloudinary bytes=%s", len(icon.content))
        return secure_url

    def _is_safe_url(self, value: str) -> bool:
        """Accept only this Cloudinary account's credential-free HTTPS URLs."""
        try:
            parsed = urlsplit(value)
            segments = parsed.path.split("/")
            if (
                len(value) > 2048
                or parsed.scheme != "https"
                or parsed.netloc != "res.cloudinary.com"
                or parsed.username is not None
                or parsed.password is not None
                or parsed.query
                or parsed.fragment
                or segments[1:4] != [self._cloud_name, "image", "upload"]
            ):
                return False
            folder_index = segments.index("server-icons", 4)
            return folder_index + 1 < len(segments) and bool(segments[folder_index + 1])
        except (ValueError, IndexError):
            return False
