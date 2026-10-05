"""Validate the fixed v1 notification protocol at both socket and broker edges.

The browser and mobile clients send untrusted controls over the already-authenticated
WebSocket, while RabbitMQ carries Notifications-owned invalidation metadata. This
module keeps those boundaries strict and intentionally returns the original JSON
strings: UUIDs and signed-64 counters must not be coerced through Python numbers or
leak into user-visible message envelopes.
"""

from __future__ import annotations

import json
import re
from datetime import datetime
from uuid import UUID

_MAX_SIGNED_64 = 9_223_372_036_854_775_807
_UUID_PATTERN = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
_DECIMAL_PATTERN = re.compile(r"^(0|[1-9][0-9]*)$")
_UTC_MILLIS_PATTERN = re.compile(
    r"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$"
)
_CHANGED_KEY = "notifications.unread.changed.v1"
_CHECKPOINT_KEY = "notifications.unread.checkpoint.v1"
_CHANGES = {
    "channel_activity": {"channel_id"},
    "channel_read": {"channel_id", "recipient_user_id", "membership_id"},
    "mark_all_batch": {"recipient_user_id", "membership_id"},
    "membership": {"recipient_user_id", "membership_id"},
    "channel_fenced": {"channel_id"},
}
_RECOVERY_REASONS = {
    "source_gap",
    "queue_reset",
    "overflow",
    "publisher_stale",
    "provider_unavailable",
}
_ERROR_RETRYABILITY = {
    "invalid_scope": False,
    "scope_limit": False,
    "bad_request": False,
    "provider_unavailable": True,
    "feed_unavailable": True,
}


def _unique_object(pairs: list[tuple[str, object]]) -> dict[str, object]:
    """Reject duplicate keys so a signed or validated field cannot be overwritten."""
    result: dict[str, object] = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate JSON field")
        result[key] = value
    return result


def _reject_constant(_value: str) -> object:
    """Keep Python's non-standard NaN and Infinity extensions out of JSON input."""
    raise ValueError("invalid JSON constant")


def _decode(raw: bytes, limit: int) -> dict[str, object]:
    """Decode one bounded UTF-8 JSON object without accepting ambiguous keys."""
    if not isinstance(raw, bytes) or len(raw) > limit:
        raise ValueError("invalid or oversized JSON frame")
    try:
        value = json.loads(
            raw.decode("utf-8"),
            object_pairs_hook=_unique_object,
            parse_constant=_reject_constant,
        )
    except (UnicodeDecodeError, json.JSONDecodeError, RecursionError) as exc:
        raise ValueError("invalid JSON frame") from exc
    if not isinstance(value, dict):
        raise ValueError("JSON frame must be an object")
    return value


def _fields(
    value: dict[str, object],
    required: set[str],
    optional: set[str] | frozenset[str] = frozenset(),
) -> None:
    """Require an exact closed field set for the versioned wire contract."""
    keys = set(value)
    if not required <= keys or keys - required - optional:
        raise ValueError("invalid fields")


def _uuid(value: object) -> str:
    """Accept only canonical lower-case UUID text, never coerced JSON values."""
    if not isinstance(value, str) or not _UUID_PATTERN.fullmatch(value):
        raise ValueError("invalid UUID")
    try:
        if str(UUID(value)) != value:
            raise ValueError("invalid UUID")
    except ValueError as exc:
        raise ValueError("invalid UUID") from exc
    return value


def _counter(value: object, *, positive: bool = False) -> str:
    """Accept canonical decimal-string counters within the signed-64 protocol range."""
    if not isinstance(value, str) or not _DECIMAL_PATTERN.fullmatch(value):
        raise ValueError("invalid counter")
    number = int(value)
    if number > _MAX_SIGNED_64 or (positive and number == 0):
        raise ValueError("counter out of range")
    return value


def _server_ids(value: object) -> list[object]:
    """Validate a unique, bounded server page without normalizing its wire values."""
    if not isinstance(value, list) or not 1 <= len(value) <= 100:
        raise ValueError("invalid server page")
    canonical = [_uuid(item) for item in value]
    if len(set(canonical)) != len(canonical):
        raise ValueError("duplicate server scope")
    return value


