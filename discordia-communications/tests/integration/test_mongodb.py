import asyncio
import os
from collections.abc import AsyncIterator
from copy import deepcopy
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from bson.int64 import Int64
from pymongo import ASCENDING, ReadPreference
from pymongo.asynchronous.database import AsyncDatabase
from pymongo.errors import DuplicateKeyError, OperationFailure
from pymongo.read_concern import ReadConcern
from pymongo.write_concern import WriteConcern

from app.core.config import MongoMigrationSettings, MongoSettings, Settings
from app.db.client import create_mongo_client
from app.db.migrations.constants import (
    EXPECTED_SCHEMA_VERSION,
    EXPECTED_SCHEMA_VERSIONS,
    REQUIRED_COLLECTIONS,
    SCHEMA_MIGRATIONS_COLLECTION,
)
from app.db.migrations.runner import run_migrations
from app.db.migrations.versions.v0001_message_storage import (
    COLLECTION_VALIDATORS,
    INDEXES,
)
from app.db.migrations.versions.v0002_message_mutations import upgrade as upgrade_messages
from app.db.migrations.versions.v0003_server_deletion import (
    INDEXES as SERVER_DELETION_INDEXES,
)
from app.db.migrations.versions.v0003_server_deletion import SERVER_STREAMS_VALIDATOR
from app.db.migrations.versions.v0004_message_search import SEARCH_INDEXES
from app.db.migrations.versions.v0005_global_message_metrics import (
    COLLECTION_VALIDATORS as METRIC_VALIDATORS,
)
from app.db.migrations.versions.v0006_server_metrics import (
    COLLECTION_VALIDATORS as SERVER_METRIC_VALIDATORS,
)
from app.db.migrations.versions.v0006_server_metrics import (
    INDEXES as SERVER_METRIC_INDEXES,
)
from app.db.migrations.versions.v0008_message_reactions import REACTION_INDEXES
from app.db.migrations.versions.v0009_direct_messages import (
    COLLECTION_VALIDATORS as DIRECT_VALIDATORS,
)
from app.db.migrations.versions.v0009_direct_messages import (
    INDEXES as DIRECT_INDEXES,
)
from app.db.migrations.versions.v0010_private_calls import INDEXES as CALL_INDEXES
from app.db.migrations.versions.v0012_activity_presence import INDEXES as PRESENCE_INDEXES
from app.db.migrations.versions.v0012_activity_presence import VALIDATOR as PRESENCE_VALIDATOR
from app.db.migrations.versions.v0013_notification_history import INDEX as DIRECT_ACTIVITY_INDEX
from app.db.migrations.versions.v0014_message_attachments import (
    DIRECT_MESSAGES_VALIDATOR,
)
from app.db.migrations.versions.v0014_message_attachments import (
    INDEXES as ATTACHMENT_INDEXES,
)
from app.db.migrations.versions.v0014_message_attachments import (
    MESSAGES_VALIDATOR as CURRENT_MESSAGES_VALIDATOR,
)
from app.db.migrations.versions.v0014_message_attachments import (
    VALIDATOR as ATTACHMENT_VALIDATOR,
)
from app.db.migrations.versions.v0016_custom_emoji_reactions import REACTIONS_VALIDATOR
from app.db.migrations.versions.v0017_private_call_ring_events import (
    MESSAGE_OUTBOX_VALIDATOR as AUDITED_OUTBOX_VALIDATOR,
)
from app.modules.messages import MessageRepository, SendMessageCommand
from app.modules.messages.documents import published_purge_after
from app.modules.messages.schemas import (
    EditMessageCommand,
    MessageMentionResult,
    MessageResult,
)
from tests.mention_fixtures import recipient

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.getenv("RUN_MONGODB_INTEGRATION_TESTS") != "1",
        reason="set RUN_MONGODB_INTEGRATION_TESTS=1 to use the isolated test database",
    ),
]

TEST_REPLICA_SET = "discordia_communications_test_rs"


def _test_env_file() -> Path:
    return Path(os.getenv("TEST_DATABASE_ENV_FILE", "../discordia-infra/.env.test"))


def _with_test_topology(settings: MongoSettings) -> MongoSettings:
    return settings.model_copy(
        update={
            "replica_set": TEST_REPLICA_SET,
            "direct_connection": True,
            "server_selection_timeout_seconds": 5.0,
            "connect_timeout_seconds": 5.0,
            "socket_timeout_seconds": 5.0,
            "wait_queue_timeout_seconds": 5.0,
        }
    )


def _assert_isolated(settings: MongoSettings) -> None:
    if not settings.name.endswith("_test"):
        pytest.fail("integration tests require a database whose name ends in _test")
    if settings.host != "127.0.0.1" or settings.port != 57018:
        pytest.fail("integration tests require the isolated Communications test host and port")


