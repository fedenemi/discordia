"""Share HTTP, validation and webhook plumbing between the local payment-provider mocks.

The Mercado Pago and PayPal mocks imitate different provider contracts, so their
records, error shapes and signatures live in their own modules. This module holds
only the mechanics both need: bounded request parsing, response writing, input
validation helpers, and background webhook delivery with a short retry. It owns no
provider state and never contacts a real provider.
"""

import json
import sys
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlencode, urlsplit, urlunsplit

MAX_BODY_BYTES = 64 * 1024
WEBHOOK_ATTEMPTS = 3
PAGE_STYLE = "body{font-family:sans-serif;max-width:32rem;margin:2rem auto;padding:0 1rem}"


class MockError(Exception):
    """Carry a status, message and optional provider error details to the HTTP boundary.

    Each provider handler renders this in its own documented error shape, so the
    validation helpers below stay provider-neutral.
    """

    def __init__(
        self, status: int, message: str, code: str | None = None, issue: str | None = None
    ) -> None:
        super().__init__(message)
        self.status = status
        self.message = message
        self.code = code
        self.issue = issue


def http_url(value: object, field: str, required: bool = False) -> str | None:
    """Accept only absolute HTTP(S) URLs for redirects and webhook targets.

    Real providers require public HTTPS webhook URLs. The mocks also accept plain HTTP
    so Compose names such as ``http://users:8000`` work; that is a local convenience,
    not a property a production integration may rely on. Whitespace and control
    characters are refused because they could split a redirect's Location header.
    """
    if value in (None, "") and not required:
        return None
    unsafe = not isinstance(value, str) or any(ord(character) < 33 for character in value)
    parts = None if unsafe else urlsplit(value)
    if parts is None or parts.scheme not in ("http", "https") or not parts.netloc:
        raise MockError(400, f"{field} must be an absolute http(s) URL")
    return value


def positive_number(value: object, field: str) -> float:
    """Reject booleans, strings and non-positive amounts before any record exists."""
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value <= 0:
        raise MockError(400, f"{field} must be a positive number")
    return value


def positive_integer(value: object, field: str, maximum: int | None = None) -> int:
    """Validate quantities, counts and billing frequencies as bounded JSON integers."""
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise MockError(400, f"{field} must be a positive integer")
    if maximum is not None and value > maximum:
        raise MockError(400, f"{field} must be at most {maximum}")
    return value


def text(value: object, field: str, required: bool = False, limit: int = 256) -> str:
    """Return a bounded string field, or an empty string when it is optional."""
    if value in (None, "") and not required:
        return ""
    if not isinstance(value, str) or not value or len(value) > limit:
        raise MockError(400, f"{field} must be a string of 1 to {limit} characters")
    return value


def with_query(url: str, values: dict) -> str:
    """Append query values without discarding parameters the caller already set."""
    parts = urlsplit(url)
    query = "&".join(filter(None, [parts.query, urlencode(values)]))
    return urlunsplit(parts._replace(query=query))


def log(message: str) -> None:
    """Write one operational line without URLs, tokens, payer data or secrets."""
    print(message, file=sys.stderr, flush=True)


class WebhookSender:
    """Deliver provider webhooks in the background with a short bounded retry.

    Delivery starts only after the mock stored the state change and runs outside the
    request, like the providers, so a slow consumer never blocks a checkout page.
    Real providers keep retrying for hours or days; the mocks stop after three
    attempts and expose replay routes instead. Delivery is at least once: an event
    can arrive more than once, and consumers must deduplicate against the state they
    fetch from the provider rather than trusting the notification body.
    """

    def __init__(self, timeout_seconds: float = 5, retry_seconds: float = 1) -> None:
        self.timeout_seconds = timeout_seconds
        self.retry_seconds = retry_seconds

    def send(self, target: str | None, body: bytes, sign: Callable[[], dict], label: str) -> None:
        """Queue one delivery; ``sign`` builds fresh headers for every attempt."""
        if target is None:
            return
        arguments = (target, body, sign, label)
        threading.Thread(target=self._deliver, args=arguments, daemon=True).start()

    def _deliver(self, target: str, body: bytes, sign: Callable[[], dict], label: str) -> None:
        for attempt in range(1, WEBHOOK_ATTEMPTS + 1):
            status = self._post(target, body, sign())
            log(f"webhook {label} attempt {attempt}: {status or 'unreachable'}")
            if status is not None and 200 <= status < 300:
                return
            if attempt < WEBHOOK_ATTEMPTS:
                time.sleep(self.retry_seconds * attempt)

    def _post(self, target: str, body: bytes, headers: dict) -> int | None:
        headers = {"Content-Type": "application/json", **headers}
        request = urllib.request.Request(target, data=body, headers=headers, method="POST")
        try:
            with urllib.request.urlopen(request, timeout=self.timeout_seconds) as response:
                return response.status
        except urllib.error.HTTPError as error:
            error.close()
            return error.code
        except OSError:
            return None


