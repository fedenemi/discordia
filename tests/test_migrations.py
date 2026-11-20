from copy import deepcopy
from typing import Any

import pytest

from app.db.migrations import Migration, discover_migrations, run_migrations
from app.db.migrations.constants import EXPECTED_SCHEMA_VERSION
from app.db.migrations.versions.v0001_message_storage import MESSAGES_VALIDATOR as V1_VALIDATOR
from app.db.migrations.versions.v0002_message_mutations import (
    MESSAGES_VALIDATOR as V2_VALIDATOR,
)
from app.db.migrations.versions.v0002_message_mutations import upgrade as upgrade_messages
from app.db.migrations.versions.v0003_server_deletion import (
    MESSAGE_OUTBOX_VALIDATOR as V3_OUTBOX_VALIDATOR,
)
from app.db.migrations.versions.v0003_server_deletion import SERVER_STREAMS_VALIDATOR
from app.db.migrations.versions.v0007_moderator_deletion_audit import (
    MESSAGE_OUTBOX_VALIDATOR as V7_OUTBOX_VALIDATOR,
)
from app.db.migrations.versions.v0007_moderator_deletion_audit import (
    MESSAGES_VALIDATOR as V7_MESSAGES_VALIDATOR,
)
from app.db.migrations.versions.v0007_moderator_deletion_audit import (
    upgrade as upgrade_moderator_audit,
)
from app.db.migrations.versions.v0008_message_reactions import (
    MESSAGES_VALIDATOR as V8_MESSAGES_VALIDATOR,
)
from app.db.migrations.versions.v0008_message_reactions import (
    REACTIONS_VALIDATOR as V8_REACTIONS_VALIDATOR,
)
from app.db.migrations.versions.v0011_message_mentions import (
    MESSAGE_OUTBOX_VALIDATOR as V11_OUTBOX_VALIDATOR,
)
from app.db.migrations.versions.v0011_message_mentions import (
    MESSAGES_VALIDATOR as V11_MESSAGES_VALIDATOR,
)
from app.db.migrations.versions.v0011_message_mentions import (
    upgrade as upgrade_message_mentions,
)
from app.db.migrations.versions.v0015_direct_message_events import (
    MESSAGE_OUTBOX_VALIDATOR as V15_OUTBOX_VALIDATOR,
)
from app.db.migrations.versions.v0015_direct_message_events import (
    upgrade as upgrade_direct_message_events,
)
from app.db.migrations.versions.v0016_custom_emoji_reactions import (
    REACTIONS_VALIDATOR as V16_REACTIONS_VALIDATOR,
)
from app.db.migrations.versions.v0016_custom_emoji_reactions import (
    upgrade as upgrade_custom_emoji_reactions,
)
from app.db.migrations.versions.v0017_private_call_ring_events import (
    MESSAGE_OUTBOX_VALIDATOR as V17_OUTBOX_VALIDATOR,
)
from app.db.migrations.versions.v0017_private_call_ring_events import (
    upgrade as upgrade_private_call_ring_events,
)


class FakeCursor:
    def __init__(self, documents: list[dict[str, Any]]) -> None:
        self.documents = documents

    def sort(self, *_args: object) -> "FakeCursor":
        self.documents.sort(key=lambda document: document["version"])
        return self

    async def to_list(self, length: int | None = None) -> list[dict[str, Any]]:
        return self.documents[:length]


class FakeMigrationLog:
    def __init__(self) -> None:
        self.documents: dict[str, dict[str, Any]] = {}
        self.indexes: dict[str, dict[str, Any]] = {}

    async def index_information(self) -> dict[str, dict[str, Any]]:
        return self.indexes

    async def create_index(self, keys: list[tuple[str, int]], **kwargs: object) -> None:
        self.indexes[str(kwargs["name"])] = {
            "key": keys,
            "unique": kwargs.get("unique", False),
        }

    def find(self, *_args: object) -> FakeCursor:
        return FakeCursor([{"version": version} for version in self.documents])

    async def insert_one(self, document: dict[str, Any]) -> None:
        self.documents[document["version"]] = document


class FakeDatabase:
    def __init__(self) -> None:
        self.migration_log = FakeMigrationLog()

    def __getitem__(self, collection: str) -> FakeMigrationLog:
        assert collection == "_schema_migrations"
        return self.migration_log