@pytest.fixture
def runtime_settings() -> MongoSettings:
    settings = Settings(_env_file=_test_env_file(), _env_prefix="COMMUNICATIONS_").mongodb
    settings = _with_test_topology(settings)
    _assert_isolated(settings)
    return settings


@pytest.fixture
def migration_settings() -> MongoSettings:
    loaded = MongoMigrationSettings(
        _env_file=_test_env_file(),
        _env_prefix="COMMUNICATIONS_",
        mongodb_replica_set=TEST_REPLICA_SET,
        mongodb_direct_connection=True,
    ).to_mongo_settings()
    settings = _with_test_topology(loaded)
    _assert_isolated(settings)
    return settings


@pytest.fixture
async def runtime_database(
    runtime_settings: MongoSettings,
) -> AsyncIterator[tuple[Any, AsyncDatabase[dict[str, Any]]]]:
    client = create_mongo_client(runtime_settings)
    database = client.get_database(
        runtime_settings.name,
        read_preference=ReadPreference.PRIMARY,
        read_concern=ReadConcern("majority"),
        write_concern=WriteConcern("majority"),
    )
    try:
        yield client, database
    finally:
        await client.close()


@pytest.fixture
async def migration_database(
    migration_settings: MongoSettings,
) -> AsyncIterator[tuple[Any, AsyncDatabase[dict[str, Any]]]]:
    client = create_mongo_client(migration_settings)
    database = client.get_database(
        migration_settings.name,
        read_preference=ReadPreference.PRIMARY,
        read_concern=ReadConcern("majority"),
        write_concern=WriteConcern("majority"),
    )
    try:
        yield client, database
    finally:
        await client.close()


