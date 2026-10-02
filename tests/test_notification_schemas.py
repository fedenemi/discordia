"""T1 / AC1, AC6: strict pinned wire parsing, including UTF-8 byte bounds."""

import hashlib
import json
from copy import deepcopy
from uuid import uuid4

import pytest

from app.modules.realtime.notification_schemas import (
    parse_notification_control,
    parse_unread_event,
)
from tests.unread_support import FIXTURES, changed, checkpoint, command, fixture_json, wire

MANIFEST = fixture_json("manifest.json")["fixtures"]
PARSER_CASES = [
    case
    for case in MANIFEST
    if case["boundary"]
    not in {
        "Existing Notifications HTTP snapshot",
        "Communications recipient filtering",
        "Communications to Servers authorization",
    }
]


def parse_case(case, raw):
    boundary = case["boundary"]
    if boundary.startswith("WebSocket"):
        direction = "client" if "client" in boundary else "server"
        return parse_notification_control(raw, direction=direction)
    return parse_unread_event(raw, routing_key="notifications.unread.changed.v1")


def test_pinned_fixture_provenance():
    provenance = fixture_json("provenance.json")
    assert provenance["revision"] == "ae630383c8287a2204487adbb9fda75be6c3a359"
    for name, expected in provenance["sha256"].items():
        assert hashlib.sha256((FIXTURES / name).read_bytes()).hexdigest() == expected, name
    assert {c["path"] for c in MANIFEST} <= set(provenance["sha256"])
    assert "timelines.json" in provenance["sha256"]


@pytest.mark.parametrize("case", PARSER_CASES, ids=lambda case: case["path"])
def test_manifest_wire_cases(case):
    raw = (FIXTURES / case["path"]).read_bytes()
    if case["expected"] == "reject":
        with pytest.raises(ValueError):
            parse_case(case, raw)
    elif "checkpoint" in case["path"]:
        result = parse_unread_event(raw, routing_key="notifications.unread.checkpoint.v1")
        assert result == json.loads(raw)
    else:
        assert parse_case(case, raw) == json.loads(raw)


@pytest.mark.parametrize(
    "value", [0, 1, True, None, "-1", "+1", "1.0", "1e2", " 1", "9223372036854775808"]
)
@pytest.mark.parametrize("field", ["generation", "delivery_seq", "heartbeat_seq", "scope_revision"])
def test_counters_reject_noncanonical_or_out_of_range_values(field, value):
    if field == "generation":
        payload = command()
        payload[field] = value
    elif field == "scope_revision":
        payload = changed()
        payload["payload"][field] = value
    else:
        payload = fixture_json("valid/client-ack.json")
        payload[field] = value
    with pytest.raises(ValueError):
        if field == "scope_revision":
            parse_unread_event(wire(payload), routing_key=payload["type"])
        else:
            parse_notification_control(wire(payload), direction="client")


@pytest.mark.parametrize("field", ["generation", "delivery_seq"])
def test_nonnegative_counters_accept_zero(field):
    payload = command() if field == "generation" else fixture_json("valid/client-ack-idle.json")
    payload[field] = "0"
    assert parse_notification_control(wire(payload), direction="client")[field] == "0"


@pytest.mark.parametrize("field", ["scope_revision", "heartbeat_seq"])
def test_positive_counters_reject_zero(field):
    event = changed() if field == "scope_revision" else checkpoint()
    event["payload"][field] = "0"
    with pytest.raises(ValueError):
        parse_unread_event(wire(event), routing_key=event["type"])


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("caught_up", None),
        ("oldest_pending_ms", "1"),
        ("oldest_pending_ms", None),
        ("oldest_pending_ms", True),
    ],
)
def test_checkpoint_types_are_strict(field, value):
    event = checkpoint()
    event["payload"][field] = value
    with pytest.raises(ValueError):
        parse_unread_event(wire(event), routing_key=event["type"])


@pytest.mark.parametrize("age", [-1, 60001, 1.5])
def test_checkpoint_pending_age_bounds(age):
    event = checkpoint()
    event["payload"]["oldest_pending_ms"] = age
    with pytest.raises(ValueError):
        parse_unread_event(wire(event), routing_key=event["type"])


@pytest.mark.parametrize(
    "raw", [b"[]", b"null", b"false", b"\xff", b'{"type":', b'{"type":"x","type":"y"}']
)
def test_strict_json_rejects_invalid_root_encoding_and_duplicate_keys(raw):
    with pytest.raises(ValueError):
        parse_notification_control(raw, direction="client")


def test_duplicate_json_key_cannot_pass_as_an_otherwise_valid_command():
    raw = wire(command()).replace(b'{"type":', b'{"type":"notification.subscribe.v1","type":', 1)
    with pytest.raises(ValueError):
        parse_notification_control(raw, direction="client")


@pytest.mark.parametrize(
    "timestamp",
    ["2026-10-01T12:00:00Z", "2026-10-01T12:00:00.000+00:00", "2026-10-01T12:00:00.000001Z"],
)
def test_event_time_requires_utc_z_and_millisecond_precision(timestamp):
    event = changed()
    event["occurred_at"] = timestamp
    with pytest.raises(ValueError):
        parse_unread_event(wire(event), routing_key=event["type"])