class MockHandler(BaseHTTPRequestHandler):
    """Parse bounded requests and write responses; subclasses supply routes and errors.

    Subclasses implement ``route_get``/``route_post``/``route_put`` with a parsed URL
    and ``error_payload`` for their provider's error shape. Any ``MockError`` raised
    while routing becomes that payload with the error's status.
    """

    def log_message(self, _format: str, *_args: object) -> None:
        """Keep tokens, references and redirect URLs out of default request logs."""

    def do_GET(self) -> None:
        self._dispatch(self.route_get)

    def do_POST(self) -> None:
        self._dispatch(self.route_post)

    def do_PUT(self) -> None:
        self._dispatch(self.route_put)

    def route_get(self, url) -> None:
        raise MockError(404, "resource not found")

    def route_post(self, url) -> None:
        raise MockError(404, "resource not found")

    def route_put(self, url) -> None:
        raise MockError(404, "resource not found")

    def error_payload(self, error: MockError) -> dict:
        raise NotImplementedError

    def _dispatch(self, route) -> None:
        try:
            route(urlsplit(self.path))
        except MockError as error:
            self.send_json(error.status, self.error_payload(error))

    def read_body(self) -> bytes:
        """Read a bounded, length-delimited body; chunked uploads are refused."""
        if self.headers.get("Transfer-Encoding"):
            raise MockError(400, "chunked bodies are not supported")
        try:
            size = int(self.headers.get("Content-Length", "0"))
        except ValueError as error:
            raise MockError(400, "invalid Content-Length") from error
        if not 0 <= size <= MAX_BODY_BYTES:
            raise MockError(413, "request body is too large")
        self.connection.settimeout(5)
        return self.rfile.read(size)

    def json_body(self, required: bool = True) -> dict:
        """Parse a JSON object body; an empty optional body becomes ``{}``."""
        raw = self.read_body()
        if not raw and not required:
            return {}
        try:
            body = json.loads(raw or b"null")
        except (UnicodeDecodeError, json.JSONDecodeError) as error:
            raise MockError(400, "body must be JSON") from error
        if not isinstance(body, dict):
            raise MockError(400, "body must be a JSON object")
        return body

    def form_value(self, name: str) -> str:
        """Read one field from an HTML form submission."""
        return parse_qs(self.read_body().decode(errors="replace")).get(name, [""])[0]

    def send_json(self, status: int, payload: dict) -> None:
        self._send(status, json.dumps(payload).encode(), "application/json")

    def send_page(self, status: int, body: str) -> None:
        document = f"<!doctype html><meta charset=utf-8><style>{PAGE_STYLE}</style>{body}"
        self._send(status, document.encode(), "text/html; charset=utf-8")

    def send_redirect(self, location: str) -> None:
        self.send_response(303)
        self.send_header("Location", location)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def send_empty(self, status: int) -> None:
        self.send_response(status)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _send(self, status: int, body: bytes, content_type: str) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'")
        self.end_headers()
        self.wfile.write(body)


def serve(handler: type[MockHandler], mock: object) -> None:
    """Run one mock on the container port until the process is stopped."""
    server = ThreadingHTTPServer(("0.0.0.0", 8000), handler)
    server.mock = mock
    server.serve_forever()
