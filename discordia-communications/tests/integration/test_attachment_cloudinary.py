"""Opt in to a real development Cloudinary account; generated objects are removed."""

import hashlib
import os
from io import BytesIO
from uuid import uuid4

import httpx
import pytest
from PIL import Image
from pypdf import PdfWriter

from app.core.config import Settings
from app.modules.attachments.storage import CloudinaryStorage

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.getenv("RUN_CLOUDINARY_INTEGRATION_TESTS") != "1",
        reason="requires development Cloudinary credentials",
    ),
]


@pytest.mark.parametrize("pdf", [False, True])
async def test_authenticated_original_round_trip_and_delete(pdf):
    settings = Settings().attachment_storage
    assert (
        settings.cloud_name
        and settings.api_key.get_secret_value()
        and settings.api_secret.get_secret_value()
    )
    output = BytesIO()
    if pdf:
        writer = PdfWriter()
        writer.add_blank_page(width=72, height=72)
        writer.write(output)
    else:
        Image.new("RGB", (2, 2), "red").save(output, "PNG")
    doc = {
        "object_id": f"attachment-{uuid4()}.{'pdf' if pdf else 'png'}",
        "content_type": "application/pdf" if pdf else "image/png",
    }
    async with httpx.AsyncClient() as client:
        storage = CloudinaryStorage(settings, client)
        try:
            await storage.put(doc, output.getvalue())
            data = await storage.get(doc)
            assert hashlib.sha256(data).digest() == hashlib.sha256(output.getvalue()).digest()
            identity = storage.identity(doc)
            url = f"https://res.cloudinary.com/{settings.cloud_name}/{identity['resource_type']}/authenticated/{doc['object_id']}"
            response = await client.get(url)
            assert response.status_code in {401, 403, 404}
        finally:
            await storage.delete(doc)
        assert await storage.get(doc) is None
