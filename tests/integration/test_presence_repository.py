"""Exercise shared presence leases against an isolated real MongoDB replica set."""

import os
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest

from app.db.migrations.runner import run_migrations
from app.modules.presence.repository import PresenceRepository

pytest_plugins = ["tests.integration.test_mongodb"]
pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.getenv("RUN_MONGODB_INTEGRATION_TESTS") != "1", reason="requires isolated MongoDB"
    ),
]


async def test_shared_leases_and_expiry_do_not_depend_on_ttl(runtime_database, migration_database):
    _, database = runtime_database
    _, migration = migration_database
    await run_migrations(migration)
    first, second = PresenceRepository(database), PresenceRepository(database)
    user, session, process = uuid4(), uuid4(), uuid4()
    one, two = uuid4(), uuid4()
    try:
        await first.renew(one, user, session, process, active=True)
        await second.renew(two, user, uuid4(), uuid4(), active=False)
        assert await second.activity([user], 300) == {user: True}
        await first.remove(one)
        assert await second.activity([user], 300) == {user: False}
        await database.presence_connections.update_one(
            {"_id": two}, {"$set": {"expires_at": datetime.now(UTC) - timedelta(seconds=1)}}
        )
        assert await first.activity([user], 300) == {}
        assert await database.presence_connections.find_one({"_id": two}) is not None
    finally:
        await database.presence_connections.delete_many({"_id": {"$in": [one, two]}})


async def test_concurrent_renewals_and_server_interaction_boundary(
    runtime_database, migration_database
):
    import asyncio

    _, database = runtime_database
    _, migration = migration_database
    await run_migrations(migration)
    first, second = PresenceRepository(database), PresenceRepository(database)
    user, session, process = uuid4(), uuid4(), uuid4()
    connection = uuid4()
    try:
        await asyncio.gather(
            *(first.renew(connection, user, session, process, active=True) for _ in range(8))
        )
        previous = await database.presence_connections.find_one({"_id": connection})
        await second.renew(connection, user, session, process, active=False)
        later = await database.presence_connections.find_one({"_id": connection})
        assert later["last_interaction_at"] == previous["last_interaction_at"]
        assert later["expires_at"] >= previous["expires_at"]
        assert await second.activity([user], 300) == {user: True}
        await database.presence_connections.update_one(
            {"_id": connection},
            {"$set": {"last_interaction_at": datetime.now(UTC) - timedelta(seconds=301)}},
        )
        assert await first.activity([user], 300) == {user: False}
        await second.renew(connection, user, session, process, active=True)
        assert await first.activity([user], 300) == {user: True}
    finally:
        await database.presence_connections.delete_one({"_id": connection})


async def test_presence_indexes_are_required_for_readiness(runtime_database, migration_database):
    from app.core.health import _presence_index_readiness_problem
    from app.db.migrations.versions.v0012_activity_presence import upgrade

    _, database = runtime_database
    _, migration = migration_database
    await run_migrations(migration)
    assert await _presence_index_readiness_problem(database) is None
    try:
        await migration.presence_connections.drop_index("ttl_presence_expiry")
        assert await _presence_index_readiness_problem(database) == "presence_schema"
    finally:
        await upgrade(migration)
    assert await _presence_index_readiness_problem(database) is None
