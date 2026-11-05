# Moderator message deletion audit event

This document defines the Communications-owned event consumed by Servers for the
DIS-70 moderation audit log.

## Event

Routing key and envelope type:

```text
communications.message_deleted_by_moderator.v1
```

Exact envelope:

```json
{
  "id": "<event-uuid>",
  "type": "communications.message_deleted_by_moderator.v1",
  "occurred_at": "2026-10-31T12:00:00Z",
  "payload": {
    "server_id": "<server-uuid>",
    "channel_id": "<channel-uuid>",
    "message_id": "<message-uuid>",
    "actor_user_id": "<moderator-uuid>",
    "target_user_id": "<author-uuid>",
    "deleted_at": "2026-10-31T12:00:00Z"
  }
}
```

All UUIDs use canonical string form. Both timestamps are timezone-aware and equal.
Unknown envelope or payload fields are invalid. `actor_user_id` and
`target_user_id` must differ.

The agreed type differs from the issue's initial proposed name
`communications.moderation_message_deleted.v1`. The type above is the contract
implemented by the compatible Servers consumer and is the only type published.

## Creation rules

Communications creates the event only when an authenticated requester successfully
deletes a message authored by another user after current channel visibility and
Servers-owned `manage_messages` checks pass.

The MongoDB transaction atomically:

1. writes the content-free tombstone;
2. retains the first deleting moderator and committed deletion time;
3. retains a newly generated stable event ID;
4. inserts the outbox intent using that same event ID;
5. removes all reaction memberships for the deleted message.

If any write rolls back, the tombstone, audit intent, and reaction cleanup all roll back. An
author deleting their own message creates no audit intent.

Repeating or racing a delete against an existing tombstone preserves the original
actor, target, time, event ID, revision, and outbox intent. It does not describe a
second moderation action.

## Delivery and consumption

The existing outbox worker publishes to the durable `discordia.events` topic
exchange. Publication is asynchronous and at least once. A transient broker failure
leaves the row pending with bounded backoff even after the ordinary attempt limit.
Process restart resumes from MongoDB.

Servers validates the exact v1 schema and deduplicates by envelope `id`. Duplicate,
delayed, concurrent, or reordered broker deliveries therefore create at most one
audit entry.

Communications never writes to the Servers database, and Servers remains responsible
for audit-log storage and read authorization.

## Privacy and retention

The event contains identifiers and time only. It must never contain:

- message content or attachments;
- display names or email addresses;
- access or refresh tokens;
- client-provided permission claims;
- broker credentials or internal metadata.

Published outbox rows use the existing seven-day cleanup policy after successful
publication. The stable event ID remains on the message tombstone until the owning
channel or server history is deleted.

Migration `0007_moderator_deletion_audit` changes validators additively. It does not
backfill historical tombstones because earlier rows did not retain the deleting
moderator. Apply the migration before deploying writers that can emit this event.
The following `0008_message_reactions` migration preserves this audit validator
while adding the independent reaction revision and membership collection.

## Verification

Unit and MongoDB integration tests cover exact serialization, self-deletion,
authorization denial, transaction rollback, retries, concurrency, fences, purges,
and durable broker retry. RabbitMQ integration publishes the exact envelope.

The isolated cross-service assertion uses real Gateway sessions, two Communications
instances, MongoDB, RabbitMQ, Servers, and PostgreSQL. It commits one moderator
deletion, reads the Servers audit entry, republishes the same retained event twice,
and proves that only one audit entry exists:

```bash
bash scripts/assert-moderation-audit-live.sh \
  /absolute/path/to/discordia-infra \
  /absolute/path/to/discordia-servers
```
