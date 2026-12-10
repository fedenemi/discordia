"""HTTP and decoded-image acceptance tests using the concrete local storage adapter."""

from datetime import UTC, datetime
from email.parser import BytesParser
from email.policy import default
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.datastructures import UploadFile

from app.core import factory
from app.core.config import Settings
from app.db.session import get_session
from app.modules.community import repository
from tests.server_icon_fixtures import (
    configure_icon_origin,
    image_bytes,
    isolated_icon_origin,
)


@pytest.fixture
def icon_origin(monkeypatch):
    with isolated_icon_origin() as origin:
        configure_icon_origin(monkeypatch, origin)
        yield origin


@pytest_asyncio.fixture
async def icon_client(settings, monkeypatch, icon_origin, request):
    cloud_upload = None
    cloud_http = None
    mode = getattr(request, "param", None)
    if mode in {"cloudinary", "cloudinary-http"}:
        monkeypatch.setenv("CLOUDINARY_CLOUD_NAME", "test-cloud")
        monkeypatch.setenv("CLOUDINARY_API_KEY", "test-key")
        monkeypatch.setenv("CLOUDINARY_API_SECRET", "test-only-secret")
        if mode == "cloudinary":
            cloud_upload = Mock(
                return_value={
                    "secure_url": (
                        "https://res.cloudinary.com/test-cloud/image/upload/server-icons/icon.png"
                    )
                }
            )
            monkeypatch.setattr("cloudinary.uploader.upload", cloud_upload)
        else:
            from urllib3 import PoolManager
            from urllib3.response import HTTPResponse

            def response(_pool, method, url, **options):
                return HTTPResponse(
                    status=200,
                    body=(
                        b'{"secure_url":"https://res.cloudinary.com/test-cloud/'
                        b'image/upload/server-icons/icon.png"}'
                    ),
                    headers={"Content-Type": "application/json"},
                )

            cloud_http = Mock(side_effect=response)
            monkeypatch.setattr(
                PoolManager,
                "urlopen",
                lambda pool, method, url, **options: cloud_http(pool, method, url, **options),
            )
    session = AsyncMock(spec=AsyncSession)
    session.in_transaction = lambda: False
    monkeypatch.setattr(factory, "create_database_engine", lambda _: AsyncMock())
    monkeypatch.setattr(factory, "create_session_factory", lambda _: object())
    find = AsyncMock(return_value=None)
    monkeypatch.setattr(repository, "find_server_by_creation_request", find)

    async def bootstrap(_session, *, name, icon_url, user_id, request_id):
        server = SimpleNamespace(
            id=uuid4(),
            name=name,
            icon_url=icon_url,
            banner_url=None,
            settings_version=1,
            owner_membership_id=uuid4(),
            default_role_id=uuid4(),
            order_version=1,
            created_at=datetime.now(UTC),
        )
        channels = [
            SimpleNamespace(
                id=uuid4(),
                server_id=server.id,
                name=name,
                kind=kind,
                position=position,
                created_at=datetime.now(UTC),
            )
            for position, (name, kind) in enumerate(
                [("general", "text"), ("general-voice", "voice")]
            )
        ]
        return SimpleNamespace(server=server, channels=channels)

    create = AsyncMock(side_effect=bootstrap)
    monkeypatch.setattr(repository, "create_server_atomically", create)
    application = factory.create_app(Settings(_env_file=None, database=settings.database))

    async def database_session():
        yield session

    application.dependency_overrides[get_session] = database_session
    async with (
        application.router.lifespan_context(application),
        AsyncClient(
            transport=ASGITransport(app=application, raise_app_exceptions=False),
            base_url="http://test",
            headers={"X-Discordia-User-Id": str(uuid4())},
        ) as client,
    ):
        yield SimpleNamespace(
            client=client,
            create=create,
            find=find,
            session=session,
            cloud_upload=cloud_upload,
            cloud_http=cloud_http,
        )


async def upload(client, content, mime="image/png", name="Community"):
    return await client.post(
        "/api/v1/servers",
        data={"name": name, "request_id": str(uuid4())},
        files={"icon": ("icon.png", content, mime)},
    )


@pytest.mark.parametrize(
    "format,mime",
    [("JPEG", "image/jpeg"), ("PNG", "image/png"), ("WEBP", "image/webp")],
)
async def test_decoded_formats_upload_once_and_return_local_public_url(
    icon_client, icon_origin, format, mime
):
    content = image_bytes(format)
    response = await upload(icon_client.client, content, mime)
    assert response.status_code == 201
    url = response.json()["server"]["icon_url"]
    assert url.startswith(icon_origin.base_url + "/server-icons/server-")
    assert icon_origin.credential not in url
    assert len(icon_origin.requests) == 1
    path, headers, uploaded = icon_origin.requests[0]
    assert path.startswith("/upload/server-")
    assert headers["Content-Type"] == mime
    assert uploaded == content
    icon_client.session.commit.assert_awaited_once()


