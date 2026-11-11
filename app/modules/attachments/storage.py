"""Private storage ports and bounded local/Cloudinary adapters.

Only generated object references cross this boundary. Provider URLs and credentials
never appear in public metadata. HTTP reads are bounded and redirects disabled;
Cloudinary uses signed API downloads of authenticated originals, including raw PDFs.
"""

import asyncio
import time
from typing import Protocol

import cloudinary
import cloudinary.uploader
import cloudinary.utils
import httpx
from pydantic import BaseModel, SecretStr


class StorageUnavailable(Exception):
    """Hide upstream responses, signed URLs and credentials from client errors."""


class StorageSettings(BaseModel):
    """Keep provider credentials backend-only and validate each configured group.

    Empty groups leave attachments unavailable while existing messaging continues.
    Production cannot fall back to the development origin, even if Cloudinary is
    also configured; deployment must explicitly remove those local settings.
    """

    cloud_name: str = ""
    api_key: SecretStr = SecretStr("")
    api_secret: SecretStr = SecretStr("")
    upload_url: str = ""
    upload_credential: SecretStr = SecretStr("")

    def validate_environment(self, environment: str) -> None:
        """Require complete credential groups and reject local origins in production."""
        cloud = (
            self.cloud_name,
            self.api_key.get_secret_value(),
            self.api_secret.get_secret_value(),
        )
        local = (self.upload_url, self.upload_credential.get_secret_value())
        if any(cloud) and not all(cloud):
            raise ValueError("Incomplete Communications Cloudinary credentials")
        if any(local) and not all(local):
            raise ValueError("Incomplete Communications local attachment storage")
        if environment.casefold() in {"production", "render"} and any(local):
            raise ValueError("Local attachment storage is forbidden in production")


class AttachmentStorage(Protocol):
    """Own immutable original bytes; missing reads return None and deletes are idempotent."""

    provider: str

    async def put(self, document: dict, data: bytes) -> None: ...
    async def get(self, document: dict) -> bytes | None: ...
    async def delete(self, document: dict) -> None: ...


async def bounded_get(client, url, headers=None) -> bytes | None:
    """Bound provider responses independently of their claimed content length."""
    from app.modules.messages.attachment_schemas import MAX_ATTACHMENT_BYTES

    try:
        async with (
            asyncio.timeout(55),
            client.stream(
                "GET", url, headers=headers, timeout=50, follow_redirects=False
            ) as response,
        ):
            if response.status_code == 404:
                return None
            response.raise_for_status()
            content = bytearray()
            async for chunk in response.aiter_bytes(64 * 1024):
                if len(content) + len(chunk) > MAX_ATTACHMENT_BYTES:
                    raise StorageUnavailable("Attachment storage unavailable")
                content.extend(chunk)
            return bytes(content)
    except (httpx.HTTPError, TimeoutError) as exc:
        raise StorageUnavailable("Attachment storage unavailable") from exc


class LocalStorage:
    """Use the internal authenticated namespace, preserving public avatar routes."""

    provider = "local"

    def __init__(self, settings: StorageSettings, client: httpx.AsyncClient):
        self.settings, self.client = settings, client
        self.headers = {
            "X-Discordia-Cdn-Authorization": settings.upload_credential.get_secret_value()
        }

    def url(self, doc):
        return self.settings.upload_url.rstrip("/") + "/private/attachments/" + doc["object_id"]

    async def put(self, document, data):
        """Create once; a duplicate object is checked later by its reserved hash."""
        try:
            response = await self.client.post(
                self.url(document),
                content=data,
                headers={**self.headers, "Content-Type": document["content_type"]},
                timeout=50,
            )
            if response.status_code != 409:
                response.raise_for_status()
        except httpx.HTTPError as exc:
            raise StorageUnavailable("Attachment storage unavailable") from exc

    async def get(self, document):
        return await bounded_get(self.client, self.url(document), self.headers)

    async def delete(self, document):
        """Treat already-absent objects as successful cleanup after uncertain replies."""
        try:
            response = await self.client.delete(
                self.url(document), headers=self.headers, timeout=50
            )
            if response.status_code != 404:
                response.raise_for_status()
        except httpx.HTTPError as exc:
            raise StorageUnavailable("Attachment storage unavailable") from exc


class CloudinaryStorage:
    """Use authenticated delivery for originals and all derivatives.

    PDFs are raw resources with the suffix included in public_id, avoiding image
    conversion and preserving their exact hash. The SDK receives per-call credentials
    rather than global configuration. Its synchronous I/O runs off the event loop
    with a 50-second provider timeout; no filesystem upload is involved.
    """

    provider = "cloudinary"

    def __init__(self, settings: StorageSettings, client: httpx.AsyncClient):
        self.client = client
        self.options = dict(
            cloud_name=settings.cloud_name,
            api_key=settings.api_key.get_secret_value(),
            api_secret=settings.api_secret.get_secret_value(),
            timeout=50,
        )

    def identity(self, doc):
        pdf = doc["content_type"] == "application/pdf"
        return dict(
            public_id=doc["object_id"] if pdf else doc["object_id"].rsplit(".", 1)[0],
            resource_type="raw" if pdf else "image",
            type="authenticated",
        )

    async def put(self, document, data):
        """Persist at a previously recorded create-only object identity."""
        try:
            await asyncio.to_thread(
                cloudinary.uploader.upload,
                data,
                **self.identity(document),
                **self.options,
                overwrite=False,
            )
        except cloudinary.exceptions.Error as exc:
            raise StorageUnavailable("Attachment storage unavailable") from exc

    async def get(self, document):
        from app.modules.messages.attachment_schemas import EXTENSIONS

        identity = self.identity(document)
        url = cloudinary.utils.private_download_url(
            **identity,
            format=""
            if identity["resource_type"] == "raw"
            else EXTENSIONS[document["content_type"]],
            expires_at=int(time.time()) + 60,
            **self.options,
        )
        return await bounded_get(self.client, url)

    async def delete(self, document):
        """Retry deletion of the same authenticated resource, including raw PDF IDs."""
        try:
            result = await asyncio.to_thread(
                cloudinary.uploader.destroy,
                **self.identity(document),
                **self.options,
                invalidate=True,
            )
            if result.get("result") not in {"ok", "not found"}:
                raise StorageUnavailable("Attachment storage unavailable")
        except cloudinary.exceptions.Error as exc:
            raise StorageUnavailable("Attachment storage unavailable") from exc


def configured_storage(settings, client) -> AttachmentStorage | None:
    """Select complete Cloudinary credentials before the local development origin."""
    if settings.cloud_name:
        return CloudinaryStorage(settings, client)
    if settings.upload_url:
        return LocalStorage(settings, client)
    return None
