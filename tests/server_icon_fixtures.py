"""Small decoded images and a private HTTP origin for server icon contract tests.

The origin listens only on loopback and never contacts Cloudinary. Its requests expose
the concrete local adapter's authentication, immutable names and concurrency; it does
not replace the service's validation or PostgreSQL transaction behavior.
"""

import threading
import time
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from types import SimpleNamespace

from PIL import Image


def image_bytes(format="PNG", size=(2, 2)) -> bytes:
    with Image.new("RGB", size, color=(25, 75, 125)) as image, BytesIO() as buffer:
        image.save(buffer, format=format)
        return buffer.getvalue()


@contextmanager
def isolated_icon_origin():
    """Own the stub's socket and threads, retaining only synthetic image payloads.

    Responses can fail or delay so tests cover the real HTTP adapter without real
    credentials. Each POST is recorded before its reply, including failed attempts,
    to detect implicit retries and writes attempted before validation or replay.
    """
    state = SimpleNamespace(
        requests=[],
        objects={},
        status=201,
        delay=0,
        active=0,
        maximum_active=0,
        credential="test-only-icon-credential",
        on_upload=None,
    )
    lock = threading.Lock()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def do_POST(self):
            content = self.rfile.read(int(self.headers["Content-Length"]))
            with lock:
                state.active += 1
                state.maximum_active = max(state.maximum_active, state.active)
                state.requests.append((self.path, dict(self.headers), content))
            try:
                if state.on_upload is not None:
                    state.on_upload()
                time.sleep(state.delay)
                status = state.status
                if self.headers.get("X-Discordia-Cdn-Authorization") != state.credential:
                    status = 401
                if status == 201:
                    with lock:
                        if self.path in state.objects:
                            status = 409
                        else:
                            state.objects[self.path] = content
                self.send_response(status)
                self.send_header("Content-Length", "0")
                self.end_headers()
            finally:
                with lock:
                    state.active -= 1

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    state.base_url = f"http://127.0.0.1:{server.server_port}"
    try:
        yield state
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)


def configure_icon_origin(monkeypatch, origin):
    for name in ("CLOUDINARY_CLOUD_NAME", "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("CDN_UPLOAD_URL", origin.base_url + "/upload")
    monkeypatch.setenv("CDN_PUBLIC_URL", origin.base_url + "/server-icons")
    monkeypatch.setenv("CDN_UPLOAD_CREDENTIAL", origin.credential)
