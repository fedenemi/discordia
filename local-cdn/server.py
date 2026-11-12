"""Serve local avatar, server icon, custom emoji, and private attachment objects.

This small origin stands in for the image delivery part of Cloudinary in Compose.
It has no resizing, edge caching, replication, or automatic deletion policy. Users and
Servers validate decoded images before upload; this process independently bounds
requests, checks their type, and never serves arbitrary filesystem paths. Private
attachment reads and deletion require the service credential.
"""

import hmac
import os
import re
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from uuid import uuid4

DATA_DIRECTORY = Path("/data/avatars")
MAX_IMAGE_BYTES = 5 * 1024 * 1024
MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
UUID = r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
AVATAR_NAME = re.compile(rf"user-{UUID}-{UUID}\.(png|jpg|webp)\Z")
# Servers stores icons, banners and custom emojis here; only emojis may be GIF,
# which Servers enforces before upload because this origin cannot tell them apart.
SERVER_ICON_NAME = re.compile(rf"server-{UUID}-{UUID}\.(png|jpg|webp|gif)\Z")
CONTENT_TYPES = {
    "png": "image/png",
    "jpg": "image/jpeg",
    "webp": "image/webp",
    "gif": "image/gif",
}
ATTACHMENT_NAME = re.compile(rf"attachment-{UUID}\.(png|jpg|webp|pdf)\Z")
ATTACHMENT_TYPES = {
    "png": "image/png",
    "jpg": "image/jpeg",
    "webp": "image/webp",
    "pdf": "application/pdf",
}


def valid_image(content: bytes, extension: str) -> bool:
    """Reject a false media type even when a caller holds the upload credential."""
    return {
        "png": content.startswith(b"\x89PNG\r\n\x1a\n"),
        "jpg": content.startswith(b"\xff\xd8\xff"),
        "webp": content.startswith(b"RIFF") and content[8:12] == b"WEBP",
        "gif": content.startswith((b"GIF87a", b"GIF89a")),
    }[extension]


