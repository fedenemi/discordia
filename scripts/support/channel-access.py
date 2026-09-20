"""Provide the Servers channel-access contract inside an isolated runtime proof.

DIS-134 needs to exercise Communications' authorization boundary before the real
DIS-150 provider is merged. This fixture implements only the versioned request shape,
permission distinction, and internal-service credential required by that proof. It is
not a production authorization service and is reachable only in the temporary Compose
network created by the assertion script.
"""

from __future__ import annotations

import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


class ChannelAccessHandler(BaseHTTPRequestHandler):
    """Fail closed except for one configured test identity and resource tuple.

    View admission deliberately does not require ``server_id`` because the WebSocket
    subscribe command does not carry it. Send admission does require the matching
    server and channel. Both permissions require the shared service credential, which
    proves Communications cannot call the internal endpoint as an anonymous client.
    """

    protocol_version = "HTTP/1.1"

    def do_GET(self) -> None:
        """Expose only the health route used by Compose."""
        if self.path == "/health":
            self._respond(200, {"status": "ok"})
        else:
            self._respond(404, {"allowed": False})

    def do_POST(self) -> None:
        """Validate the internal decision request and return only ``allowed``.

        The fixture compares Gateway-confirmed user identity supplied by Communications
        with fixed environment values; it never accepts identity from the public
        WebSocket directly. Malformed input and unknown permissions fail closed without
        reflecting submitted values or the internal credential.
        """
        if self.path != "/internal/v1/channel-access-decisions":
            self._respond(404, {"allowed": False})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            payload = json.loads(self.rfile.read(length))
        except (ValueError, json.JSONDecodeError):
            self._respond(400, {"allowed": False})
            return

        allowed = (
            payload.get("user_id") == os.environ["TEST_ALLOWED_USER_ID"]
            and payload.get("channel_id") == os.environ["TEST_ALLOWED_CHANNEL_ID"]
            and payload.get("permission") in {"view_channels", "send_messages"}
            and (
                payload.get("permission") == "view_channels"
                or payload.get("server_id") == os.environ["TEST_ALLOWED_SERVER_ID"]
            )
            and self.headers.get("X-Service-Authorization")
            == os.environ["TEST_SERVICE_CREDENTIAL"]
        )
        self._respond(200, {"allowed": allowed})

    def _respond(self, status: int, payload: dict[str, object]) -> None:
        """Write the minimal contract response without echoing request material.

        Fixed-size result shapes keep authorization identifiers and credentials out of
        the response and make the isolated probe assert the same surface as the real
        Servers endpoint.
        """
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, _format: str, *_args: object) -> None:
        """Suppress request logging so the service credential never reaches test logs."""


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", 8000), ChannelAccessHandler).serve_forever()
