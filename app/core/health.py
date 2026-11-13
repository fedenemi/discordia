"""Expose liveness and bounded checks of required runtime dependencies."""

import asyncio
import logging
from collections.abc import Mapping
from datetime import datetime
from typing import Any

from fastapi import APIRouter, Request, status
from fastapi.responses import JSONResponse
from pymongo.asynchronous.database import AsyncDatabase
from pymongo.errors import OperationFailure

from app.core.config import MongoSettings, Settings
from app.db.client import create_mongo_client
from app.db.migrations.constants import (
    EXPECTED_SCHEMA_VERSIONS,
    REQUIRED_COLLECTIONS,
    SCHEMA_MIGRATIONS_COLLECTION,
)
from app.db.migrations.versions.v0004_message_search import SEARCH_INDEXES
from app.db.migrations.versions.v0006_server_metrics import INDEXES as SERVER_METRIC_INDEXES
from app.db.migrations.versions.v0009_direct_messages import INDEXES as DIRECT_INDEXES
from app.db.migrations.versions.v0010_private_calls import INDEXES as CALL_INDEXES
from app.db.migrations.versions.v0012_activity_presence import INDEXES as PRESENCE_INDEXES
from app.db.migrations.versions.v0013_notification_history import INDEX as DIRECT_ACTIVITY_INDEX

router = APIRouter(tags=["health"])
logger = logging.getLogger(__name__)


def _command_failure(stage: str, error: OperationFailure) -> str:
    """Identify the failed probe command without logging Atlas response details.

    Atlas uses the same numeric error code for different failures. The fixed stage
    names distinguish ``hello`` from schema commands while
    keeping provider messages, connection details, and credentials out of logs.
    """
    code = error.code if error.code is not None else "unknown"
    return f"{stage}_OperationFailure_{code}"


def _is_writable_replica_primary(
    hello: dict[str, Any],
    settings: MongoSettings,
) -> bool:
    if hello.get("isWritablePrimary") is not True or not hello.get("setName"):
        return False
    return settings.replica_set is None or hello["setName"] == settings.replica_set


async def _schema_readiness_problem(database: AsyncDatabase[dict[str, Any]]) -> str | None:
    """Check required schema using the driver's basic collection-list command.

    The deployed Atlas tier rejected the previous raw command. The runtime role
    grants listCollections separately from collection-scoped CRUD. A plain driver
    listing avoids optional filter/authorization flags while handling cursor pages.
    Keep failures categorized without exposing the provider's response text.
    """
    try:
        collection_names = set(await database.list_collection_names())
    except OperationFailure as error:
        return _command_failure("list_collections", error)
    if not REQUIRED_COLLECTIONS.issubset(collection_names):
        return "schema"

    try:
        migrations = await (
            database[SCHEMA_MIGRATIONS_COLLECTION]
            .find({}, {"version": 1, "_id": 0})
            .sort("version", 1)
            .limit(len(EXPECTED_SCHEMA_VERSIONS) + 1)
            .to_list(length=len(EXPECTED_SCHEMA_VERSIONS) + 1)
        )
    except OperationFailure as error:
        return _command_failure("migration_history", error)
    expected = [{"version": version} for version in EXPECTED_SCHEMA_VERSIONS]
    if migrations != expected:
        return "schema"
    return await _data_readiness_problem(database)


