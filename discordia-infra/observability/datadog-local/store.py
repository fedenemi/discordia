"""Cache the narrow Datadog contract used by Discordia's local development stack.

This is disposable derived data, not an analytics owner or a Datadog replacement.
Owners reconcile their persisted 90-day history after a restart. No user/community
identifiers, external credentials or message content are accepted. One lock makes
gauge replacement and single-use grant consumption atomic across HTTP threads.
"""

import hashlib
import hmac
import re
import secrets
import threading
import time
from datetime import datetime, timedelta, timezone

METRICS = {
    "discordia.usage.active_users_daily": "discordia-users",
    "discordia.usage.servers_created_daily": "discordia-servers",
    "discordia.usage.messages_sent_daily": "discordia-communications",
}


class InvalidRequest(Exception):
    """Reject unsupported payloads without returning their contents."""


class Unauthorized(Exception):
    """Reject missing, expired, forged or already-consumed credentials."""


class LocalMetrics:
    """Bound in-memory gauges and embed sessions to the local development contract."""

    def __init__(self, credential, environment):
        if environment != "development":
            raise ValueError("The Datadog emulator is available only in development")
        if not re.fullmatch(r"[0-9a-f]{64}", credential):
            raise ValueError("Generate a disposable Datadog local credential first")
        self._credential = credential.encode()
        self._points = {}
        self._nonces = {}
        self._sessions = {}
        self._lock = threading.Lock()

    def ingest(self, credential, payload):
        """Validate all points before atomic replacement, never increment on retries."""
        if not hmac.compare_digest(credential.encode(), self._credential):
            raise Unauthorized
        if not isinstance(payload, dict) or set(payload) != {"series"}:
            raise InvalidRequest
        series = payload["series"]
        if not isinstance(series, list) or not 1 <= len(series) <= 3:
            raise InvalidRequest
        today = datetime.now(timezone.utc).replace(
            hour=0, minute=0, second=0, microsecond=0
        )
        lower, upper = (
            int((today - timedelta(days=89)).timestamp()),
            int(today.timestamp()),
        )
        points = {}
        for item in series:
            points.update(self._validate_series(item, lower, upper))
        with self._lock:
            self._points = {
                key: value for key, value in self._points.items() if key[1] >= lower
            }
            self._points.update(points)

    def _validate_series(self, item, lower, upper):
        """Accept only the three content-free gauges and their exact stable tags."""
        if not isinstance(item, dict) or set(item) != {
            "metric",
            "type",
            "tags",
            "points",
        }:
            raise InvalidRequest
        metric = item["metric"]
        if not isinstance(metric, str) or metric not in METRICS or item["type"] != 3:
            raise InvalidRequest
        tags = item["tags"]
        if not isinstance(tags, list) or sorted(tags) != sorted(
            [f"service:{METRICS[metric]}", "env:development"]
        ):
            raise InvalidRequest
        if not isinstance(item["points"], list) or not 1 <= len(item["points"]) <= 90:
            raise InvalidRequest
        values = {}
        for point in item["points"]:
            if not isinstance(point, dict) or set(point) != {"timestamp", "value"}:
                raise InvalidRequest
            timestamp, value = point["timestamp"], point["value"]
            if (
                type(timestamp) is not int
                or not lower <= timestamp <= upper
                or timestamp % 86400
                or type(value) is not int
                or not 0 <= value <= 2**53 - 1
            ):
                raise InvalidRequest
            values[metric, timestamp] = value
        return values

    def consume_grant(self, query):
        """Verify HMAC and consume a fresh nonce before creating an iframe session.

        The signed URL is valid once for 30 minutes, matching Datadog's login
        contract. Our disposable iframe session also lasts 30 minutes; no cookie,
        browser storage or third-party-cookie exception is required.
        """
        if set(query) != {"token", "nonce", "ts"} or any(
            len(v) != 1 for v in query.values()
        ):
            raise Unauthorized
        token, nonce, timestamp = (query[key][0] for key in ["token", "nonce", "ts"])
        if (
            not re.fullmatch(r"[0-9a-f]{64}", token)
            or not re.fullmatch(r"[0-9a-f]{32}", nonce)
            or not re.fullmatch(r"\d{1,12}", timestamp)
        ):
            raise Unauthorized
        now = time.time()
        if not now - 1800 < int(timestamp) <= now + 30:
            raise Unauthorized
        expected = hmac.new(
            self._credential, f"{nonce}|{timestamp}".encode(), hashlib.sha256
        ).hexdigest()
        if not hmac.compare_digest(token, expected):
            raise Unauthorized
        with self._lock:
            self._expire_sessions(now)
            if nonce in self._nonces or len(self._sessions) >= 4096:
                raise Unauthorized
            self._nonces[nonce] = int(timestamp) + 1800
            session = secrets.token_urlsafe(32)
            self._sessions[session] = now + 1800
            return session

    def _expire_sessions(self, now):
        """Release expired nonce/session entries while holding the caller's lock."""
        self._nonces = {
            key: expiry for key, expiry in self._nonces.items() if expiry > now
        }
        self._sessions = {
            key: expiry for key, expiry in self._sessions.items() if expiry > now
        }

    def snapshot(self, session):
        """Return bounded aggregate points only to a still-valid iframe session."""
        with self._lock:
            self._expire_sessions(time.time())
            if session not in self._sessions:
                raise Unauthorized
            return {
                metric: [
                    {"timestamp": timestamp, "value": value}
                    for (name, timestamp), value in sorted(self._points.items())
                    if name == metric
                ]
                for metric in METRICS
            }