async def test_migration_runner_applies_each_version_once() -> None:
    database = FakeDatabase()
    calls = 0

    async def upgrade(_: object) -> None:
        nonlocal calls
        calls += 1

    migration = Migration(version="0001", description="test migration", upgrade=upgrade)

    assert await run_migrations(database, [migration]) == ["0001"]
    assert await run_migrations(database, [migration]) == []
    assert database.migration_log.indexes["uq_schema_migrations_version"]["unique"] is True
    assert calls == 1


@pytest.mark.parametrize("history", [["unknown"], ["0002"]])
async def test_migration_runner_rejects_unknown_or_out_of_order_history(
    history: list[str],
) -> None:
    database = FakeDatabase()
    database.migration_log.documents = {version: {"version": version} for version in history}

    async def upgrade(_: object) -> None:
        raise AssertionError("incompatible history must fail before migration")

    migration = Migration(version="0001", description="test migration", upgrade=upgrade)

    with pytest.raises(RuntimeError, match="unknown or out of order"):
        await run_migrations(database, [migration])


async def test_migration_runner_rejects_incompatible_history_index() -> None:
    database = FakeDatabase()
    database.migration_log.indexes["uq_schema_migrations_version"] = {
        "key": [("version", 1)],
        "unique": False,
    }

    with pytest.raises(RuntimeError, match="history index"):
        await run_migrations(database, [])


def test_message_migrations_are_discovered_in_order() -> None:
    migrations = discover_migrations()

    assert [migration.version for migration in migrations] == [
        "0001_message_storage",
        "0002_message_mutations",
        "0003_server_deletion",
        "0004_message_search",
        "0005_global_message_metrics",
        "0006_server_metrics",
        "0007_moderator_deletion_audit",
        "0008_message_reactions",
        "0009_direct_messages",
        "0010_private_calls",
        "0011_message_mentions",
        "0012_activity_presence",
        "0013_notification_history",
        "0014_message_attachments",
        "0015_direct_message_events",
        "0016_custom_emoji_reactions",
        EXPECTED_SCHEMA_VERSION,
    ]


def test_server_deletion_migration_adds_terminal_fence_and_acknowledgement() -> None:
    """Keep the third migration's two durable contracts explicit."""
    server_schema = SERVER_STREAMS_VALIDATOR["$jsonSchema"]
    outbox_schema = V3_OUTBOX_VALIDATOR["$jsonSchema"]

    assert "deletion_event_id" in server_schema["required"]
    assert (
        "communications.server_history_deleted.v1"
        in (outbox_schema["properties"]["event_type"]["enum"])
    )
    assert "channel_id" not in outbox_schema["required"]


class FakeMessagesDatabase:
    def __init__(self, validator: dict[str, object]) -> None:
        self.validator = deepcopy(validator)
        self.coll_mod_calls = 0

    async def command(self, command: dict[str, Any]) -> dict[str, Any]:
        if "listCollections" in command:
            return {"cursor": {"firstBatch": [{"options": {"validator": self.validator}}]}}
        assert command["collMod"] == "messages"
        self.validator = deepcopy(command["validator"])
        self.coll_mod_calls += 1
        return {"ok": 1}


async def test_message_migration_upgrades_v1_and_is_repeatable() -> None:
    database = FakeMessagesDatabase(V1_VALIDATOR)

    await upgrade_messages(database)  # type: ignore[arg-type]
    await upgrade_messages(database)  # type: ignore[arg-type]

    assert database.validator == V2_VALIDATOR
    assert database.coll_mod_calls == 1
    assert V1_VALIDATOR != V2_VALIDATOR


async def test_message_migration_rejects_unknown_validator() -> None:
    database = FakeMessagesDatabase({"$jsonSchema": {"bsonType": "object"}})

    with pytest.raises(RuntimeError, match="unknown validator"):
        await upgrade_messages(database)  # type: ignore[arg-type]

    assert database.coll_mod_calls == 0


class FakeAuditDatabase:
    def __init__(self) -> None:
        self.validators = {
            "messages": deepcopy(V2_VALIDATOR),
            "message_outbox": deepcopy(V3_OUTBOX_VALIDATOR),
        }
        self.coll_mod_calls: list[str] = []

    async def command(self, command: dict[str, Any]) -> dict[str, Any]:
        if "listCollections" in command:
            name = command["filter"]["name"]
            return {
                "cursor": {
                    "firstBatch": [
                        {
                            "options": {
                                "validator": deepcopy(self.validators[name]),
                                "validationLevel": "strict",
                                "validationAction": "error",
                            }
                        }
                    ]
                }
            }
        name = command["collMod"]
        self.validators[name] = deepcopy(command["validator"])
        self.coll_mod_calls.append(name)
        return {"ok": 1}


