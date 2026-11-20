"""Admit the two content-free private-call ringing events in the strict outbox validator.

A private call rings only on sockets that are open, so a callee whose app is hidden
or closed never hears it. Notifications can ring that device through push, but only
if it learns that a call started ringing and when it stopped. This step lets the
call write stage ``communications.private_call_ringing.v1`` and
``communications.private_call_ring_ended.v1`` rows in ``message_outbox``.

Like the direct-message event, both rules forbid ``server_id`` and ``channel_id``:
a private row can never be matched, purged or acknowledged by a channel or server
deletion. Their payloads admit only call, conversation and participant identifiers,
the ring dates and the closed outcome list. Endpoint IDs, leases, the start
``request_id`` and any negotiation data are rejected by ``additionalProperties:
false``, so the outbox cannot become a second copy of call-control state. Existing
rows remain valid; no data is rewritten and no index or runtime privilege is added.
"""

from copy import deepcopy

from pymongo.asynchronous.database import AsyncDatabase

from app.db.migrations.versions.v0011_message_mentions import _replace_known_validator
from app.db.migrations.versions.v0015_direct_message_events import (
    MESSAGE_OUTBOX_VALIDATOR as PREVIOUS_OUTBOX_VALIDATOR,
)

VERSION = "0017_private_call_ring_events"
DESCRIPTION = "admit content-free private-call ringing events in the outbox"

_UUID = {"bsonType": "binData"}
_DATE = {"bsonType": "date"}
_CALL_IDENTIFIERS = ("call_id", "conversation_id", "caller_id", "callee_id")
RINGING_EVENT_TYPE = "communications.private_call_ringing.v1"
RING_ENDED_EVENT_TYPE = "communications.private_call_ring_ended.v1"
RING_OUTCOMES = (
    "answered",
    "rejected",
    "cancelled",
    "no_answer",
    "disconnected",
    "transport_unavailable",
)


def _payload(extra: dict[str, object]) -> dict[str, object]:
    """Build one strict payload rule: the four call identifiers plus ``extra``."""
    return {
        "bsonType": "object",
        "additionalProperties": False,
        "required": [*_CALL_IDENTIFIERS, *extra],
        "properties": {**dict.fromkeys(_CALL_IDENTIFIERS, _UUID), **extra},
    }


PRIVATE_CALL_RINGING_PAYLOAD = _payload({"started_at": _DATE, "ring_deadline": _DATE})
PRIVATE_CALL_RING_ENDED_PAYLOAD = _payload(
    {"outcome": {"enum": list(RING_OUTCOMES)}, "ended_at": _DATE}
)

MESSAGE_OUTBOX_VALIDATOR: dict[str, object] = deepcopy(PREVIOUS_OUTBOX_VALIDATOR)
_OUTBOX_SCHEMA = MESSAGE_OUTBOX_VALIDATOR["$jsonSchema"]
for _event_type, _event_payload in (
    (RINGING_EVENT_TYPE, PRIVATE_CALL_RINGING_PAYLOAD),
    (RING_ENDED_EVENT_TYPE, PRIVATE_CALL_RING_ENDED_PAYLOAD),
):
    _OUTBOX_SCHEMA["properties"]["event_type"]["enum"].append(_event_type)
    _OUTBOX_SCHEMA["allOf"][0]["oneOf"].append(
        {
            "not": {"anyOf": [{"required": ["server_id"]}, {"required": ["channel_id"]}]},
            "properties": {
                "event_type": {"enum": [_event_type]},
                "payload": _event_payload,
            },
        }
    )


async def upgrade(database: AsyncDatabase) -> None:
    """Widen the outbox validator once, rejecting unknown concurrent definitions.

    MongoDB validator changes are not transactional, so a retry accepts the final
    definition as a no-op. Apply this before deploying writers that stage ringing
    events: the previous validator rejects their rows, which would abort the call
    write they share a transaction with. Older writers never produce such rows, so
    the wider validator is safe to apply first.
    """
    await _replace_known_validator(
        database,
        collection="message_outbox",
        previous=PREVIOUS_OUTBOX_VALIDATOR,
        expected=MESSAGE_OUTBOX_VALIDATOR,
    )