@pytest.mark.parametrize(
    ("name", "field", "value"),
    [
        ("server-heartbeat", "healthy", 1),
        ("server-heartbeat", "healthy", "true"),
        ("server-error", "retryable", 0),
        ("server-error", "code", "private_provider_error"),
        ("server-recovery-required", "all", 1),
        ("server-recovery-required", "reason", "private_event_detail"),
        ("server-invalidate", "delivery_seq", "0"),
        ("server-invalidate", "channel_id", str(uuid4())),
        ("server-invalidate", "has_unread", True),
    ],
)
def test_outbound_controls_reject_wrong_types_private_fields_and_open_enums(name, field, value):
    control = fixture_json(f"valid/{name}.json")
    control[field] = value
    with pytest.raises(ValueError):
        parse_notification_control(wire(control), direction="server")


def test_error_scope_identifier_is_present_only_for_invalid_scope():
    error = fixture_json("valid/server-error.json")
    del error["server_id"]
    with pytest.raises(ValueError):
        parse_notification_control(wire(error), direction="server")
    error["code"] = "bad_request"
    error["server_id"] = str(uuid4())
    with pytest.raises(ValueError):
        parse_notification_control(wire(error), direction="server")


@pytest.mark.parametrize("kind", ["subscribe", "unsubscribe"])
@pytest.mark.parametrize("size", [0, 101])
def test_subscription_page_bounds(kind, size):
    payload = command(kind=kind)
    payload["server_ids"] = [str(uuid4()) for _ in range(size)]
    with pytest.raises(ValueError):
        parse_notification_control(wire(payload), direction="client")


def test_duplicate_scopes_rejected_and_one_hundred_unique_scopes_accepted():
    payload = command()
    payload["server_ids"] *= 2
    with pytest.raises(ValueError):
        parse_notification_control(wire(payload), direction="client")
    payload["server_ids"] = [str(uuid4()) for _ in range(100)]
    assert parse_notification_control(wire(payload), direction="client") == payload


@pytest.mark.parametrize(
    "bad_uuid",
    ["NOT-A-UUID", "ABCDEFAB-CDEF-4ABC-8ABC-ABCDEFABCDEF", "10000000000040008000000000000001", 123],
)
def test_uuid_requires_canonical_lowercase_string(bad_uuid):
    payload = command()
    payload["request_id"] = bad_uuid
    with pytest.raises(ValueError):
        parse_notification_control(wire(payload), direction="client")


@pytest.mark.parametrize(
    "field", ["user_id", "recipient_user_id", "session_id", "token", "content", "has_unread"]
)
def test_client_cannot_supply_identity_credentials_or_unread_state(field):
    payload = command()
    payload[field] = "synthetic-forbidden-value"
    with pytest.raises(ValueError):
        parse_notification_control(wire(payload), direction="client")


@pytest.mark.parametrize("field", ["publisher_epoch", "heartbeat_seq"])
def test_ack_requires_both_source_fields_or_neither(field):
    payload = fixture_json("valid/client-ack.json")
    del payload[field]
    with pytest.raises(ValueError):
        parse_notification_control(wire(payload), direction="client")


@pytest.mark.parametrize("scope", [{}, {"all": False}, {"all": 1}, {"all": True, "server_ids": []}])
def test_resync_requires_exactly_one_scope_selector(scope):
    payload = fixture_json("valid/client-resync.json")
    payload.pop("server_ids", None)
    payload.pop("all", None)
    payload.update(scope)
    with pytest.raises(ValueError):
        parse_notification_control(wire(payload), direction="client")


@pytest.mark.parametrize(
    ("name", "field", "value"),
    [
        ("channel-activity", "recipient_user_id", str(uuid4())),
        ("channel-activity", "membership_id", str(uuid4())),
        ("channel-fence", "recipient_user_id", str(uuid4())),
        ("membership", "channel_id", str(uuid4())),
        ("mark-all-batch", "channel_id", str(uuid4())),
        ("channel-read", "membership_id", None),
        ("channel-read", "recipient_user_id", None),
    ],
)
def test_changed_event_conditional_fields(name, field, value):
    event = changed(name)
    if value is None:
        event["payload"].pop(field)
    else:
        event["payload"][field] = value
    with pytest.raises(ValueError):
        parse_unread_event(wire(event), routing_key=event["type"])


@pytest.mark.parametrize("name", ["channel-activity", "checkpoint"])
def test_routing_key_must_match_type(name):
    event = changed() if name == "channel-activity" else checkpoint()
    wrong = (
        "notifications.unread.checkpoint.v1"
        if name == "channel-activity"
        else "notifications.unread.changed.v1"
    )
    with pytest.raises(ValueError):
        parse_unread_event(wire(event), routing_key=wrong)


@pytest.mark.parametrize("boundary", ["client", "changed", "checkpoint"])
def test_wire_byte_limits_accept_exact_boundary_and_reject_larger_frames(boundary):
    limit = {"client": 8192, "changed": 4096, "checkpoint": 1024}[boundary]
    value = (
        command() if boundary == "client" else changed() if boundary == "changed" else checkpoint()
    )
    raw = wire(value)
    exact = raw + b" " * (limit - len(raw))

    def parse(data):
        if boundary == "client":
            return parse_notification_control(data, direction="client")
        return parse_unread_event(data, routing_key=value["type"])

    assert parse(exact) == value
    with pytest.raises(ValueError):
        parse(exact + b" ")
    # Multibyte characters in JSON strings must be counted as bytes, not codepoints.
    bad = deepcopy(value)
    bad["padding"] = "é" * (limit // 2)
    assert len(wire(bad)) > limit
    with pytest.raises(ValueError):
        parse(wire(bad))
