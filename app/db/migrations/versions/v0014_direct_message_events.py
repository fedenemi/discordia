"""Admit the content-free direct-message push event in the strict outbox validator.

Before this version every outbox row had to carry a ``server_id``, because all
events described server or channel activity. A direct message belongs to neither,
so this step moves the ``server_id`` requirement from the top level into each
existing community event rule and adds one rule for
``communications.direct_message_created.v1``. That rule forbids both community
identifiers: a private event can never be matched, purged or acknowledged by
channel or server deletion, and a community event can never omit its scope.

The private payload admits only identifiers, a positive decimal-string sequence
and the creation date. Message text, retry digests and client attempt IDs are
rejected by ``additionalProperties: false``, so the outbox cannot become a second
copy of private content. Existing rows already carry ``server_id`` and remain
valid; no data is rewritten and no index or runtime privilege is added.
"""

from copy import deepcopy

from pymongo.asynchronous.database import AsyncDatabase

from app.db.migrations.versions.v0001_message_storage import (
    _assert_collection_definition,
    _collection_options,
)
from app.db.migrations.versions.v0011_message_mentions import (
    MESSAGE_OUTBOX_VALIDATOR as PREVIOUS_OUTBOX_VALIDATOR,
)

VERSION = "0014_direct_message_events"
DESCRIPTION = "admit content-free direct-message created events in the outbox"

_UUID = {"bsonType": "binData"}
_EVENT_TYPE = "communications.direct_message_created.v1"

DIRECT_MESSAGE_CREATED_PAYLOAD: dict[str, object] = {
    "bsonType": "object",
    "additionalProperties": False,
    "required": [
        "conversation_id",
        "message_id",
        "author_id",
        "recipient_id",
        "sequence",
        "created_at",
    ],
    "properties": {
        "conversation_id": _UUID,
        "message_id": _UUID,
        "author_id": _UUID,
        "recipient_id": _UUID,
        "sequence": {"bsonType": "string", "pattern": r"^[1-9][0-9]{0,18}$"},
        "created_at": {"bsonType": "date"},
    },
}

MESSAGE_OUTBOX_VALIDATOR: dict[str, object] = deepcopy(PREVIOUS_OUTBOX_VALIDATOR)
_OUTBOX_SCHEMA = MESSAGE_OUTBOX_VALIDATOR["$jsonSchema"]
_OUTBOX_SCHEMA["required"].remove("server_id")
_OUTBOX_SCHEMA["properties"]["event_type"]["enum"].append(_EVENT_TYPE)
_EVENT_RULES = _OUTBOX_SCHEMA["allOf"][0]["oneOf"]
for _rule in _EVENT_RULES:
    _rule["required"] = [*_rule.get("required", []), "server_id"]
_EVENT_RULES.append(
    {
        "not": {"anyOf": [{"required": ["server_id"]}, {"required": ["channel_id"]}]},
        "properties": {
            "event_type": {"enum": [_EVENT_TYPE]},
            "payload": DIRECT_MESSAGE_CREATED_PAYLOAD,
        },
    }
)


async def upgrade(database: AsyncDatabase) -> None:
    """Replace only the exact previous outbox validator, idempotently.

    MongoDB validator changes are not transactional, so a retry must accept the
    final definition. Any other validator means an unknown concurrent schema and
    fails closed instead of being overwritten. Apply before deploying writers that
    commit direct-message events; older writers never produce rows this rejects.
    """
    options = await _collection_options(database, "message_outbox")
    if options is None:
        raise RuntimeError("message_outbox must exist before direct-message events")
    if options.get("validator") == MESSAGE_OUTBOX_VALIDATOR:
        _assert_collection_definition("message_outbox", options, MESSAGE_OUTBOX_VALIDATOR)
        return
    _assert_collection_definition("message_outbox", options, PREVIOUS_OUTBOX_VALIDATOR)
    await database.command(
        {
            "collMod": "message_outbox",
            "validator": deepcopy(MESSAGE_OUTBOX_VALIDATOR),
            "validationLevel": "strict",
            "validationAction": "error",
        }
    )
    updated = await _collection_options(database, "message_outbox")
    if updated is None:
        raise RuntimeError("message_outbox disappeared during direct-message event migration")
    _assert_collection_definition("message_outbox", updated, MESSAGE_OUTBOX_VALIDATOR)