class Handler(BaseHTTPRequestHandler):
    """Expose public immutable reads and one private create-only upload route."""

    def log_message(self, _format: str, *_args: object) -> None:
        """Keep account-linked object names out of default request logs."""

    def do_GET(self) -> None:
        """Return health or a bounded image path from the persistent volume."""
        if self.path == "/healthz":
            self._reply(200)
            return
        if self.path.startswith("/private/attachments/"):
            self._read_attachment()
            return
        if self.path.startswith("/avatars/"):
            name = self.path.removeprefix("/avatars/")
            match = AVATAR_NAME.fullmatch(name)
        elif self.path.startswith("/server-icons/"):
            name = self.path.removeprefix("/server-icons/")
            match = SERVER_ICON_NAME.fullmatch(name)
        else:
            self._reply(404)
            return
        if match is None:
            self._reply(404)
            return
        try:
            with (DATA_DIRECTORY / name).open("rb") as image:
                size = os.fstat(image.fileno()).st_size
                self.send_response(200)
                self.send_header("Content-Type", CONTENT_TYPES[match.group(1)])
                self.send_header("Content-Length", str(size))
                self.send_header("Cache-Control", "public, max-age=31536000, immutable")
                self.send_header("X-Content-Type-Options", "nosniff")
                self.end_headers()
                while chunk := image.read(64 * 1024):
                    self.wfile.write(chunk)
        except FileNotFoundError:
            self._reply(404)

    def do_POST(self) -> None:
        """Write a newly named object only after credential and payload checks."""
        if self.path.startswith("/private/attachments/"):
            self._write_attachment()
            return
        if not self.path.startswith("/upload/"):
            self._reply(404)
            return
        name = self.path.removeprefix("/upload/")
        match = AVATAR_NAME.fullmatch(name) or SERVER_ICON_NAME.fullmatch(name)
        if match is None:
            self._reply(404)
            return
        supplied = self.headers.get("X-Discordia-Cdn-Authorization", "")
        if not hmac.compare_digest(supplied, UPLOAD_CREDENTIAL):
            self._reply(401)
            return
        try:
            size = int(self.headers.get("Content-Length", ""))
        except ValueError:
            self._reply(400)
            return
        extension = match.group(1)
        if (
            not 0 < size <= MAX_IMAGE_BYTES
            or self.headers.get("Transfer-Encoding")
            or self.headers.get("Content-Type") != CONTENT_TYPES[extension]
        ):
            self._reply(400)
            return
        self.connection.settimeout(5)
        content = self.rfile.read(size)
        if len(content) != size or not valid_image(content, extension):
            self._reply(400)
            return
        temporary = DATA_DIRECTORY / f".upload-{uuid4()}"
        try:
            with temporary.open("xb") as image:
                image.write(content)
                image.flush()
                os.fsync(image.fileno())
            os.link(temporary, DATA_DIRECTORY / name)
        except FileExistsError:
            self._reply(409)
            return
        finally:
            temporary.unlink(missing_ok=True)
        self._reply(201)

    def _attachment_name(self) -> tuple[str, str] | None:
        """Authenticate internal operations and accept only generated object names.

        The shared credential grants access to every attachment in this local origin;
        Communications must authorize each user before calling this private boundary.
        """
        supplied = self.headers.get("X-Discordia-Cdn-Authorization", "")
        if not hmac.compare_digest(supplied, UPLOAD_CREDENTIAL):
            self._reply(401)
            return None
        name = self.path.removeprefix("/private/attachments/")
        match = ATTACHMENT_NAME.fullmatch(name)
        if match is None:
            self._reply(404)
            return None
        return name, match.group(1)

    def _read_attachment(self) -> None:
        """Stream a private object only to a holder of the internal credential."""
        item = self._attachment_name()
        if item is None:
            return
        name, extension = item
        try:
            with (DATA_DIRECTORY / name).open("rb") as attachment:
                self.send_response(200)
                self.send_header("Content-Type", ATTACHMENT_TYPES[extension])
                self.send_header("Content-Length", str(os.fstat(attachment.fileno()).st_size))
                self.send_header("Cache-Control", "no-store")
                self.send_header("X-Content-Type-Options", "nosniff")
                self.end_headers()
                while chunk := attachment.read(64 * 1024):
                    self.wfile.write(chunk)
        except FileNotFoundError:
            self._reply(404)

    def _write_attachment(self) -> None:
        """Create a bounded immutable private object after basic type checks.

        Communications validates the full file before this call. Atomic linking
        prevents a retry or competing upload from overwriting an existing object.
        """
        item = self._attachment_name()
        if item is None:
            return
        name, extension = item
        try:
            size = int(self.headers.get("Content-Length", ""))
        except ValueError:
            self._reply(400)
            return
        if (
            not 0 < size <= MAX_ATTACHMENT_BYTES
            or self.headers.get("Transfer-Encoding")
            or self.headers.get("Content-Type") != ATTACHMENT_TYPES[extension]
        ):
            self._reply(400)
            return
        self.connection.settimeout(5)
        content = self.rfile.read(size)
        valid = (
            content.startswith(b"%PDF-")
            if extension == "pdf"
            else valid_image(content, extension)
        )
        if len(content) != size or not valid:
            self._reply(400)
            return
        temporary = DATA_DIRECTORY / f".upload-{uuid4()}"
        try:
            with temporary.open("xb") as attachment:
                attachment.write(content)
                attachment.flush()
                os.fsync(attachment.fileno())
            os.link(temporary, DATA_DIRECTORY / name)
        except FileExistsError:
            self._reply(409)
            return
        finally:
            temporary.unlink(missing_ok=True)
        self._reply(201)

    def do_DELETE(self) -> None:
        """Remove a private object idempotently after authenticating its owner service."""
        if not self.path.startswith("/private/attachments/"):
            self._reply(404)
            return
        item = self._attachment_name()
        if item is None:
            return
        (DATA_DIRECTORY / item[0]).unlink(missing_ok=True)
        self._reply(204)

    def _reply(self, status: int) -> None:
        self.send_response(status)
        self.send_header("Content-Length", "0")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()


DATA_DIRECTORY.mkdir(parents=True, exist_ok=True)

UPLOAD_CREDENTIAL = os.environ.get("CDN_UPLOAD_CREDENTIAL", "")
if not UPLOAD_CREDENTIAL:
    raise SystemExit("Local CDN requires an upload credential")

ThreadingHTTPServer(("0.0.0.0", 8000), Handler).serve_forever()