def _utc_now_millis() -> datetime:
    now = datetime.now(UTC)
    return now.replace(microsecond=now.microsecond // 1000 * 1000)


def _stream_document(
    *,
    channel_id: UUID | None = None,
    server_id: UUID | None = None,
) -> dict[str, Any]:
    return {
        "_id": channel_id or uuid4(),
        "server_id": server_id or uuid4(),
        "last_sequence": Int64(0),
        "last_message_at": None,
        "created_at": _utc_now_millis(),
        "deleted_at": None,
        "deletion_event_id": None,
        "history_purged_at": None,
        "purge_event_id": None,
    }


def _message_document(
    *,
    server_id: UUID,
    channel_id: UUID,
    sequence: Int64 | None = None,
    author_id: UUID | None = None,
    client_message_id: UUID | None = None,
    content: str = "hello",
) -> dict[str, Any]:
    return {
        "_id": uuid4(),
        "server_id": server_id,
        "channel_id": channel_id,
        "author_id": author_id or uuid4(),
        "client_message_id": client_message_id or uuid4(),
        "sequence": sequence if sequence is not None else Int64(1),
        "content": content,
        "created_at": _utc_now_millis(),
    }


def _message_outbox_document(message: dict[str, Any]) -> dict[str, Any]:
    return {
        "_id": uuid4(),
        "server_id": message["server_id"],
        "channel_id": message["channel_id"],
        "event_type": "communications.message_created.v1",
        "payload": {
            "server_id": message["server_id"],
            "channel_id": message["channel_id"],
            "message_id": message["_id"],
            "author_id": message["author_id"],
            "sequence": message["sequence"],
            "created_at": message["created_at"],
        },
        "created_at": message["created_at"],
        "status": "pending",
        "available_at": message["created_at"],
        "lease_id": None,
        "attempt_count": 0,
        "published_at": None,
        "failed_at": None,
        "last_error_code": None,
        "purge_after": None,
    }


def _direct_outbox_document() -> dict[str, Any]:
    now = _utc_now_millis()
    return {
        "_id": uuid4(),
        "event_type": "communications.direct_message_created.v1",
        "payload": {
            "conversation_id": uuid4(),
            "message_id": uuid4(),
            "author_id": uuid4(),
            "recipient_id": uuid4(),
            "sequence": "1",
            "created_at": now,
        },
        "created_at": now,
        "status": "pending",
        "available_at": now,
        "lease_id": None,
        "attempt_count": 0,
        "published_at": None,
        "failed_at": None,
        "last_error_code": None,
        "purge_after": None,
    }


async def test_migration_is_repeatable_and_definitions_match(
    migration_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    _, database = migration_database

    assert await run_migrations(database) == []
    listed = await database.command(
        {"listCollections": 1, "filter": {"name": {"$in": sorted(REQUIRED_COLLECTIONS)}}}
    )
    options_by_name = {item["name"]: item["options"] for item in listed["cursor"]["firstBatch"]}
    assert set(options_by_name) == REQUIRED_COLLECTIONS
    current_validators = {
        **COLLECTION_VALIDATORS,
        **METRIC_VALIDATORS,
        **SERVER_METRIC_VALIDATORS,
        **DIRECT_VALIDATORS,
        "messages": CURRENT_MESSAGES_VALIDATOR,
        "direct_messages": DIRECT_MESSAGES_VALIDATOR,
        "message_attachments": ATTACHMENT_VALIDATOR,
        "message_reactions": REACTIONS_VALIDATOR,
        "message_outbox": AUDITED_OUTBOX_VALIDATOR,
        "server_streams": SERVER_STREAMS_VALIDATOR,
        "presence_connections": PRESENCE_VALIDATOR,
    }
    for name, validator in current_validators.items():
        assert options_by_name[name]["validator"] == validator
        assert options_by_name[name]["validationLevel"] == "strict"
        assert options_by_name[name]["validationAction"] == "error"

    expected_index_sets = {
        name: (
            *INDEXES.get(name, ()),
            *SERVER_DELETION_INDEXES.get(name, ()),
            *SERVER_METRIC_INDEXES.get(name, ()),
            *DIRECT_INDEXES.get(name, ()),
        )
        for name in REQUIRED_COLLECTIONS
    }
    expected_index_sets["messages"] += tuple(
        {"name": name, "keys": keys} for name, keys in SEARCH_INDEXES.items()
    )
    expected_index_sets["message_reactions"] = REACTION_INDEXES
    expected_index_sets["private_calls"] = CALL_INDEXES
    expected_index_sets["presence_connections"] = PRESENCE_INDEXES
    expected_index_sets["direct_messages"] = (
        *expected_index_sets["direct_messages"],
        DIRECT_ACTIVITY_INDEX,
    )
    expected_index_sets["message_attachments"] = ATTACHMENT_INDEXES
    for collection_name, expected_indexes in expected_index_sets.items():
        current = await database[collection_name].index_information()
        assert set(current) == {"_id_", *(str(index["name"]) for index in expected_indexes)}
        for expected in expected_indexes:
            actual = current[str(expected["name"])]
            assert list(actual["key"]) == list(expected["keys"])
            assert bool(actual.get("unique", False)) == bool(expected.get("unique", False))
            assert actual.get("partialFilterExpression") == expected.get("partialFilterExpression")
            assert actual.get("expireAfterSeconds") == expected.get("expireAfterSeconds")

    versions = await database[SCHEMA_MIGRATIONS_COLLECTION].distinct("version")
    assert sorted(versions) == sorted(EXPECTED_SCHEMA_VERSIONS)


async def test_message_validator_upgrade_preserves_legacy_data(
    migration_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    """Exercise the real collMod path in the disposable test database."""
    _, database = migration_database
    legacy = _message_document(server_id=uuid4(), channel_id=uuid4())
    changed_at = _utc_now_millis()

    try:
        await database.command(
            {
                "collMod": "messages",
                "validator": deepcopy(COLLECTION_VALIDATORS["messages"]),
                "validationLevel": "strict",
                "validationAction": "error",
            }
        )
        await database.messages.insert_one(legacy)

        await upgrade_messages(database)
        await upgrade_messages(database)
        stored = await database.messages.find_one({"_id": legacy["_id"]})
        assert stored is not None
        assert stored["content"] == legacy["content"]
        assert "revision" not in stored

        await database.messages.update_one(
            {"_id": legacy["_id"]},
            {"$set": {"content": "corrected", "edited_at": changed_at, "revision": 1}},
        )
        updated = await database.messages.find_one({"_id": legacy["_id"]})
        assert updated is not None
        assert MessageResult.model_validate(updated).revision == 1
    finally:
        await database.messages.delete_one({"_id": legacy["_id"]})
        await database.command(
            {
                "collMod": "messages",
                "validator": deepcopy(CURRENT_MESSAGES_VALIDATOR),
                "validationLevel": "strict",
                "validationAction": "error",
            }
        )


async def test_standard_uuid_int64_and_aware_date_round_trip(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    _, database = runtime_database
    stream = _stream_document()
    message = _message_document(
        server_id=stream["server_id"],
        channel_id=stream["_id"],
    )
    outbox = _message_outbox_document(message)

    try:
        await database.channel_streams.insert_one(stream)
        await database.messages.insert_one(message)
        await database.message_outbox.insert_one(outbox)
        stored = await database.messages.find_one({"_id": message["_id"]})
    finally:
        await database.message_outbox.delete_one({"_id": outbox["_id"]})
        await database.messages.delete_one({"_id": message["_id"]})
        await database.channel_streams.delete_one({"_id": stream["_id"]})

    assert stored is not None
    assert isinstance(stored["_id"], UUID)
    assert isinstance(stored["sequence"], Int64)
    assert stored["created_at"].utcoffset().total_seconds() == 0
    assert stored["created_at"] == message["created_at"]


async def test_legacy_edited_and_deleted_messages_round_trip(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    _, database = runtime_database
    server_id = uuid4()
    channel_id = uuid4()
    changed_at = _utc_now_millis()
    legacy = _message_document(server_id=server_id, channel_id=channel_id, sequence=Int64(1))
    edited = _message_document(server_id=server_id, channel_id=channel_id, sequence=Int64(2))
    edited["content"] = "corrected"
    edited["edited_at"] = changed_at
    edited["revision"] = 1
    deleted = _message_document(server_id=server_id, channel_id=channel_id, sequence=Int64(3))
    deleted["content"] = None
    deleted["deleted_at"] = changed_at
    deleted["revision"] = 1

    try:
        await database.messages.insert_many([legacy, edited, deleted])
        stored = (
            await database.messages.find({"channel_id": channel_id}).sort("sequence", 1).to_list()
        )
    finally:
        await database.messages.delete_many({"channel_id": channel_id})

    results = [MessageResult.model_validate(document) for document in stored]
    assert [result.id for result in results] == [legacy["_id"], edited["_id"], deleted["_id"]]
    assert [result.sequence for result in results] == [1, 2, 3]
    assert results[0].edited_at is None and results[0].deleted_at is None
    assert results[1].content == "corrected" and results[1].edited_at == changed_at
    assert results[2].content is None and results[2].deleted_at == changed_at


@pytest.mark.parametrize(
    "case",
    [
        "stream_int32_counter",
        "stream_partial_fence",
        "stream_purge_without_fence",
        "stream_missing_nullable_field",
        "message_int32_sequence",
        "message_string_uuid",
        "message_empty",
        "message_unicode_whitespace",
        "message_too_long",
        "message_extra_field",
        "message_deleted_with_content",
        "message_null_content_without_deletion",
        "message_invalid_edited_at",
        "message_edited_without_revision",
        "message_deleted_without_revision",
        "message_audit_actor_without_event",
        "message_audit_fields_on_active_message",
        "outbox_wrong_payload",
        "outbox_payload_extra_field",
        "outbox_audit_payload_with_content",
        "outbox_pending_with_ttl",
        "outbox_published_without_ttl",
        "outbox_failed_without_date",
        "outbox_int64_attempts",
        "outbox_error_too_long",
        "message_mention_invalid_kind",
        "message_mention_user_without_target",
        "message_mention_everyone_with_target",
        "outbox_mentions_sequence_int",
        "outbox_mentions_recipients_empty",
        "outbox_community_without_server",
        "outbox_direct_with_server_scope",
        "outbox_direct_with_channel_scope",
        "outbox_direct_payload_with_content",
        "outbox_direct_sequence_int",
    ],
)
async def test_strict_validators_reject_invalid_documents(
    migration_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
    case: str,
) -> None:
    _, database = migration_database
    stream = _stream_document()
    message = _message_document(server_id=stream["server_id"], channel_id=stream["_id"])
    outbox = _message_outbox_document(message)

    if case == "stream_int32_counter":
        stream["last_sequence"] = 0
        collection, document = database.channel_streams, stream
    elif case == "stream_partial_fence":
        stream["deleted_at"] = _utc_now_millis()
        collection, document = database.channel_streams, stream
    elif case == "stream_purge_without_fence":
        stream["history_purged_at"] = _utc_now_millis()
        stream["purge_event_id"] = uuid4()
        collection, document = database.channel_streams, stream
    elif case == "stream_missing_nullable_field":
        del stream["last_message_at"]
        collection, document = database.channel_streams, stream
    elif case == "message_int32_sequence":
        message["sequence"] = 1
        collection, document = database.messages, message
    elif case == "message_string_uuid":
        message["author_id"] = str(uuid4())
        collection, document = database.messages, message
    elif case == "message_empty":
        message["content"] = ""
        collection, document = database.messages, message
    elif case == "message_unicode_whitespace":
        message["content"] = "\u00a0\u2003\u3000"
        collection, document = database.messages, message
    elif case == "message_too_long":
        message["content"] = "x" * 2001
        collection, document = database.messages, message
    elif case == "message_extra_field":
        message["unexpected"] = True
        collection, document = database.messages, message
    elif case == "message_deleted_with_content":
        message["deleted_at"] = _utc_now_millis()
        message["revision"] = 1
        collection, document = database.messages, message
    elif case == "message_null_content_without_deletion":
        message["content"] = None
        collection, document = database.messages, message
    elif case == "message_invalid_edited_at":
        message["edited_at"] = "not-a-date"
        collection, document = database.messages, message
    elif case == "message_edited_without_revision":
        message["edited_at"] = _utc_now_millis()
        collection, document = database.messages, message
    elif case == "message_deleted_without_revision":
        message["content"] = None
        message["deleted_at"] = _utc_now_millis()
        collection, document = database.messages, message
    elif case == "message_audit_actor_without_event":
        message.update(
            content=None,
            deleted_at=_utc_now_millis(),
            revision=1,
            deleted_by_user_id=uuid4(),
        )
        collection, document = database.messages, message
    elif case == "message_audit_fields_on_active_message":
        message.update(deleted_by_user_id=uuid4(), moderation_event_id=uuid4())
        collection, document = database.messages, message
    elif case == "outbox_wrong_payload":
        outbox["event_type"] = "communications.channel_history_deleted.v1"
        collection, document = database.message_outbox, outbox
    elif case == "outbox_payload_extra_field":
        outbox["payload"]["content"] = "must not leave the message collection"
        collection, document = database.message_outbox, outbox
    elif case == "outbox_audit_payload_with_content":
        outbox["event_type"] = "communications.message_deleted_by_moderator.v1"
        outbox["payload"] = {
            "server_id": message["server_id"],
            "channel_id": message["channel_id"],
            "message_id": message["_id"],
            "actor_user_id": uuid4(),
            "target_user_id": message["author_id"],
            "deleted_at": _utc_now_millis(),
            "content": "must never cross the boundary",
        }
        collection, document = database.message_outbox, outbox
    elif case == "outbox_pending_with_ttl":
        outbox["purge_after"] = _utc_now_millis()
        collection, document = database.message_outbox, outbox
    elif case == "outbox_published_without_ttl":
        outbox["status"] = "published"
        outbox["published_at"] = _utc_now_millis()
        collection, document = database.message_outbox, outbox
    elif case == "outbox_failed_without_date":
        outbox["status"] = "failed"
        collection, document = database.message_outbox, outbox
    elif case == "outbox_int64_attempts":
        outbox["attempt_count"] = Int64(0)
        collection, document = database.message_outbox, outbox
    elif case == "outbox_error_too_long":
        outbox["last_error_code"] = "e" * 65
        collection, document = database.message_outbox, outbox
    elif case == "message_mention_invalid_kind":
        message["mentions"] = [{"kind": "channel", "target_id": uuid4()}]
        collection, document = database.messages, message
    elif case == "message_mention_user_without_target":
        message["mentions"] = [{"kind": "user", "target_id": None}]
        collection, document = database.messages, message
    elif case == "message_mention_everyone_with_target":
        message["mentions"] = [{"kind": "everyone", "target_id": uuid4()}]
        collection, document = database.messages, message
    elif case == "outbox_mentions_sequence_int":
        outbox["event_type"] = "communications.message_mentions_created.v1"
        outbox["payload"] = {
            "server_id": message["server_id"],
            "channel_id": message["channel_id"],
            "message_id": message["_id"],
            "sequence": 1,
            "recipients": [recipient()],
        }
        collection, document = database.message_outbox, outbox
    elif case == "outbox_mentions_recipients_empty":
        outbox["event_type"] = "communications.message_mentions_created.v1"
        outbox["payload"] = {
            "server_id": message["server_id"],
            "channel_id": message["channel_id"],
            "message_id": message["_id"],
            "sequence": "1",
            "recipients": [],
        }
        collection, document = database.message_outbox, outbox
    elif case == "outbox_community_without_server":
        del outbox["server_id"]
        collection, document = database.message_outbox, outbox
    elif case.startswith("outbox_direct_"):
        direct = _direct_outbox_document()
        if case == "outbox_direct_with_server_scope":
            direct["server_id"] = message["server_id"]
        elif case == "outbox_direct_with_channel_scope":
            direct["channel_id"] = message["channel_id"]
        elif case == "outbox_direct_payload_with_content":
            direct["payload"]["content"] = "private text must stay in direct_messages"
        else:
            direct["payload"]["sequence"] = Int64(1)
        collection, document = database.message_outbox, direct
    else:
        outbox["last_error_code"] = "e" * 65
        collection, document = database.message_outbox, outbox

    with pytest.raises(OperationFailure) as captured:
        await collection.insert_one(document)

    assert captured.value.code == 121


async def test_stream_validator_accepts_active_fenced_and_purged_states(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    _, database = runtime_database
    active = _stream_document()
    fenced = _stream_document()
    fenced.update(deleted_at=_utc_now_millis(), deletion_event_id=uuid4())
    purged = _stream_document()
    purged.update(
        deleted_at=_utc_now_millis(),
        deletion_event_id=uuid4(),
        history_purged_at=_utc_now_millis(),
        purge_event_id=uuid4(),
    )
    ids = [active["_id"], fenced["_id"], purged["_id"]]

    try:
        await database.channel_streams.insert_many([active, fenced, purged])
        stored = await database.channel_streams.find({"_id": {"$in": ids}}).to_list()
    finally:
        await database.channel_streams.delete_many({"_id": {"$in": ids}})

    assert len(stored) == 3


async def test_outbox_accepts_published_failed_and_deletion_event_states(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    _, database = runtime_database
    now = _utc_now_millis()
    server_id, channel_id = uuid4(), uuid4()
    base_message = _message_document(server_id=server_id, channel_id=channel_id)
    published = _message_outbox_document(base_message)
    published.update(
        status="published",
        published_at=now,
        purge_after=published_purge_after(now),
    )
    failed = _message_outbox_document(_message_document(server_id=server_id, channel_id=channel_id))
    failed.update(status="failed", failed_at=now, last_error_code="broker_unavailable")
    deletion = {
        **_message_outbox_document(base_message),
        "_id": uuid4(),
        "event_type": "communications.channel_history_deleted.v1",
        "payload": {
            "server_id": server_id,
            "channel_id": channel_id,
            "deletion_event_id": uuid4(),
            "purged_at": now,
        },
    }
    direct = _direct_outbox_document()
    ids = [published["_id"], failed["_id"], deletion["_id"], direct["_id"]]

    try:
        await database.message_outbox.insert_many([published, failed, deletion, direct])
        stored = await database.message_outbox.find({"_id": {"$in": ids}}).to_list()
    finally:
        await database.message_outbox.delete_many({"_id": {"$in": ids}})

    assert {document["status"] for document in stored} == {"pending", "published", "failed"}
    assert published["purge_after"] - published["published_at"] == timedelta(days=7)


@pytest.mark.parametrize("unique_key", ["channel_sequence", "author_request"])
async def test_message_unique_indexes_reject_duplicates(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
    unique_key: str,
) -> None:
    _, database = runtime_database
    server_id, channel_id, author_id, request_id = uuid4(), uuid4(), uuid4(), uuid4()
    first = _message_document(
        server_id=server_id,
        channel_id=channel_id,
        author_id=author_id,
        client_message_id=request_id,
    )
    second = _message_document(
        server_id=server_id,
        channel_id=channel_id if unique_key == "channel_sequence" else uuid4(),
        sequence=Int64(1) if unique_key == "channel_sequence" else Int64(2),
        author_id=uuid4() if unique_key == "channel_sequence" else author_id,
        client_message_id=uuid4() if unique_key == "channel_sequence" else request_id,
    )
    ids = [first["_id"], second["_id"]]

    try:
        await database.messages.insert_one(first)
        with pytest.raises(DuplicateKeyError) as captured:
            await database.messages.insert_one(second)
        assert captured.value.code == 11000
    finally:
        await database.messages.delete_many({"_id": {"$in": ids}})


async def _write_local_send(
    client: Any,
    database: AsyncDatabase[dict[str, Any]],
    stream: dict[str, Any],
    *,
    barrier: asyncio.Barrier | None = None,
) -> tuple[UUID, UUID]:
    message = _message_document(server_id=stream["server_id"], channel_id=stream["_id"])
    outbox = _message_outbox_document(message)
    async with (
        client.start_session() as session,
        await session.start_transaction(
            read_concern=ReadConcern("snapshot"),
            write_concern=WriteConcern("majority"),
            read_preference=ReadPreference.PRIMARY,
            max_commit_time_ms=3000,
        ),
    ):
        current = await database.channel_streams.find_one({"_id": stream["_id"]}, session=session)
        assert current is not None
        if barrier is not None:
            await barrier.wait()
        next_sequence = Int64(current["last_sequence"] + 1)
        message["sequence"] = next_sequence
        outbox["payload"]["sequence"] = next_sequence
        updated = await database.channel_streams.update_one(
            {
                "_id": stream["_id"],
                "server_id": message["server_id"],
                "deleted_at": None,
                "last_sequence": current["last_sequence"],
            },
            {
                "$set": {
                    "last_sequence": next_sequence,
                    "last_message_at": message["created_at"],
                }
            },
            session=session,
        )
        if updated.modified_count != 1:
            raise RuntimeError("stream changed while allocating sequence")
        await database.messages.insert_one(message, session=session)
        await database.message_outbox.insert_one(outbox, session=session)
    return message["_id"], outbox["_id"]


async def test_local_send_transaction_commits_all_three_documents(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    client, database = runtime_database
    stream = _stream_document()
    await database.channel_streams.insert_one(stream)
    message_id = outbox_id = None

    try:
        message_id, outbox_id = await _write_local_send(client, database, stream)
        stored_stream = await database.channel_streams.find_one({"_id": stream["_id"]})
        stored_message = await database.messages.find_one({"_id": message_id})
        stored_outbox = await database.message_outbox.find_one({"_id": outbox_id})
    finally:
        if outbox_id is not None:
            await database.message_outbox.delete_one({"_id": outbox_id})
        if message_id is not None:
            await database.messages.delete_one({"_id": message_id})
        await database.channel_streams.delete_one({"_id": stream["_id"]})

    assert stored_stream is not None and stored_stream["last_sequence"] == 1
    assert stored_message is not None and stored_message["server_id"] == stream["server_id"]
    assert stored_outbox is not None and stored_outbox["payload"]["message_id"] == message_id


async def test_local_send_transaction_rolls_back_without_sequence_gap(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    client, database = runtime_database
    stream = _stream_document()
    message = _message_document(server_id=stream["server_id"], channel_id=stream["_id"])
    outbox = _message_outbox_document(message)
    await database.channel_streams.insert_one(stream)

    try:
        with pytest.raises(RuntimeError, match="force rollback"):
            async with client.start_session() as session:
                async with await session.start_transaction(
                    read_concern=ReadConcern("snapshot"),
                    write_concern=WriteConcern("majority"),
                    read_preference=ReadPreference.PRIMARY,
                ):
                    await database.channel_streams.update_one(
                        {"_id": stream["_id"]},
                        {
                            "$set": {
                                "last_sequence": Int64(1),
                                "last_message_at": message["created_at"],
                            }
                        },
                        session=session,
                    )
                    await database.messages.insert_one(message, session=session)
                    await database.message_outbox.insert_one(outbox, session=session)
                    raise RuntimeError("force rollback")

        stored_stream = await database.channel_streams.find_one({"_id": stream["_id"]})
        stored_message = await database.messages.find_one({"_id": message["_id"]})
        stored_outbox = await database.message_outbox.find_one({"_id": outbox["_id"]})
    finally:
        await database.message_outbox.delete_one({"_id": outbox["_id"]})
        await database.messages.delete_one({"_id": message["_id"]})
        await database.channel_streams.delete_one({"_id": stream["_id"]})

    assert stored_stream is not None and stored_stream["last_sequence"] == 0
    assert stored_message is None
    assert stored_outbox is None


async def test_repository_send_with_mentions_commits_all_documents(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    client, database = runtime_database
    repository = MessageRepository(database=database, client=client)
    server_id = uuid4()
    channel_id = uuid4()
    author_id = uuid4()
    target_id = uuid4()

    command = SendMessageCommand(
        server_id=server_id,
        channel_id=channel_id,
        author_id=author_id,
        client_message_id=uuid4(),
        content=f"Hello <@{target_id}>",
        mentions=[MessageMentionResult(kind="user", target_id=target_id)],
        recipients=[recipient(target_id)],
    )

    try:
        result = await repository.save_message(command)

        stored_stream = await database.channel_streams.find_one({"_id": channel_id})
        stored_message = await database.messages.find_one({"_id": result.id})
        outbox_docs = await database.message_outbox.find({"channel_id": channel_id}).to_list()
    finally:
        await database.message_outbox.delete_many({"channel_id": channel_id})
        await database.messages.delete_many({"channel_id": channel_id})
        await database.channel_streams.delete_one({"_id": channel_id})
        await database.server_streams.delete_one({"_id": server_id})

    assert stored_stream is not None and stored_stream["last_sequence"] == 1
    assert stored_message is not None and len(stored_message["mentions"]) == 1
    assert len(outbox_docs) == 2
    event_types = {d["event_type"] for d in outbox_docs}
    assert event_types == {
        "communications.message_created.v1",
        "communications.message_mentions_created.v1",
    }


async def test_repository_send_transaction_rolls_back_when_mentions_outbox_fails(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    client, database = runtime_database
    repository = MessageRepository(database=database, client=client)
    server_id = uuid4()
    channel_id = uuid4()
    author_id = uuid4()
    target_id = uuid4()

    # Monkeypatch repository._build_mentions_outbox_document to return an invalid
    # document (e.g. integer sequence) which triggers schema validator 121
    # on database.message_outbox.insert_one
    original_builder = repository._build_mentions_outbox_document

    def invalid_builder(*args: Any, **kwargs: Any) -> dict[str, Any]:
        doc = original_builder(*args, **kwargs)
        doc["payload"]["sequence"] = 1  # Integer triggers BSON validator failure (code 121)
        return doc

    repository._build_mentions_outbox_document = invalid_builder  # type: ignore[assignment]

    command = SendMessageCommand(
        server_id=server_id,
        channel_id=channel_id,
        author_id=author_id,
        client_message_id=uuid4(),
        content=f"Hello <@{target_id}>",
        mentions=[MessageMentionResult(kind="user", target_id=target_id)],
        recipients=[recipient(target_id)],
    )

    try:
        with pytest.raises(OperationFailure) as captured:
            await repository.save_message(command)

        assert captured.value.code == 121

        stored_stream = await database.channel_streams.find_one({"_id": channel_id})
        stored_message = await database.messages.find_one({"channel_id": channel_id})
        outbox_docs = await database.message_outbox.find({"channel_id": channel_id}).to_list()
    finally:
        await database.message_outbox.delete_many({"channel_id": channel_id})
        await database.messages.delete_many({"channel_id": channel_id})
        await database.channel_streams.delete_one({"_id": channel_id})
        await database.server_streams.delete_one({"_id": server_id})

    # Assert complete transaction rollback through the real repository:
    # No channel stream was committed, no message was saved, no outbox event was recorded!
    assert stored_stream is None
    assert stored_message is None
    assert len(outbox_docs) == 0


async def test_repository_edit_legacy_message_without_revision_succeeds(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    client, database = runtime_database
    repository = MessageRepository(database=database, client=client)
    server_id = uuid4()
    channel_id = uuid4()
    author_id = uuid4()

    stream = _stream_document(channel_id=channel_id, server_id=server_id)
    stream["last_sequence"] = Int64(1)
    message = _message_document(
        server_id=server_id,
        channel_id=channel_id,
        author_id=author_id,
        sequence=Int64(1),
        content="Historical message content",
    )
    # Ensure message has neither revision nor mentions
    assert "revision" not in message
    assert "mentions" not in message

    await database.channel_streams.insert_one(stream)
    await database.messages.insert_one(message)

    command = EditMessageCommand(
        channel_id=channel_id,
        message_id=message["_id"],
        author_id=author_id,
        content="Edited historical content",
    )

    try:
        result = await repository.edit_message(command)

        stored_message = await database.messages.find_one({"_id": message["_id"]})
    finally:
        await database.messages.delete_many({"channel_id": channel_id})
        await database.channel_streams.delete_one({"_id": channel_id})
        await database.server_streams.delete_one({"_id": server_id})

    assert result.revision == 1
    assert result.content == "Edited historical content"
    assert result.mentions == []
    assert stored_message is not None
    assert stored_message["revision"] == 1
    assert stored_message["content"] == "Edited historical content"
    assert stored_message["edited_at"] is not None


async def test_concurrent_sequence_allocations_conflict_without_partial_writes(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    client, database = runtime_database
    stream = _stream_document()
    barrier = asyncio.Barrier(2)
    await database.channel_streams.insert_one(stream)

    try:
        results = await asyncio.gather(
            _write_local_send(client, database, stream, barrier=barrier),
            _write_local_send(client, database, stream, barrier=barrier),
            return_exceptions=True,
        )
        failures = [result for result in results if isinstance(result, BaseException)]
        successes = [result for result in results if not isinstance(result, BaseException)]
        stored_stream = await database.channel_streams.find_one({"_id": stream["_id"]})
        stored_messages = await database.messages.find({"channel_id": stream["_id"]}).to_list()
        stored_outbox = await database.message_outbox.find({"channel_id": stream["_id"]}).to_list()
    finally:
        await database.message_outbox.delete_many({"channel_id": stream["_id"]})
        await database.messages.delete_many({"channel_id": stream["_id"]})
        await database.channel_streams.delete_one({"_id": stream["_id"]})

    assert len(successes) == 1
    assert len(failures) == 1
    assert isinstance(failures[0], OperationFailure)
    assert failures[0].code in {112, 11000}
    assert stored_stream is not None and stored_stream["last_sequence"] == 1
    assert len(stored_messages) == len(stored_outbox) == 1


async def test_runtime_role_can_read_history_but_cannot_change_schema_or_history(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    _, database = runtime_database
    migration = await database[SCHEMA_MIGRATIONS_COLLECTION].find_one(
        {"version": EXPECTED_SCHEMA_VERSION}
    )
    assert migration is not None

    with pytest.raises(OperationFailure) as captured:
        await database[f"outside_scope_{uuid4().hex}"].find_one({})
    assert captured.value.code == 13

    operations = [
        database.create_collection(f"forbidden_{uuid4().hex}"),
        database.messages.create_index([("forbidden", ASCENDING)], name=f"forbidden_{uuid4().hex}"),
        database.command({"collMod": "messages", "validationLevel": "off"}),
        database[SCHEMA_MIGRATIONS_COLLECTION].insert_one(
            {"version": "forbidden", "applied_at": _utc_now_millis()}
        ),
        database[SCHEMA_MIGRATIONS_COLLECTION].update_one(
            {"version": EXPECTED_SCHEMA_VERSION}, {"$set": {"description": "forbidden"}}
        ),
        database[SCHEMA_MIGRATIONS_COLLECTION].delete_one({"version": EXPECTED_SCHEMA_VERSION}),
    ]
    for operation in operations:
        with pytest.raises(OperationFailure) as captured:
            await operation
        assert captured.value.code == 13
