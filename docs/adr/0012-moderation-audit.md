# Moderation audit log

Status: accepted and implemented.

## Decision and reason

- Store immutable, server-scoped audit entries in Servers because Servers owns
  moderation authority, mutes, bans, and the catalog authorization policy.
- Write mute and ban entries in the same PostgreSQL transaction as their
  authoritative transition. A separate asynchronous write could lose evidence or
  record an operation that rolled back.
- Treat revocation as another entry instead of editing history. Natural expiry is
  state evaluation, not a moderator action.
- Preserve user UUIDs directly rather than membership rows. Membership removal is
  part of ban behavior and must not erase actor or target identity.
- Ingest moderator message deletions from Communications through a strict,
  content-free, versioned event. Communications remains the owner of messages and
  authorship; Servers does not query its database.
- Use at-least-once delivery with the Communications outbox ID as a unique source
  identity. Exact duplicates are harmless and conflicting reuse is rejected.
- Keep the public cursor opaque and resolve its timestamp/UUID anchor only after
  current authorization. This prevents foreign cursors from disclosing entries and
  gives deterministic newest-first pages when timestamps tie.
- Expose stable IDs only. Names remain owned by Users, and message content, reasons,
  credentials, and broker details are outside the audit response.
- Backfill only facts safely reconstructable from retained mute and ban rows.
  Historical message deletions lack a retained moderator identity and cannot be
  recreated honestly.
- Delete entries with the server's existing terminal cleanup. DIS-70 does not
  introduce a global staff archive or a second moderation authority.

The exact HTTP, event, pagination, rollout, and privacy rules are defined by the
[moderation audit v1 contract](../contracts/moderation-audit-v1.md). The feature adds
one PostgreSQL migration and one RabbitMQ work queue, with no new environment
variable or runtime dependency. Rollback is forward-only after history exists.