async def _data_readiness_problem(database) -> str | None:
    """Verify usable data indexes and immutable metric coverage after schema identity.

    All probes are read-only and use the runtime identity. A recorded version alone
    cannot prove the uniqueness or index shape required by application queries.
    """
    reaction_problem = await _reaction_index_readiness_problem(database)
    if reaction_problem is not None:
        return reaction_problem
    index_problem = await _search_index_readiness_problem(database)
    if index_problem is not None:
        return index_problem
    try:
        coverage = await database["usage_metrics_state"].find_one({"_id": "platform"})
    except OperationFailure as error:
        return _command_failure("metrics_coverage", error)
    if coverage is None or not isinstance(coverage.get("started_at"), datetime):
        return "metrics_coverage"
    try:
        state = await database["server_metrics_state"].find_one({"_id": "server"})
        if state is None or not isinstance(state.get("started_at"), datetime):
            return "server_metrics_coverage"
        for collection, indexes in SERVER_METRIC_INDEXES.items():
            for index in indexes:
                plan = await (
                    database[collection]
                    .find({"server_id": None}, {"_id": 1})
                    .hint(index["name"])
                    .limit(1)
                    .explain()
                )
                if not _index_plan_matches(plan, index["name"], index["keys"], unique=True):
                    return "server_metrics_schema"
    except OperationFailure as error:
        return _command_failure("server_metrics_schema", error)
    call_problem = await _call_index_readiness_problem(database)
    if call_problem is not None:
        return call_problem
    presence_problem = await _presence_index_readiness_problem(database)
    if presence_problem is not None:
        return presence_problem
    return await _attachment_index_readiness_problem(database)


async def _reaction_index_readiness_problem(database) -> str | None:
    """Require usable reaction indexes, including uniqueness, under runtime reads.

    Explain uses existing find privileges. No schema administration or listIndexes
    permission is added to the API identity just to perform readiness checks.
    """
    from app.db.migrations.versions.v0008_message_reactions import REACTION_INDEXES

    try:
        for index in REACTION_INDEXES:
            plan = await (
                database.message_reactions.find({index["keys"][0][0]: None}, {"_id": 1})
                .hint(index["name"])
                .limit(1)
                .explain()
            )
            if not _index_plan_matches(plan, index["name"], index["keys"], unique=index["unique"]):
                return "reactions_schema"
    except OperationFailure as error:
        return _command_failure("reactions_schema", error)
    return None


async def _direct_index_readiness_problem(database) -> str | None:
    """Require usable exact private indexes without granting runtime schema privileges.

    Uniqueness protects pair convergence, retry keys and creation positions. Hinted
    explains inspect keys/uniqueness and reject partial or sparse substitutions.
    """
    try:
        for collection, indexes in DIRECT_INDEXES.items():
            if collection == "direct_messages":
                indexes = (*indexes, DIRECT_ACTIVITY_INDEX)
            for index in indexes:
                field = index["keys"][0][0]
                plan = (
                    await database[collection]
                    .find({field: None}, {"_id": 1})
                    .hint(index["name"])
                    .limit(1)
                    .explain()
                )
                if not _index_plan_matches(
                    plan, index["name"], index["keys"], unique=index["unique"]
                ):
                    return "direct_schema"
    except OperationFailure as error:
        return _command_failure("direct_schema", error)
    return None


async def _call_index_readiness_problem(database) -> str | None:
    """Require the exact reservation predicate, not merely an index with its name.

    Partial-index explains expose only ``isPartial``, not the filter that enforces
    one live call per user. The runtime therefore receives listIndexes solely on
    private_calls, alongside its find/insert/update rights. No schema write right
    is granted. Hidden, sparse or differently filtered replacements are unready.
    """
    try:
        indexes = await database["private_calls"].index_information()
        for expected in CALL_INDEXES:
            actual = indexes.get(expected["name"], {})
            if list(actual.get("key", [])) != expected["keys"]:
                return "private_calls_schema"
            for option in ("unique", "partialFilterExpression", "expireAfterSeconds"):
                default = False if option == "unique" else None
                if actual.get(option, default) != expected.get(option, default):
                    return "private_calls_schema"
            if actual.get("sparse", False) or actual.get("hidden", False):
                return "private_calls_schema"
    except OperationFailure as error:
        return _command_failure("private_calls_schema", error)
    return None


