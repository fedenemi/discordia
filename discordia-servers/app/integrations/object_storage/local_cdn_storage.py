"""Upload immutable server icons to Infra's authenticated local image origin."""

import asyncio
import logging
from functools import partial
from http.client import HTTPConnection, HTTPException, HTTPSConnection
from urllib.parse import urlsplit
from uuid import uuid4

from app.integrations.object_storage.bounded_thread import run_bounded_thread
from app.integrations.object_storage.ports import (
    ServerIconStorageError,
    ValidatedServerIcon,
)

logger = logging.getLogger(__name__)


class LocalCdnServerIconStorage:
    """Write through the private CDN endpoint with bounded, credentialed HTTP I/O.

    The upload credential is sent only to the configured private origin. The
    returned URL is built from the separately configured public base; a timeout or
    lost response can leave an immutable but unreferenced object, so writes are not
    retried.
    """

    def __init__(self, upload_url: str, public_url: str, credential: str) -> None:
        self._upload_url = upload_url.rstrip("/")
        self._public_url = public_url.rstrip("/")
        self._credential = credential
        self._slots = asyncio.Semaphore(2)

    async def upload(self, icon: ValidatedServerIcon) -> str:
        """Confirm one immutable write and retain the concurrency slot on cancel.

        The synchronous HTTP exchange owns and closes its connection before the
        worker releases its slot. Cancelling the request cannot interrupt a thread
        already performing network I/O, so that slot remains occupied until return.
        """
        filename = f"server-{uuid4()}-{uuid4()}.{icon.extension}"
        upload = partial(self._post, filename, icon)
        try:
            await run_bounded_thread(self._slots, upload)
        except (OSError, HTTPException):
            raise ServerIconStorageError("Local icon storage request failed") from None
        logger.debug("Image stored provider=local-cdn bytes=%s", len(icon.content))
        return f"{self._public_url}/{filename}"

    def _post(self, filename: str, icon: ValidatedServerIcon) -> None:
        """Perform one credentialed write without redirects, retries, or leaks.

        The request path and credential go only to the configured upload origin; the
        returned public URL is constructed elsewhere from its independent base.
        A two-second socket timeout bounds connection and response I/O. If the
        caller is cancelled, the worker still owns this connection until the
        response is consumed and ``finally`` closes it, so a remote commit followed
        by a lost response can leave an immutable orphan rather than trigger retry.
        """
        upload = urlsplit(self._upload_url)
        connection_type = HTTPSConnection if upload.scheme == "https" else HTTPConnection
        connection = connection_type(
            upload.hostname,
            upload.port or (443 if upload.scheme == "https" else 80),
            timeout=2,
        )
        try:
            connection.request(
                "POST",
                f"{upload.path.rstrip('/')}/{filename}",
                body=icon.content,
                headers={
                    "Content-Type": icon.mime_type,
                    "X-Discordia-Cdn-Authorization": self._credential,
                },
            )
            response = connection.getresponse()
            response.read(1)
            if response.status != 201:
                raise ServerIconStorageError("Local icon storage rejected the image")
        finally:
            connection.close()
