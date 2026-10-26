"""Serve an opt-in, loopback-published Datadog emulator without external assets.

The fixed ingestion route accepts Discordia's gauge contract. The dashboard requires
a signed one-use URL; its JSON reads use a temporary token held inside the iframe.
Request paths are never logged because embed query strings contain credentials.
"""

import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from store import InvalidRequest, LocalMetrics, Unauthorized

ASSETS = Path(__file__).parent


class Handler(BaseHTTPRequestHandler):
    """Keep intake and temporary iframe access private, bounded and non-cacheable."""

    server_version = "DiscordiaLocalMetrics"

    def log_message(self, *_args):
        """Never log bearer credentials, signed URLs or rejected payloads."""

    def reply(self, status, body, content_type="application/json"):
        """Confine frames to local developer pages and assets to this origin."""
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'none'; script-src 'self'; "
            "style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; "
            "form-action 'none'; frame-ancestors http://localhost:* http://127.0.0.1:*",
        )
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        """Bound intake size and translate contract errors into safe responses."""
        if self.path != "/api/v2/series":
            self.reply(404, b"{}")
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 65536 or self.headers.get("Transfer-Encoding"):
                raise InvalidRequest
            payload = json.loads(self.rfile.read(length))
            self.server.metrics.ingest(self.headers.get("DD-API-KEY", ""), payload)
        except Unauthorized:
            self.reply(403, b'{"error":"Authentication required"}')
        except (InvalidRequest, ValueError, TypeError):
            self.reply(400, b'{"error":"Invalid aggregate payload"}')
        else:
            self.reply(202, b'{"errors":[]}')

    def do_GET(self):
        """Expose no public metric data; assets contain no credentials or metrics."""
        url = urlsplit(self.path)
        try:
            if url.path == "/health/live":
                self.reply(200, b'{"status":"ok"}')
            elif url.path == "/dash/local":
                session = self.server.metrics.consume_grant(
                    parse_qs(url.query, keep_blank_values=True)
                )
                page = (
                    (ASSETS / "dashboard.html")
                    .read_text()
                    .replace("__SESSION__", session)
                )
                self.reply(200, page.encode(), "text/html; charset=utf-8")
            elif url.path == "/api/metrics":
                authorization = self.headers.get("Authorization", "")
                session = (
                    authorization.removeprefix("Bearer ")
                    if authorization.startswith("Bearer ")
                    else ""
                )
                self.reply(
                    200, json.dumps(self.server.metrics.snapshot(session)).encode()
                )
            elif url.path in {"/dashboard.js", "/dashboard.css"} and not url.query:
                mime = "text/javascript" if url.path.endswith(".js") else "text/css"
                self.reply(200, (ASSETS / url.path[1:]).read_bytes(), mime)
            else:
                self.reply(404, b"{}")
        except Unauthorized:
            self.reply(403, b'{"error":"Reload graphs to obtain a fresh signed URL"}')


def main():
    """Fail closed outside development before binding any HTTP listener."""
    metrics = LocalMetrics(
        os.environ.get("DATADOG_EMULATOR_CREDENTIAL", ""),
        os.environ.get("DISCORDIA_ENVIRONMENT", ""),
    )
    with ThreadingHTTPServer(("0.0.0.0", 8080), Handler) as server:
        server.metrics = metrics
        server.serve_forever()


if __name__ == "__main__":
    main()