def _validate_client_control(value: dict[str, object]) -> None:
    kind = value.get("type")
    if not isinstance(kind, str):
        raise ValueError("unsupported client control")
    if kind in {"notification.subscribe.v1", "notification.unsubscribe.v1"}:
        _fields(value, {"type", "request_id", "generation", "server_ids"})
        _uuid(value["request_id"])
        _counter(value["generation"])
        _server_ids(value["server_ids"])
        return
    if kind == "notification.ack.v1":
        _fields(
            value,
            {"type", "subscription_id", "delivery_seq"},
            {"publisher_epoch", "heartbeat_seq"},
        )
        _uuid(value["subscription_id"])
        _counter(value["delivery_seq"])
        has_epoch = "publisher_epoch" in value
        has_sequence = "heartbeat_seq" in value
        if has_epoch != has_sequence:
            raise ValueError("incomplete checkpoint acknowledgement")
        if has_epoch:
            _uuid(value["publisher_epoch"])
            _counter(value["heartbeat_seq"], positive=True)
        return
    if kind == "notification.resync.v1":
        _fields(value, {"type", "subscription_id"}, {"server_ids", "all"})
        _uuid(value["subscription_id"])
        has_ids = "server_ids" in value
        has_all = "all" in value
        if has_ids == has_all:
            raise ValueError("resync requires exactly one scope selector")
        if has_ids:
            _server_ids(value["server_ids"])
        elif value["all"] is not True:
            raise ValueError("invalid all-scope resync")
        return
    raise ValueError("unsupported client control")


def _validate_server_control(value: dict[str, object]) -> None:
    kind = value.get("type")
    if not isinstance(kind, str):
        raise ValueError("unsupported server control")
    if kind in {"notification.ready.v1", "notification.unsubscribed.v1"}:
        _fields(value, {"type", "request_id", "subscription_id", "generation", "server_ids"})
        _uuid(value["request_id"])
        _uuid(value["subscription_id"])
        _counter(value["generation"])
        _server_ids(value["server_ids"])
        return
    if kind in {"notification.invalidate.v1", "notification.scope_revoked.v1"}:
        _fields(value, {"type", "subscription_id", "server_id", "delivery_seq"})
        _uuid(value["subscription_id"])
        _uuid(value["server_id"])
        _counter(value["delivery_seq"], positive=True)
        return
    if kind == "notification.recovery_required.v1":
        _validate_recovery(value)
        return
    if kind == "notification.heartbeat.v1":
        _validate_heartbeat(value)
        return
    if kind == "notification.error.v1":
        _validate_error(value)
        return
    raise ValueError("unsupported server control")


def _validate_recovery(value: dict[str, object]) -> None:
    """Validate one server recovery selector and its safe reason."""
    _fields(
        value,
        {"type", "subscription_id", "reason", "delivery_seq"},
        {"server_ids", "all"},
    )
    _uuid(value["subscription_id"])
    _counter(value["delivery_seq"], positive=True)
    reason = value["reason"]
    if not isinstance(reason, str) or reason not in _RECOVERY_REASONS:
        raise ValueError("invalid recovery reason")
    has_ids = "server_ids" in value
    has_all = "all" in value
    if has_ids == has_all:
        raise ValueError("recovery requires exactly one scope selector")
    if has_ids:
        _server_ids(value["server_ids"])
    elif value["all"] is not True:
        raise ValueError("invalid all-scope recovery")


def _validate_heartbeat(value: dict[str, object]) -> None:
    """Validate one source heartbeat without accepting JSON booleans as counters."""
    _fields(
        value,
        {
            "type",
            "subscription_id",
            "publisher_epoch",
            "heartbeat_seq",
            "delivery_seq",
            "healthy",
        },
    )
    _uuid(value["subscription_id"])
    _uuid(value["publisher_epoch"])
    _counter(value["heartbeat_seq"], positive=True)
    _counter(value["delivery_seq"])
    if type(value["healthy"]) is not bool:
        raise ValueError("invalid heartbeat health")


def _validate_error(value: dict[str, object]) -> None:
    """Validate fixed error retryability and keep requested scopes private by default."""
    _fields(value, {"type", "request_id", "code", "retryable"}, {"server_id"})
    _uuid(value["request_id"])
    code = value["code"]
    if not isinstance(code, str) or code not in _ERROR_RETRYABILITY:
        raise ValueError("invalid error code")
    expected_retryable = _ERROR_RETRYABILITY[code]
    if type(value["retryable"]) is not bool or value["retryable"] is not expected_retryable:
        raise ValueError("invalid error retryability")
    if code == "invalid_scope":
        if "server_id" not in value:
            raise ValueError("invalid scope error requires a requested scope")
        _uuid(value["server_id"])
    elif "server_id" in value:
        raise ValueError("scope is private on this error")


