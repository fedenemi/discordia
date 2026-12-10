"""Expose only trusted-header test evidence for Gateway integration checks."""

from __future__ import annotations

import base64
import hashlib
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


class IdentityEchoHandler(BaseHTTPRequestHandler):
    """Return selected headers or complete a minimal WebSocket handshake."""

    protocol_version = "HTTP/1.1"

    def do_GET(self) -> None:  # noqa: N802 - BaseHTTPRequestHandler contract
        """Serve an inspected HTTP request or a protocol-correct upgrade response."""
        if self.headers.get("Upgrade", "").lower() == "websocket":
            self._upgrade_websocket()
            return

        body = json.dumps(
            {
                "user_id": self.headers.get("X-Discordia-User-Id"),
                "session_id": self.headers.get("X-Discordia-Session-Id"),
                "security_version": self.headers.get("X-Discordia-Security-Version"),
                "is_staff": self.headers.get("X-Discordia-Is-Staff"),
                "authorization_present": "Authorization" in self.headers,
            }
        ).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _upgrade_websocket(self) -> None:
        """Complete only the handshake needed to prove Gateway admission."""
        client_key = self.headers.get("Sec-WebSocket-Key", "")
        accept = base64.b64encode(
            hashlib.sha1(  # noqa: S324 - mandated by the WebSocket protocol
                (client_key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()
            ).digest()
        ).decode()
        self.send_response(101)
        self.send_header("Upgrade", "websocket")
        self.send_header("Connection", "Upgrade")
        self.send_header("Sec-WebSocket-Accept", accept)
        self.end_headers()
        self.close_connection = True

    def log_message(self, _format: str, *_args: object) -> None:
        """Avoid logging request data from the credential-bearing test flow."""


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", 8000), IdentityEchoHandler).serve_forever()
