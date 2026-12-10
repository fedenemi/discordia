"""Stable schema identifiers shared by migrations and readiness checks."""

EXPECTED_SCHEMA_VERSION = "0017_private_call_ring_events"
EXPECTED_SCHEMA_VERSIONS = (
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
)
SCHEMA_MIGRATIONS_COLLECTION = "_schema_migrations"
REQUIRED_COLLECTIONS = frozenset(
    {
        "direct_conversations",
        "direct_messages",
        "private_calls",
        "presence_connections",
        "message_attachments",
        "channel_streams",
        "messages",
        "message_reactions",
        "message_outbox",
        "server_streams",
        "usage_metric_days",
        "usage_metrics_state",
        "server_metric_days",
        "server_activity_days",
        "server_metrics_state",
    }
)