async def _presence_index_readiness_problem(database) -> str | None:
    """Check lease query and TTL indexes using collection-scoped listIndexes access.

    The TTL option is not visible in a query plan. A missing or altered index would
    either grow retained leases indefinitely or make bounded user queries inefficient.
    Expiry decisions themselves do not depend on the TTL worker.
    """
    try:
        indexes = await database["presence_connections"].index_information()
        for expected in PRESENCE_INDEXES:
            actual = indexes.get(expected["name"], {})
            if list(actual.get("key", [])) != expected["keys"]:
                return "presence_schema"
            if actual.get("expireAfterSeconds") != expected.get("expireAfterSeconds"):
                return "presence_schema"
            if (
                actual.get("unique", False)
                or actual.get("sparse", False)
                or actual.get("hidden", False)
                or actual.get("partialFilterExpression")
            ):
                return "presence_schema"
    except OperationFailure as error:
        return _command_failure("presence_schema", error)
    return None


def _index_plan_matches(plan: dict, name: str, keys: list, *, unique: bool) -> bool:
    """Verify the actual indexed plan, including uniqueness needed for exact counts.

    A named hint alone accepts a replaced index. Inspecting the plan also rejects
    wrong keys and partial/sparse definitions without granting runtime listIndexes.
    """
    pending = [plan["queryPlanner"]["winningPlan"]]
    while pending:
        node = pending.pop()
        if not isinstance(node, Mapping):
            continue
        if node.get("indexName") == name:
            return (
                list(node.get("keyPattern", {}).items()) == keys
                and bool(node.get("isUnique", False)) == unique
                and not node.get("isSparse", False)
                and not node.get("isPartial", False)
            )
        pending.extend(value for value in node.values() if isinstance(value, Mapping))
        pending.extend(
            child for value in node.values() if isinstance(value, list) for child in value
        )
    return False


async def _search_index_readiness_problem(database: AsyncDatabase[dict[str, Any]]) -> str | None:
    """Inspect hinted query plans with the runtime role's existing find privilege.

    Runtime identities deliberately cannot list indexes. Explain uses the same
    authorization as find, and a null server key cannot match valid UUID-owned
    messages. Named hints reject missing/hidden indexes; plan facts reject a
    replaced key order, unique, sparse, or partial definition. No message body is
    read or logged and the outer readiness deadline bounds these probes.
    """
    try:
        for name, keys in SEARCH_INDEXES.items():
            plan = (
                await database["messages"]
                .find({"server_id": None}, {"_id": 1})
                .hint(name)
                .limit(1)
                .explain()
            )
            if not _index_plan_matches(plan, name, keys, unique=False):
                return "schema"
    except OperationFailure as error:
        if error.code == 2:
            return "schema"
        return _command_failure("search_indexes", error)
    return await _direct_index_readiness_problem(database)


async def _probe_mongodb(settings: Settings) -> str | None:
    """Name the failed MongoDB invariant without exposing provider error details.

    The probe uses a fresh client and closes it even when discovery or schema reads
    fail. Returning a short reason lets deployment logs distinguish topology from
    migration failures while keeping credentials and server responses private.
    """
    timeout = settings.health.readiness_timeout_seconds
    client = create_mongo_client(settings.mongodb, timeout_cap_seconds=timeout)

    try:
        try:
            hello = await client.admin.command({"hello": 1})
        except OperationFailure as error:
            return _command_failure("hello", error)
        if not _is_writable_replica_primary(hello, settings.mongodb):
            return "replica_primary"
        return await _schema_readiness_problem(client[settings.mongodb.name])
    finally:
        await client.close()


async def _mongodb_readiness_problem(request: Request) -> str | None:
    """Return a safe failure category for the bounded MongoDB probe.

    Provider exception messages can contain connection details, so logs receive
    only the exception class and, for MongoDB command failures, its numeric code.
    The public response stays generic.
    """
    settings: Settings = request.app.state.settings

    try:
        async with asyncio.timeout(settings.health.readiness_timeout_seconds):
            return await _probe_mongodb(settings)
    except OperationFailure as exc:
        return f"OperationFailure_{exc.code if exc.code is not None else 'unknown'}"
    except Exception as exc:
        return type(exc).__name__


