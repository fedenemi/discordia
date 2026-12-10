"""Validate complete bounded bytes before crossing the storage boundary.

Declared MIME and suffixes cannot establish content identity. Decode images and
parse PDFs in memory, then compare both the exact byte count and SHA-256 of the
original bytes. Original bytes are preserved for authenticated delivery.
"""

import hashlib
import warnings
from io import BytesIO

from PIL import Image, UnidentifiedImageError
from pypdf import PdfReader
from pypdf.errors import PyPdfError

from app.modules.messages.attachment_schemas import MAX_ATTACHMENT_BYTES
from app.modules.messages.exceptions import MessageValidationError


def validate_file(data: bytes, metadata: dict) -> None:
    """Reject malformed files without trusting headers or persisting temporary files.

    Pillow's decompression-bomb guard bounds decoded pixel allocation. Encrypted
    PDFs cannot be structurally inspected and are rejected; at least one page and
    a readable root/page tree are required. This is validation, not malware scanning.
    """
    if not data or len(data) > MAX_ATTACHMENT_BYTES or len(data) != metadata["size"]:
        raise MessageValidationError("Attachment size does not match reservation")
    if hashlib.sha256(data).hexdigest() != metadata["sha256"]:
        raise MessageValidationError("Attachment hash does not match reservation")
    try:
        if metadata["content_type"] == "application/pdf":
            reader = PdfReader(BytesIO(data), strict=True)
            if reader.is_encrypted or not len(reader.pages):
                raise ValueError("Unreadable PDF")
            for page in reader.pages:
                _ = page.mediabox
        else:
            with warnings.catch_warnings():
                warnings.simplefilter("error", Image.DecompressionBombWarning)
                with Image.open(BytesIO(data)) as image:
                    if Image.MIME.get(image.format) != metadata["content_type"]:
                        raise ValueError("MIME mismatch")
                    image.verify()
                with Image.open(BytesIO(data)) as image:
                    image.load()
    except (
        ValueError,
        KeyError,
        TypeError,
        RecursionError,
        OSError,
        SyntaxError,
        UnidentifiedImageError,
        PyPdfError,
        Image.DecompressionBombError,
        Image.DecompressionBombWarning,
    ) as exc:
        raise MessageValidationError("Attachment content is invalid for its format") from exc
