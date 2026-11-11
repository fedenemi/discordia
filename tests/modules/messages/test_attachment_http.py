"""Verify noncacheable authenticated transport, bounded reads and download headers."""

from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import pytest

from app.core.factory import create_app
from app.modules.messages.attachment_schemas import MAX_ATTACHMENT_BYTES


@pytest.mark.parametrize("pdf", [False, True])
async def test_download_is_proxied_and_content_disposition_is_safe(pdf):
    app = create_app()
    service = AsyncMock()
    app.state.attachment_service = service
    doc = {"filename": "test résumé.pdf", "content_type": "application/pdf" if pdf else "image/png"}
    service.download.return_value = (doc, b"original")
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app), base_url="http://test"
    ) as client:
        result = await client.get(
            f"/api/v1/messages/attachments/{uuid4()}/content",
            headers={
                "X-Discordia-User-Id": str(uuid4()),
            },
        )
    assert result.status_code == 200 and result.content == b"original"
    assert result.headers["cache-control"] == "no-store"
    assert result.headers["x-content-type-options"] == "nosniff"
    assert result.headers["content-disposition"].startswith("attachment" if pdf else "inline")
    assert "%C3%A9" in result.headers["content-disposition"]
    assert "location" not in result.headers


async def test_upload_bounds_actual_body_and_errors_are_noncacheable():
    app = create_app()
    service = AsyncMock()
    app.state.attachment_service = service
    path = f"/api/v1/messages/attachments/{uuid4()}/content"
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app), base_url="http://test"
    ) as client:
        rejected = await client.put(
            path,
            content=b"x" * (MAX_ATTACHMENT_BYTES + 1),
            headers={
                "X-Discordia-User-Id": str(uuid4()),
            },
        )
        unauthorized = await client.get(path)
    assert rejected.status_code == 413
    assert unauthorized.status_code == 401
    assert rejected.headers["cache-control"] == unauthorized.headers["cache-control"] == "no-store"
    service.upload.assert_not_awaited()