def parse_notification_control(raw: bytes, *, direction: str) -> dict[str, object]:
    """Validate a v1 WebSocket control in one direction and preserve its JSON shape.

    Strict closed fields stop clients from supplying identity, credentials, or unread
    values and stop future accidental wire extensions from changing meaning in v1.
    The router uses the byte limit before parsing, then closes an uncorrelated invalid
    control with policy code 1008; a valid request UUID permits a safe error envelope.
    """
    value = _decode(raw, 8 * 1024)
    if direction == "client":
        _validate_client_control(value)
    elif direction == "server":
        _validate_server_control(value)
    else:
        raise ValueError("invalid control direction")
    return value


def extract_request_id(raw: bytes) -> str | None:
    """Return a canonical request correlation only from an unambiguous JSON object."""
    try:
        value = _decode(raw, 8 * 1024)
        return _uuid(value.get("request_id"))
    except ValueError:
        return None


def _validate_timestamp(value: object) -> None:
    """Require RFC3339 UTC with exactly millisecond precision and a Z suffix."""
    if not isinstance(value, str) or not _UTC_MILLIS_PATTERN.fullmatch(value):
        raise ValueError("invalid event timestamp")
    try:
        datetime.strptime(value, "%Y-%m-%dT%H:%M:%S.%fZ")
    except ValueError as exc:
        raise ValueError("invalid event timestamp") from exc


def _validate_checkpoint_payload(payload: dict[str, object]) -> None:
    """Validate the source heartbeat used for freshness and catch-up health."""
    _fields(
        payload,
        {"publisher_epoch", "heartbeat_seq", "caught_up", "oldest_pending_ms"},
    )
    _uuid(payload["publisher_epoch"])
    _counter(payload["heartbeat_seq"], positive=True)
    if type(payload["caught_up"]) is not bool:
        raise ValueError("invalid checkpoint status")
    age = payload["oldest_pending_ms"]
    if type(age) is not int or not 0 <= age <= 60_000:
        raise ValueError("invalid pending age")


def _validate_changed_payload(payload: dict[str, object]) -> None:
    """Reject changed-event scopes that do not match their fixed v1 shape."""
    _fields(
        payload,
        {"change", "server_id", "scope_epoch", "scope_revision"},
        {"channel_id", "recipient_user_id", "membership_id"},
    )
    change = payload["change"]
    if not isinstance(change, str) or change not in _CHANGES:
        raise ValueError("invalid change type")
    expected_optional = _CHANGES[change]
    present_optional = set(payload) & {"channel_id", "recipient_user_id", "membership_id"}
    if present_optional != expected_optional:
        raise ValueError("invalid change fields")
    _uuid(payload["server_id"])
    _uuid(payload["scope_epoch"])
    _counter(payload["scope_revision"], positive=True)
    for field in expected_optional:
        _uuid(payload[field])


def parse_unread_event(raw: bytes, *, routing_key: str) -> dict[str, object]:
    """Validate one broker envelope before it enters socket authorization or fan-out.

    The routing key selects the strict payload contract and the exact envelope type
    must match it. Decoding enforces per-kind byte caps before private or credential
    fields can reach recipient selection.
    """
    if routing_key == _CHANGED_KEY:
        limit = 4 * 1024
    elif routing_key == _CHECKPOINT_KEY:
        limit = 1 * 1024
    else:
        raise ValueError("unsupported unread routing key")
    value = _decode(raw, limit)
    _fields(value, {"id", "type", "occurred_at", "payload"})
    _uuid(value["id"])
    if value["type"] != routing_key:
        raise ValueError("routing key and event type differ")
    _validate_timestamp(value["occurred_at"])
    payload = value["payload"]
    if not isinstance(payload, dict):
        raise ValueError("invalid event payload")
    if routing_key == _CHECKPOINT_KEY:
        _validate_checkpoint_payload(payload)
    else:
        _validate_changed_payload(payload)
    return value
