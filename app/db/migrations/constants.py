"""Stable schema identifiers shared by migrations and readiness checks."""

EXPECTED_SCHEMA_VERSION = "0004_message_search"
EXPECTED_SCHEMA_VERSIONS = (
    "0001_message_storage",
    "0002_message_mutations",
    "0003_server_deletion",
    EXPECTED_SCHEMA_VERSION,
)
SCHEMA_MIGRATIONS_COLLECTION = "_schema_migrations"
REQUIRED_COLLECTIONS = frozenset(
    {
        "channel_streams",
        "messages",
        "message_outbox",
        "server_streams",
    }
)