@pytest.mark.parametrize(
    "content,mime",
    [
        (b"corrupt", "image/png"),
        (image_bytes(), "image/jpeg"),
        (image_bytes(), "image/gif"),
        (image_bytes()[:-12], "image/png"),
        (b"x" * (5 * 1024 * 1024 + 1), "image/png"),
    ],
)
async def test_invalid_images_never_upload_or_bootstrap(icon_client, icon_origin, content, mime):
    response = await upload(icon_client.client, content, mime)
    assert response.status_code == 422
    assert icon_origin.requests == []
    icon_client.create.assert_not_awaited()
    icon_client.session.commit.assert_not_awaited()


async def test_pixel_limit_is_checked_before_upload(icon_client, icon_origin):
    response = await upload(icon_client.client, image_bytes(size=(4001, 4000)))
    assert response.status_code == 422
    assert icon_origin.requests == []
    icon_client.create.assert_not_awaited()


async def test_exact_pixel_and_byte_limits_are_accepted(icon_client):
    content = image_bytes(size=(4000, 4000))
    # PNG permits trailing bytes; size includes the entire uploaded file.
    content += b"\0" * (5 * 1024 * 1024 - len(content))
    assert (await upload(icon_client.client, content)).status_code == 201


@pytest.mark.parametrize("name", ["", "   ", "x" * 101, "bad\nname"])
async def test_invalid_name_never_calls_provider(icon_client, icon_origin, name):
    assert (await upload(icon_client.client, image_bytes(), name=name)).status_code == 422
    assert icon_origin.requests == []
    icon_client.create.assert_not_awaited()


async def test_provider_failure_is_safe_and_has_no_implicit_retry(icon_client, icon_origin):
    icon_origin.status = 500
    response = await upload(icon_client.client, image_bytes())
    assert response.status_code == 502
    assert icon_origin.credential not in response.text
    assert len(icon_origin.requests) == 1
    icon_client.create.assert_not_awaited()
    icon_client.session.commit.assert_not_awaited()


@pytest.mark.parametrize("failure", [False, True])
async def test_received_upload_is_closed_on_success_and_validation_failure(
    icon_client, monkeypatch, failure
):
    closed = []
    original = UploadFile.close

    async def close(file):
        await original(file)
        closed.append(file.file.closed)

    monkeypatch.setattr(UploadFile, "close", close)
    response = await upload(icon_client.client, b"invalid" if failure else image_bytes())
    assert response.status_code == (422 if failure else 201)
    assert closed and all(closed)


async def test_missing_identity_cannot_upload(icon_client, icon_origin):
    icon_client.client.headers.pop("X-Discordia-User-Id")
    assert (await upload(icon_client.client, image_bytes())).status_code == 422
    assert icon_origin.requests == []


async def test_multipart_cannot_supply_a_client_icon_url(icon_client, icon_origin):
    response = await icon_client.client.post(
        "/api/v1/servers",
        data={
            "name": "Community",
            "request_id": str(uuid4()),
            "icon_url": "https://evil.example/icon.png",
        },
        files={"icon": ("icon.png", image_bytes(), "image/png")},
    )
    assert response.status_code == 422
    assert icon_origin.requests == []


@pytest.mark.parametrize("icon_client", ["cloudinary"], indirect=True)
async def test_cloudinary_has_priority_and_uses_create_only_unique_objects(
    icon_client, icon_origin
):
    for _ in range(2):
        assert (await upload(icon_client.client, image_bytes())).status_code == 201
    assert icon_origin.requests == []
    calls = icon_client.cloud_upload.call_args_list
    assert len(calls) == 2
    assert calls[0].kwargs["public_id"] != calls[1].kwargs["public_id"]
    for call in calls:
        assert call.kwargs["folder"] == "server-icons"
        assert call.kwargs["overwrite"] is False
        assert call.kwargs["timeout"] == 2


@pytest.mark.parametrize("icon_client", ["cloudinary"], indirect=True)
@pytest.mark.parametrize(
    "url",
    [
        "http://res.cloudinary.com/test-cloud/image/upload/icon.png",
        "https://res.cloudinary.com/foreign-cloud/image/upload/icon.png",
        "https://res.cloudinary.com.evil.example/test-cloud/image/upload/icon.png",
        "https://test-only-secret@res.cloudinary.com/test-cloud/image/upload/icon.png",
        "https://res.cloudinary.com/test-cloud/image/upload/icon.png?api_secret=test-only-secret",
    ],
)
async def test_cloudinary_cannot_persist_an_unsafe_or_foreign_provider_url(icon_client, url):
    icon_client.cloud_upload.return_value = {"secure_url": url}
    response = await upload(icon_client.client, image_bytes())
    assert response.status_code == 502
    assert "test-only-secret" not in response.text
    icon_client.create.assert_not_awaited()