async def _broker_is_ready(request: Request) -> bool:
    """Bound the broker readiness probe and translate dependency failure to false.

    Realtime fan-out and domain consumers are required before advertising readiness,
    ensuring the process is ready to handle both live deliveries and external events.
    """
    settings: Settings = request.app.state.settings
    try:
        async with asyncio.timeout(settings.health.readiness_timeout_seconds):
            if (
                hasattr(request.app.state, "fanout_adapter")
                and not await request.app.state.fanout_adapter.is_ready()
            ):
                return False
            manager = getattr(request.app.state, "connection_manager", None)
            if (
                manager is not None
                and getattr(manager, "calls", None) is not None
                and not await manager.calls.is_ready()
            ):
                return False
            if (
                manager is not None
                and manager.direct is not None
                and not await manager.direct.adapter.is_ready()
            ):
                return False
            if (
                hasattr(request.app.state, "voice_adapter")
                and not await request.app.state.voice_adapter.is_ready()
            ):
                return False
            if (
                hasattr(request.app.state, "revocation_consumer")
                and not await request.app.state.revocation_consumer.is_ready()
            ):
                return False
            if (
                hasattr(request.app.state, "unread_consumer")
                and not await request.app.state.unread_consumer.is_ready()
            ):
                return False
            return not (
                hasattr(request.app.state, "event_consumer")
                and not await request.app.state.event_consumer.is_ready()
            )
    except Exception:
        return False


@router.get("/livez")
async def livez() -> dict[str, str]:
    """Report process liveness without consulting external dependencies."""
    return {"status": "ok"}


@router.get("/readyz")
async def readyz(request: Request) -> JSONResponse:
    """Require both durable storage and live broker readiness before advertising ready.

    The checks run concurrently under their own bounds. This endpoint is a deployment
    signal only: the local static Kong configuration does not automatically remove an
    unready target, and liveness remains independent so an orchestrator can distinguish
    dependency failure from a dead process. Logs report a safe component failure
    category only when readiness changes; clients never see provider details.
    """
    mongodb_problem, broker_ready = await asyncio.gather(
        _mongodb_readiness_problem(request),
        _broker_is_ready(request),
    )
    diagnosis = (mongodb_problem, broker_ready)
    previous = getattr(request.app.state, "readiness_diagnosis", None)
    if diagnosis != previous:
        request.app.state.readiness_diagnosis = diagnosis
        if mongodb_problem is not None or not broker_ready:
            logger.warning(
                "Readiness unavailable: mongodb=%s, rabbitmq=%s",
                mongodb_problem or "ready",
                "ready" if broker_ready else "unavailable",
            )
        elif previous is not None:
            logger.info("Readiness restored")

    if mongodb_problem is None and broker_ready:
        return JSONResponse(content={"status": "ok"})

    return JSONResponse(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        content={"status": "unavailable"},
    )


async def _attachment_index_readiness_problem(database):
    """Require lifecycle and unique object indexes before accepting attachment writes.

    This collection alone receives listIndexes permission; readiness never creates
    indexes or repairs validators with the runtime identity.
    """
    from app.db.migrations.versions.v0014_message_attachments import INDEXES

    try:
        actual = await database["message_attachments"].index_information()
        for expected in INDEXES:
            index = actual.get(expected["name"], {})
            if (
                list(index.get("key", [])) != expected["keys"]
                or bool(index.get("unique")) != bool(expected.get("unique"))
                or index.get("hidden")
                or index.get("partialFilterExpression")
                or index.get("sparse")
                or "expireAfterSeconds" in index
            ):
                return "attachment_schema"
    except OperationFailure as error:
        return _command_failure("attachment_schema", error)
    return None
