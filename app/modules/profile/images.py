"""Validate uploaded image contents before storage or profile mutation.

MIME headers are caller-controlled. Pillow decodes the actual image with a pixel
bound so a tiny compressed file cannot request unbounded decoded memory. Work
runs through AnyIO's bounded worker pool instead of blocking the event loop.
"""

from io import BytesIO

import anyio
from PIL import Image, UnidentifiedImageError

from app.modules.profile.service import ProfileValidationError

IMAGE_TYPES = {"JPEG": "image/jpeg", "PNG": "image/png", "WEBP": "image/webp"}
MAX_AVATAR_PIXELS = 16_000_000


async def validate_avatar(content: bytes, content_type: str | None) -> None:
    """Reject corrupt, mismatched, or excessively large decoded images."""
    await anyio.to_thread.run_sync(_decode_avatar, content, content_type)


def _decode_avatar(content: bytes, content_type: str | None) -> None:
    """Bound decoding before accepting an image for the avatar contract.

    Verify checks container integrity; load checks compressed image data. Neither
    client filenames nor a recognizable prefix are evidence of a valid image.
    The 16-megapixel cap bounds decoded memory separately from the 5 MiB wire cap.
    """
    try:
        with Image.open(BytesIO(content)) as image:
            if IMAGE_TYPES.get(image.format) != content_type:
                raise ProfileValidationError("Image content does not match an allowed format.")
            if image.width * image.height > MAX_AVATAR_PIXELS:
                raise ProfileValidationError("Avatar must be at most 16 megapixels.")
            image.verify()
        with Image.open(BytesIO(content)) as image:
            image.load()
    except (UnidentifiedImageError, OSError, ValueError, SyntaxError, Image.DecompressionBombError):
        raise ProfileValidationError("Image content is invalid.") from None