@pytest.mark.parametrize("icon_client", ["cloudinary"], indirect=True)
async def test_cloudinary_error_is_safe_without_retries(icon_client):
    icon_client.cloud_upload.side_effect = OSError("test-only-secret provider account detail")
    response = await upload(icon_client.client, image_bytes())
    assert response.status_code == 502
    assert "test-only-secret" not in response.text
    icon_client.cloud_upload.assert_called_once()
    icon_client.create.assert_not_awaited()


@pytest.mark.parametrize("icon_client", ["cloudinary-http"], indirect=True)
async def test_concrete_cloudinary_http_serializes_a_signed_create_only_upload(
    icon_client, icon_origin
):
    assert (await upload(icon_client.client, image_bytes())).status_code == 201
    icon_client.cloud_http.assert_called_once()
    call = icon_client.cloud_http.call_args
    assert call.args[1] == "POST"
    assert call.args[2].startswith("https://api.cloudinary.com/v1_1/test-cloud/image/upload")
    body = call.kwargs["body"]
    assert image_bytes() in body
    assert b"server-icons" in body
    assert b'name="signature"' in body
    content_type = call.kwargs["headers"].get("Content-Type")
    assert content_type is not None
    message = BytesParser(policy=default).parsebytes(
        f"Content-Type: {content_type}\r\nMIME-Version: 1.0\r\n\r\n".encode() + body
    )
    assert message.is_multipart()
    overwrite = [
        part.get_payload(decode=True)
        for part in message.iter_parts()
        if part.get_param("name", header="Content-Disposition") == "overwrite"
    ]
    # Cloudinary signs and serializes False as the multipart field value "0".
    assert overwrite == [b"0"]
    assert b"test-only-secret" not in body
    assert call.kwargs["timeout"] == 2
    assert icon_origin.requests == []


@pytest.mark.parametrize("icon_client", ["cloudinary"], indirect=True)
async def test_cloudinary_bounds_simultaneous_uploads_to_two(icon_client):
    import asyncio
    import threading
    import time

    lock = threading.Lock()
    active = maximum = 0

    def upload_image(*_args, **_kwargs):
        nonlocal active, maximum
        with lock:
            active += 1
            maximum = max(maximum, active)
        try:
            time.sleep(0.1)
            return {
                "secure_url": (
                    "https://res.cloudinary.com/test-cloud/image/upload/server-icons/icon.png"
                )
            }
        finally:
            with lock:
                active -= 1

    icon_client.cloud_upload.side_effect = upload_image
    results = await asyncio.wait_for(
        asyncio.gather(*[upload(icon_client.client, image_bytes()) for _ in range(3)]),
        timeout=5,
    )
    assert all(response.status_code == 201 for response in results)
    assert 1 <= maximum <= 2
    assert icon_client.cloud_upload.call_count == 3
    assert active == 0


@pytest.mark.parametrize("icon_client", ["cloudinary-http"], indirect=True)
async def test_concrete_cloudinary_timeout_is_safe_and_does_not_retry(icon_client):
    icon_client.cloud_http.side_effect = TimeoutError("test-only-secret upstream timeout")
    response = await upload(icon_client.client, image_bytes())
    assert response.status_code == 502
    assert "test-only-secret" not in response.text
    icon_client.cloud_http.assert_called_once()
    icon_client.create.assert_not_awaited()


@pytest.mark.parametrize("icon_client", ["cloudinary"], indirect=True)
async def test_cancelled_request_cannot_release_a_slot_while_its_upload_thread_runs(icon_client):
    import asyncio
    import threading

    started, release = threading.Event(), threading.Event()
    lock = threading.Lock()
    calls = 0

    def held_upload(*_args, **_kwargs):
        nonlocal calls
        with lock:
            calls += 1
            if calls == 2:
                started.set()
        if not release.wait(timeout=3):
            raise TimeoutError("Test upload was never released")
        return {
            "secure_url": (
                "https://res.cloudinary.com/test-cloud/image/upload/server-icons/icon.png"
            )
        }

    icon_client.cloud_upload.side_effect = held_upload
    tasks = [asyncio.create_task(upload(icon_client.client, image_bytes())) for _ in range(2)]
    try:
        assert await asyncio.to_thread(started.wait, 2)
        tasks[0].cancel()
        tasks.append(asyncio.create_task(upload(icon_client.client, image_bytes())))
        await asyncio.sleep(0.05)
        assert calls == 2
        assert all(not call.args[0].closed for call in icon_client.cloud_upload.call_args_list)
    finally:
        release.set()
        await asyncio.wait_for(asyncio.gather(*tasks, return_exceptions=True), timeout=5)
    assert all(call.args[0].closed for call in icon_client.cloud_upload.call_args_list)