async def test_moderator_audit_migration_is_additive_and_repeatable() -> None:
    database = FakeAuditDatabase()

    await upgrade_moderator_audit(database)  # type: ignore[arg-type]
    await upgrade_moderator_audit(database)  # type: ignore[arg-type]

    assert database.validators == {
        "messages": V7_MESSAGES_VALIDATOR,
        "message_outbox": V7_OUTBOX_VALIDATOR,
    }
    assert database.coll_mod_calls == ["messages", "message_outbox"]
    message_schema = V7_MESSAGES_VALIDATOR["$jsonSchema"]
    outbox_schema = V7_OUTBOX_VALIDATOR["$jsonSchema"]
    assert "deleted_by_user_id" not in message_schema["required"]
    assert "moderation_event_id" not in message_schema["required"]
    assert (
        "communications.message_deleted_by_moderator.v1"
        in outbox_schema["properties"]["event_type"]["enum"]
    )


async def test_moderator_audit_migration_resumes_after_one_validator_changed() -> None:
    database = FakeAuditDatabase()
    database.validators["messages"] = deepcopy(V7_MESSAGES_VALIDATOR)

    await upgrade_moderator_audit(database)  # type: ignore[arg-type]

    assert database.coll_mod_calls == ["message_outbox"]


class FakeMentionsDatabase:
    def __init__(self) -> None:
        self.validators = {
            "messages": deepcopy(V8_MESSAGES_VALIDATOR),
            "message_outbox": deepcopy(V7_OUTBOX_VALIDATOR),
        }
        self.coll_mod_calls: list[str] = []

    async def command(self, command: dict[str, Any]) -> dict[str, Any]:
        if "listCollections" in command:
            name = command["filter"]["name"]
            return {
                "cursor": {
                    "firstBatch": [
                        {
                            "options": {
                                "validator": deepcopy(self.validators[name]),
                                "validationLevel": "strict",
                                "validationAction": "error",
                            }
                        }
                    ]
                }
            }
        name = command["collMod"]
        self.validators[name] = deepcopy(command["validator"])
        self.coll_mod_calls.append(name)
        return {"ok": 1}


async def test_message_mentions_migration_is_additive_and_repeatable() -> None:
    database = FakeMentionsDatabase()

    await upgrade_message_mentions(database)  # type: ignore[arg-type]
    await upgrade_message_mentions(database)  # type: ignore[arg-type]

    assert database.validators == {
        "messages": V11_MESSAGES_VALIDATOR,
        "message_outbox": V11_OUTBOX_VALIDATOR,
    }
    assert database.coll_mod_calls == ["messages", "message_outbox"]

    message_schema = V11_MESSAGES_VALIDATOR["$jsonSchema"]
    outbox_schema = V11_OUTBOX_VALIDATOR["$jsonSchema"]

    assert "mentions" in message_schema["properties"]
    assert "mentions" not in message_schema["required"]
    assert (
        "communications.message_mentions_created.v1"
        in outbox_schema["properties"]["event_type"]["enum"]
    )


async def test_message_mentions_migration_resumes_after_one_validator_changed() -> None:
    database = FakeMentionsDatabase()
    database.validators["messages"] = deepcopy(V11_MESSAGES_VALIDATOR)

    await upgrade_message_mentions(database)  # type: ignore[arg-type]

    assert database.coll_mod_calls == ["message_outbox"]


async def test_direct_message_event_migration_is_additive_and_repeatable() -> None:
    database = FakeMentionsDatabase()
    database.validators["message_outbox"] = deepcopy(V11_OUTBOX_VALIDATOR)

    await upgrade_direct_message_events(database)  # type: ignore[arg-type]
    await upgrade_direct_message_events(database)  # type: ignore[arg-type]

    assert database.validators["message_outbox"] == V15_OUTBOX_VALIDATOR
    assert database.coll_mod_calls == ["message_outbox"]


async def test_direct_message_event_migration_rejects_unknown_validator() -> None:
    database = FakeMentionsDatabase()

    with pytest.raises(RuntimeError, match="incompatible validator"):
        await upgrade_direct_message_events(database)  # type: ignore[arg-type]

    assert database.coll_mod_calls == []


