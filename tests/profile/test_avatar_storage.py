"""Exercise provider isolation, immutable IDs, malformed replies, and real HTTP encoding."""

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from uuid import uuid4

import cloudinary
import cloudinary.uploader
import pytest
from cloudinary.exceptions import Error

from app.core.config import CloudinarySettings, Settings
from app.integrations.object_storage.cloudinary_storage import CloudinaryAvatarStorage
from app.integrations.object_storage.ports import AvatarUploadError


async def test_upload_uses_immutable_ids_scoped_credentials_and_timeout(settings, monkeypatch):
    calls = []

    def upload(data, **options):
        calls.append((data, options))
        return {"secure_url": "https://res.cloudinary.com/test-cloud/image/upload/v1/a.png"}

    monkeypatch.setattr(cloudinary.uploader, "upload", upload)
    original_config = cloudinary.config().cloud_name
    storage = CloudinaryAvatarStorage(settings.cloudinary)
    user_id = uuid4()
    await storage.upload(b"image", user_id)
    await storage.upload(b"image", user_id)
    assert cloudinary.config().cloud_name == original_config
    assert calls[0][1]["public_id"] != calls[1][1]["public_id"]
    for data, options in calls:
        assert data == b"image"
        assert options["overwrite"] is False
        assert options["timeout"] == 2
        assert options["cloud_name"] == "test-cloud"
        assert options["allowed_formats"] == ["jpg", "png", "webp"]


@pytest.mark.parametrize(
    "reply",
    [
        {},
        None,
        {"secure_url": 3},
        {"secure_url": "http://res.cloudinary.com/test-cloud/image/upload/a"},
        {"secure_url": "https://attacker.test/a"},
    ],
)
async def test_bad_provider_reply_is_a_safe_failure(settings, monkeypatch, reply):
    monkeypatch.setattr(cloudinary.uploader, "upload", lambda *args, **kwargs: reply)
    with pytest.raises(AvatarUploadError):
        await CloudinaryAvatarStorage(settings.cloudinary).upload(b"image", uuid4())


async def test_sdk_failure_does_not_retain_provider_details(settings, monkeypatch):
    def fail(*args, **kwargs):
        raise Error("credential-bearing provider details")

    monkeypatch.setattr(cloudinary.uploader, "upload", fail)
    with pytest.raises(AvatarUploadError) as error:
        await CloudinaryAvatarStorage(settings.cloudinary).upload(b"image", uuid4())
    assert "credential-bearing" not in str(error.value)
    assert error.value.__suppress_context__


async def test_unconfigured_storage_fails_without_network():
    with pytest.raises(AvatarUploadError, match="unavailable"):
        await CloudinaryAvatarStorage(CloudinarySettings()).upload(b"image", uuid4())


@pytest.mark.parametrize(
    "values",
    [
        {"cloud_name": "test-cloud"},
        {"api_secret": "secret-marker"},
        {"cloud_name": "bad/name", "api_key": "key", "api_secret": "secret-marker"},
    ],
)
def test_partial_credentials_fail_safely(values):
    with pytest.raises(ValueError) as error:
        CloudinaryAvatarStorage(CloudinarySettings(**values))
    assert "secret-marker" not in str(error.value)


def test_runtime_settings_do_not_require_storage(settings):
    plain = Settings(_env_file=None, database=settings.database)
    assert not plain.cloudinary.configured


async def test_sdk_upload_over_real_http_uses_multipart_and_safe_url(settings, monkeypatch):
    requests = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            requests.append((self.path, self.rfile.read(int(self.headers["Content-Length"]))))
            body = json.dumps(
                {"secure_url": "https://res.cloudinary.com/test-cloud/image/upload/v1/avatar.png"}
            ).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    monkeypatch.setattr(
        cloudinary.config(), "upload_prefix", f"http://127.0.0.1:{server.server_port}"
    )
    try:
        result = await CloudinaryAvatarStorage(settings.cloudinary).upload(
            b"actual-image-bytes", uuid4()
        )
    finally:
        server.shutdown()
        server.server_close()
        thread.join()
    assert result.url.endswith("/avatar.png")
    assert requests[0][0] == "/v1_1/test-cloud/image/upload"
    assert b"actual-image-bytes" in requests[0][1]
    assert b'name="signature"' in requests[0][1]
    assert b"test-secret" not in requests[0][1]
