"""Hold one committed registration response while forwarding later login safely.

The fixture models the DIS-264 failure boundary: Users has already returned 201,
but Gateway cannot deliver that response before its registration read timeout.
Only the first successful registration explicitly marked by the test is held.
Login and later registrations pass through immediately so the contract can prove
recovery without replaying the original mutation or disclosing request bodies.
"""

from __future__ import annotations

import http.client
import json
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit


UPSTREAM = urlsplit(os.environ.get("UPSTREAM_BASE_URL", "http://users:8000"))
HOLD_SECONDS = float(os.environ.get("REGISTRATION_HOLD_SECONDS", "16"))
LISTEN_PORT = int(os.environ.get("PORT", "8000"))

HOP_BY_HOP_HEADERS = {
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
}


class RequestCounts:
    """Track only non-sensitive request counts needed by the test assertions."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.registrations = 0
        self.logins = 0
        self.held_registrations = 0

    def record(self, path: str) -> None:
        with self._lock:
            if path == "/api/v1/users":
                self.registrations += 1
            elif path == "/api/v1/users/sessions":
                self.logins += 1

    def claim_registration_hold(self) -> bool:
        with self._lock:
            if self.held_registrations != 0:
                return False
            self.held_registrations = 1
            return True

    def snapshot(self) -> dict[str, int]:
        with self._lock:
            return {
                "registrations": self.registrations,
                "logins": self.logins,
                "held_registrations": self.held_registrations,
            }


COUNTS = RequestCounts()


class RegistrationTimeoutHandler(BaseHTTPRequestHandler):
    """Forward Users traffic without logging headers, bodies, or credentials."""

    protocol_version = "HTTP/1.1"

    def do_GET(self) -> None:  # noqa: N802
        if self.path == "/health":
            self._write_json(200, {"status": "ok"})
            return
        if self.path == "/__test__/metrics":
            self._write_json(200, COUNTS.snapshot())
            return
        self._write_json(404, {"code": "not_found"})

    def do_POST(self) -> None:  # noqa: N802
        COUNTS.record(self.path)
        request_body = self.rfile.read(int(self.headers.get("Content-Length", "0")))
        request_headers = {
            name: value
            for name, value in self.headers.items()
            if name.lower() not in HOP_BY_HOP_HEADERS | {"host", "content-length"}
        }

        connection = http.client.HTTPConnection(
            UPSTREAM.hostname or "users",
            UPSTREAM.port or 80,
            timeout=30,
        )
        try:
            connection.request("POST", self.path, body=request_body, headers=request_headers)
            upstream_response = connection.getresponse()
            response_body = upstream_response.read()
            response_headers = upstream_response.getheaders()
            response_status = upstream_response.status
        except (OSError, http.client.HTTPException):
            self._write_json(502, {"code": "upstream_unavailable"})
            return
        finally:
            connection.close()

        if (
            self.path == "/api/v1/users"
            and response_status == 201
            and self.headers.get("X-Discordia-Test-Hold-Response") == "true"
            and COUNTS.claim_registration_hold()
        ):
            time.sleep(HOLD_SECONDS)

        try:
            self.send_response(response_status)
            for name, value in response_headers:
                if name.lower() not in HOP_BY_HOP_HEADERS | {"content-length"}:
                    self.send_header(name, value)
            self.send_header("Content-Length", str(len(response_body)))
            self.end_headers()
            self.wfile.write(response_body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def log_message(self, _format: str, *_args: object) -> None:
        """Suppress the default access log because requests contain credentials."""

    def _write_json(self, status: int, value: object) -> None:
        body = json.dumps(value, separators=(",", ":")).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", LISTEN_PORT), RegistrationTimeoutHandler).serve_forever()
