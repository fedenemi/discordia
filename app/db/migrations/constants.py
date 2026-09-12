"""Stable schema identifiers shared by migrations and readiness checks."""

EXPECTED_SCHEMA_VERSION = "0001_message_storage"
SCHEMA_MIGRATIONS_COLLECTION = "_schema_migrations"
REQUIRED_COLLECTIONS = frozenset(
    {
        "channel_streams",
        "messages",
        "message_outbox",
    }
)
