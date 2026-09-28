"""Check the private upload and browser-delivery halves of local avatar storage."""

import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from uuid import uuid4

import pytest

from app.core.config import (
    CloudinarySettings,
    GatewayIngressSettings,
    LocalCdnSettings,
    Settings,
)
from app.integrations.object_storage.local_cdn_storage import LocalCdnAvatarStorage
from app.integrations.object_storage.ports import AvatarUploadError

PNG = b"\x89PNG\r\n\x1a\nlocal-image"


@pytest.fixture
def upload_server():
    received = []
    status = [201]

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            received.append(
                (
                    self.path,
                    self.headers.get("X-Discordia-Cdn-Authorization"),
                    self.headers.get("Content-Type"),
                    self.rfile.read(int(self.headers["Content-Length"])),
                )
            )
            self.send_response(status[0])
            self.send_header("Content-Length", "0")
            self.end_headers()

        def log_message(self, _format, *_args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield server, received, status
    finally:
        server.shutdown()
        thread.join(timeout=2)
        server.server_close()


def storage_for(server):
    base = f"http://127.0.0.1:{server.server_port}"
    return LocalCdnAvatarStorage(
        LocalCdnSettings(
            upload_url=base,
            public_url=base,
            upload_credential="local-test-only",
        ),
        CloudinarySettings(),
    )


async def test_local_upload_confirms_immutable_image_before_returning_url(upload_server):
    server, received, _status = upload_server
    storage = storage_for(server)
    user_id = uuid4()

    first = await storage.upload(PNG, user_id)
    second = await storage.upload(PNG, user_id)

    assert first.url != second.url
    assert first.url.startswith(f"http://127.0.0.1:{server.server_port}/avatars/user-{user_id}-")
    assert first.url.endswith(".png")
    assert [item[0].replace("/upload/", "/avatars/") for item in received] == [
        first.url.removeprefix(f"http://127.0.0.1:{server.server_port}"),
        second.url.removeprefix(f"http://127.0.0.1:{server.server_port}"),
    ]
    assert all(item[1:] == ("local-test-only", "image/png", PNG) for item in received)


async def test_local_upload_failure_does_not_return_an_avatar_url(upload_server):
    server, _received, status = upload_server
    status[0] = 503

    with pytest.raises(AvatarUploadError, match="Avatar storage failed"):
        await storage_for(server).upload(PNG, uuid4())


@pytest.mark.parametrize(
    "values",
    [
        {"upload_url": "http://127.0.0.1:8000"},
        {"public_url": "http://127.0.0.1:18009"},
        {
            "upload_url": "http://127.0.0.1:8000",
            "public_url": "http://remote.example.com:18009",
            "upload_credential": "local-test-only",
        },
    ],
)
def test_partial_or_non_loopback_local_configuration_is_rejected(values):
    with pytest.raises(ValueError):
        assert LocalCdnSettings(**values).configured


def test_production_rejects_local_cdn(settings):
    with pytest.raises(ValueError, match="Production Users cannot use the local CDN"):
        Settings(
            _env_file=None,
            database=settings.database,
            environment="production",
            gateway=GatewayIngressSettings(service_credential="test-only-credential"),
            cdn=LocalCdnSettings(
                upload_url="http://cdn:8000",
                public_url="http://127.0.0.1:18009",
                upload_credential="test-only-credential",
            ),
        )