def test_direct_message_event_keeps_community_scope_and_private_payload_strict() -> None:
    """Only the private event may omit server scope, and it may never carry one."""
    schema = V15_OUTBOX_VALIDATOR["$jsonSchema"]
    *community_rules, direct_rule = schema["allOf"][0]["oneOf"]

    assert "server_id" not in schema["required"]
    assert len(community_rules) == 5
    assert all("server_id" in rule["required"] for rule in community_rules)
    assert direct_rule["properties"]["event_type"] == {
        "enum": ["communications.direct_message_created.v1"]
    }
    assert direct_rule["not"] == {
        "anyOf": [{"required": ["server_id"]}, {"required": ["channel_id"]}]
    }
    payload = direct_rule["properties"]["payload"]
    assert payload["additionalProperties"] is False
    assert set(payload["properties"]) == {
        "conversation_id",
        "message_id",
        "author_id",
        "recipient_id",
        "sequence",
        "created_at",
    }
    assert V11_OUTBOX_VALIDATOR["$jsonSchema"]["required"].count("server_id") == 1


class FakeReactionsDatabase(FakeMentionsDatabase):
    def __init__(self) -> None:
        super().__init__()
        self.validators = {"message_reactions": deepcopy(V8_REACTIONS_VALIDATOR)}


async def test_custom_emoji_reactions_migration_is_additive_and_repeatable() -> None:
    database = FakeReactionsDatabase()

    await upgrade_custom_emoji_reactions(database)  # type: ignore[arg-type]
    await upgrade_custom_emoji_reactions(database)  # type: ignore[arg-type]

    assert database.validators == {"message_reactions": V16_REACTIONS_VALIDATOR}
    assert database.coll_mod_calls == ["message_reactions"]
    schema = V16_REACTIONS_VALIDATOR["$jsonSchema"]
    assert "emoji_name" in schema["properties"]
    assert "emoji_name" not in schema["required"]
    assert V8_REACTIONS_VALIDATOR["$jsonSchema"].get("oneOf") is None


async def test_custom_emoji_reactions_migration_rejects_unknown_validator() -> None:
    database = FakeReactionsDatabase()
    database.validators["message_reactions"] = {"$jsonSchema": {"bsonType": "object"}}

    with pytest.raises(RuntimeError, match="unknown validator"):
        await upgrade_custom_emoji_reactions(database)  # type: ignore[arg-type]


async def test_private_call_ring_event_migration_is_additive_and_repeatable() -> None:
    database = FakeMentionsDatabase()
    database.validators["message_outbox"] = deepcopy(V15_OUTBOX_VALIDATOR)

    await upgrade_private_call_ring_events(database)  # type: ignore[arg-type]
    await upgrade_private_call_ring_events(database)  # type: ignore[arg-type]

    assert database.validators["message_outbox"] == V17_OUTBOX_VALIDATOR
    assert database.coll_mod_calls == ["message_outbox"]


async def test_private_call_ring_event_migration_rejects_unknown_validator() -> None:
    database = FakeMentionsDatabase()

    with pytest.raises(RuntimeError, match="unknown validator"):
        await upgrade_private_call_ring_events(database)  # type: ignore[arg-type]

    assert database.coll_mod_calls == []


def test_private_call_ring_events_are_scope_free_and_strict() -> None:
    """Call events may never carry a community scope or call-control state."""
    schema = V17_OUTBOX_VALIDATOR["$jsonSchema"]
    *earlier, ringing, ended = schema["allOf"][0]["oneOf"]
    identifiers = ["call_id", "conversation_id", "caller_id", "callee_id"]

    assert earlier == V15_OUTBOX_VALIDATOR["$jsonSchema"]["allOf"][0]["oneOf"]
    for rule, event_type, extra in (
        (ringing, "communications.private_call_ringing.v1", ["started_at", "ring_deadline"]),
        (ended, "communications.private_call_ring_ended.v1", ["outcome", "ended_at"]),
    ):
        assert rule["properties"]["event_type"] == {"enum": [event_type]}
        assert rule["not"] == {"anyOf": [{"required": ["server_id"]}, {"required": ["channel_id"]}]}
        payload = rule["properties"]["payload"]
        assert payload["additionalProperties"] is False
        assert payload["required"] == [*identifiers, *extra]
        assert set(payload["properties"]) == {*identifiers, *extra}
        assert event_type in schema["properties"]["event_type"]["enum"]
    assert "hung_up" not in ended["properties"]["payload"]["properties"]["outcome"]["enum"]
