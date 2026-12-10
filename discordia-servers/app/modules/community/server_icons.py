"""Decode server imagery before creation or settings can call immutable storage.

Icons retain their original validation profile. Banners share the same decoder
and storage value, adding only final-pixel dimensions and ratio requirements;
cropping remains the client's responsibility.
"""

from io import BytesIO

from PIL import Image, UnidentifiedImageError

from app.integrations.object_storage import (
    CloudinaryServerIconStorage,
    LocalCdnServerIconStorage,
    ServerIconStorage,
    ServerIconStorageError,
    ServerIconStorageUnavailableError,
    ValidatedServerIcon,
    build_server_icon_storage,
)

MAX_SERVER_ICON_BYTES = 5 * 1024 * 1024
MAX_SERVER_ICON_PIXELS = 16_000_000
_FORMATS = {
    "image/jpeg": ("JPEG", "jpg"),
    "image/png": ("PNG", "png"),
    "image/webp": ("WEBP", "webp"),
}
_EMOJI_FORMATS = {
    "image/gif": ("GIF", "gif"),
    "image/png": ("PNG", "png"),
    "image/webp": ("WEBP", "webp"),
}


class InvalidServerIconError(ValueError):
    """The supplied file does not satisfy the server icon contract."""


def validate_server_icon(
    content: bytes,
    content_type: str | None,
) -> ValidatedServerIcon:
    """Validate an icon without applying the stricter settings-banner dimensions."""
    return _decode_server_image(content, content_type)[0]


def validate_server_banner(content: bytes, content_type: str | None) -> ValidatedServerIcon:
    """Require an already-cropped banner without transforming its pixels.

    Reuse icon byte, MIME, container and full-decode checks. Dimensions describe
    actual pixels rather than EXIF display hints; the client must export its
    displayed crop. This preserves existing icon and creation acceptance.
    """
    image, width, height = _decode_server_image(content, content_type)
    if width < 960 or height < 320 or not 2 * height <= width <= 4 * height:
        raise InvalidServerIconError("Invalid server banner dimensions")
    return image


def validate_custom_emoji(content: bytes, content_type: str | None) -> ValidatedServerIcon:
    """Validate a custom emoji with the icon checks but PNG, WebP and GIF formats.

    Emojis share the 5 MiB byte cap, megapixel cap and full-decode checks, so an
    animated GIF is decoded frame-by-frame only as far as Pillow's verification
    requires. JPEG is excluded by the emoji product contract; no resizing occurs.
    """
    return _decode_server_image(content, content_type, _EMOJI_FORMATS)[0]


def _decode_server_image(
    content: bytes,
    content_type: str | None,
    formats: dict[str, tuple[str, str]] = _FORMATS,
) -> tuple[ValidatedServerIcon, int, int]:
    """Validate an untrusted upload before it reaches an object-storage provider.

    The declared MIME type must match Pillow's detected format; the byte and pixel
    caps are checked before full decoding. Pillow's container-level ``verify`` and
    a fresh full decode are both required because decoding pixels alone can accept
    some truncated containers. No client filename or URL is used as storage input.
    """
    mime_type = (content_type or "").partition(";")[0].strip().lower()
    expected = formats.get(mime_type)
    if expected is None:
        raise InvalidServerIconError(
            "Choose a JPEG, PNG, or WebP image"
            if formats is _FORMATS
            else "Choose a PNG, WebP, or GIF image"
        )
    if not content or len(content) > MAX_SERVER_ICON_BYTES:
        raise InvalidServerIconError("Server icons must be no larger than 5 MiB")

    expected_format, extension = expected
    try:
        with Image.open(BytesIO(content)) as probe:
            if probe.format != expected_format:
                raise InvalidServerIconError("Image content does not match its media type")
            width, height = probe.size
            if width < 1 or height < 1 or width * height > MAX_SERVER_ICON_PIXELS:
                raise InvalidServerIconError("Server icons must be no larger than 16 megapixels")
            probe.verify()
        with Image.open(BytesIO(content)) as decoded:
            if decoded.format != expected_format:
                raise InvalidServerIconError("Image content does not match its media type")
            decoded.load()
    except InvalidServerIconError:
        raise
    except (
        UnidentifiedImageError,
        OSError,
        SyntaxError,
        Image.DecompressionBombError,
    ) as error:
        raise InvalidServerIconError("The uploaded image is incomplete or invalid") from error

    return ValidatedServerIcon(content, mime_type, extension), width, height


__all__ = [
    "CloudinaryServerIconStorage",
    "InvalidServerIconError",
    "LocalCdnServerIconStorage",
    "MAX_SERVER_ICON_BYTES",
    "MAX_SERVER_ICON_PIXELS",
    "ServerIconStorage",
    "ServerIconStorageError",
    "ServerIconStorageUnavailableError",
    "ValidatedServerIcon",
    "build_server_icon_storage",
    "validate_server_icon",
    "validate_server_banner",
    "validate_custom_emoji",
]
