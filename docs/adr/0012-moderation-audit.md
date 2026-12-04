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

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision above is unchanged._

**Recorded** marks an option this record or a linked document already rejects;
the reason is lifted from there. **Comparable** marks a technically comparable
option ruled out by the cited constraint; the repository does not record that it
was evaluated when the decision was made.

- **Recorded — writing mute and ban entries asynchronously.** A separate write
  could lose evidence or record an operation that rolled back, so the entry
  shares the transaction of its transition.
- **Recorded — editing an entry when a sanction is revoked.** Revocation is
  another entry; natural expiry is state evaluation, not a moderator action.
- **Recorded — referencing membership rows.** A ban removes the membership, and
  that must not erase actor or target identity, so user UUIDs are stored.
- **Recorded — Servers reading message deletions from the Communications
  database.** Communications owns messages and authorship; Servers ingests a
  strict, content-free, versioned event instead.
- **Recorded — backfilling historical message deletions.** They lack a retained
  moderator identity and cannot be recreated honestly.
- **Recorded — a cursor resolved before authorization.** The opaque cursor's
  anchor is resolved only after the current authorization check, so a foreign
  cursor cannot disclose entries.
- **Recorded — names, message content or reasons in the response.** Names belong
  to Users; only stable IDs are exposed.
- **Recorded — a global staff archive or a second moderation authority.** The
  feature introduces neither; entries are deleted with the server's terminal
  cleanup.
- **Comparable — a separate audit service, or the log owned by Communications.**
  Servers owns moderation authority, mutes, bans and the authorization policy,
  and the
  [engineering standards](../../../discordia-infra/docs/engineering-standards.md#services-and-boundaries)
  allow a new service only when ownership and operating cost justify it.
