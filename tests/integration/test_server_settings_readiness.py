"""Reject forged settings schema profiles using PostgreSQL's actual catalogs."""

import pytest
from sqlalchemy.ext.asyncio import create_async_engine

from app.core import health

pytestmark = pytest.mark.integration


@pytest.mark.parametrize(
    "statements",
    [
        ["UPDATE alembic_version SET version_num = '0009_channel_ordering'"],
        ["INSERT INTO alembic_version VALUES ('extra_head')"],
        ["ALTER TABLE servers DROP COLUMN banner_url"],
        ["ALTER TABLE servers DROP COLUMN settings_version"],
        ["ALTER TABLE servers ALTER COLUMN banner_url TYPE varchar(2048)"],
        ["ALTER TABLE servers ALTER COLUMN settings_version TYPE integer"],
        [
            "UPDATE servers SET banner_url = ''",
            "ALTER TABLE servers ALTER COLUMN banner_url SET NOT NULL",
        ],
        ["ALTER TABLE servers ALTER COLUMN banner_url SET DEFAULT ''"],
        ["ALTER TABLE servers ALTER COLUMN banner_url SET DEFAULT 'https://cdn.example/banner'"],
        ["ALTER TABLE servers ALTER COLUMN settings_version DROP NOT NULL"],
        ["ALTER TABLE servers ALTER COLUMN settings_version DROP DEFAULT"],
        ["ALTER TABLE servers ALTER COLUMN settings_version SET DEFAULT 2"],
        ["ALTER TABLE servers DROP CONSTRAINT ck_servers_settings_version"],
        [
            "ALTER TABLE servers DROP CONSTRAINT ck_servers_settings_version",
            "ALTER TABLE servers ADD CONSTRAINT ck_servers_settings_version "
            "CHECK (settings_version >= 0)",
        ],
        [
            "ALTER TABLE servers DROP CONSTRAINT ck_servers_settings_version",
            "ALTER TABLE servers ADD CONSTRAINT ck_servers_settings_version "
            "CHECK (settings_version > 0) NOT VALID",
        ],
        ["ALTER TABLE community_outbox DROP CONSTRAINT ck_community_outbox_event_type"],
        [
            "ALTER TABLE community_outbox DROP CONSTRAINT ck_community_outbox_event_type",
            "ALTER TABLE community_outbox ADD CONSTRAINT ck_community_outbox_event_type "
            "CHECK (event_type IS NOT NULL)",
        ],
        [
            "ALTER TABLE community_outbox DROP CONSTRAINT ck_community_outbox_event_type",
            "ALTER TABLE community_outbox ADD CONSTRAINT ck_community_outbox_event_type "
            "CHECK (event_type IN ('servers.membership_changed.v1', "
            "'servers.permissions_changed.v1', 'servers.channel_deleted.v1', "
            "'servers.access_changed.v1', 'servers.server_deleted.v1'))",
        ],
        [
            "ALTER TABLE community_outbox DROP CONSTRAINT ck_community_outbox_event_type",
            "ALTER TABLE community_outbox ADD CONSTRAINT ck_community_outbox_event_type "
            "CHECK (event_type IN ('servers.membership_changed.v1', "
            "'servers.permissions_changed.v1', 'servers.channel_deleted.v1', "
            "'servers.access_changed.v1', 'servers.server_deleted.v1', "
            "'servers.settings_changed.v1')) NOT VALID",
        ],
    ],
)
async def test_readiness_requires_real_settings_objects_not_only_a_revision_stamp(
    integration_database, statements
):
    """Roll back each malformed profile so unrelated tests retain a migrated database."""
    engine = create_async_engine(integration_database.migration.url)
    try:
        async with engine.connect() as connection:
            transaction = await connection.begin()
            try:
                ready = await connection.exec_driver_sql(
                    health.SCHEMA_READINESS_QUERY, (health.EXPECTED_DATABASE_REVISION,)
                )
                assert all(ready.one())
                for statement in statements:
                    await connection.exec_driver_sql(statement)
                malformed = await connection.exec_driver_sql(
                    health.SCHEMA_READINESS_QUERY, (health.EXPECTED_DATABASE_REVISION,)
                )
                assert not all(malformed.one())
            finally:
                await transaction.rollback()
    finally:
        await engine.dispose()
