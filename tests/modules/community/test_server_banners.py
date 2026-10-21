"""Exercise final-pixel banner rules through the shared verified image decoder."""

import pytest

from app.modules.community.server_icons import (
    MAX_SERVER_ICON_BYTES,
    InvalidServerIconError,
    validate_server_banner,
    validate_server_icon,
)
from tests.server_icon_fixtures import image_bytes


@pytest.mark.parametrize("size", [(960, 320), (960, 480), (1280, 320), (1200, 400), (1600, 400)])
@pytest.mark.parametrize(
    "format,mime", [("PNG", "image/png"), ("JPEG", "image/jpeg"), ("WEBP", "image/webp")]
)
def test_supported_decoded_banners_keep_original_content(size, format, mime):
    content = image_bytes(format, size)
    assert validate_server_banner(content, mime).content == content


@pytest.mark.parametrize(
    "size", [(959, 320), (1280, 319), (1200, 1200), (1601, 400), (960, 481), (8001, 2000)]
)
def test_invalid_dimensions_are_rejected_without_tightening_icons(size):
    content = image_bytes(size=size)
    with pytest.raises(InvalidServerIconError):
        validate_server_banner(content, "image/png")
    if size[0] * size[1] <= 16_000_000:
        assert validate_server_icon(content, "image/png").content == content


@pytest.mark.parametrize(
    "content,mime",
    [
        (b"", "image/png"),
        (b"corrupt", "image/png"),
        (image_bytes(size=(1200, 400))[:-12], "image/png"),
        (image_bytes(size=(1200, 400)), "image/jpeg"),
        (image_bytes("GIF", (1200, 400)), "image/gif"),
        (b"<svg/>", "image/svg+xml"),
        (b"x" * (MAX_SERVER_ICON_BYTES + 1), "image/png"),
    ],
)
def test_banner_reuses_byte_format_and_container_checks(content, mime):
    with pytest.raises(InvalidServerIconError):
        validate_server_banner(content, mime)


def test_banner_accepts_exact_byte_and_pixel_limits():
    content = image_bytes(size=(8000, 2000))
    content += b"\0" * (MAX_SERVER_ICON_BYTES - len(content))
    assert validate_server_banner(content, "image/png").content == content
