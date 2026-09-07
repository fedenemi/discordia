# Notifications persistence

[Persistence index](../persistence-design.md) · PostgreSQL / JPA / Flyway

Channel/server unread indicators, read progress and recovery-email delivery state.
Projections support these queries; they never grant access or validate recovery tokens.

## Model

| Table | Purpose and key invariant |
| --- | --- |
| `channel_activity` | PK external channel ID; maximum message sequence and terminal deletion state |
| `membership_read_scopes` | PK external membership incarnation; server/user IDs, event version and terminal removal |
| `channel_reads` | PK `(membership_id, channel_id)`; monotonic read sequence; same-server composite FKs to scope/activity |
| `recovery_email_jobs` | PK source event ID, unique reset ID, 32-byte envelope fingerprint, protected payload, expiry and lease |
| `email_delivery_attempts` | Unique `(job_id, attempt_number)`; controlled outcome/time; FK cascades job cleanup |
| `channel_deletion_acks` | Stable event ID; unique channel FK and publication state |

```mermaid
erDiagram
    membership_read_scopes ||--o{ channel_reads : scopes
    channel_activity ||--o{ channel_reads : tracks
    channel_activity ||--o| channel_deletion_acks : acknowledges
    recovery_email_jobs ||--o{ email_delivery_attempts : records
```

Exact schema: [JPA models](../../../discordia-notifications/src/main/kotlin/org/discordia/notifications/model/),
[Flyway V1](../../../discordia-notifications/src/main/resources/db/migration/V1__notification_schema.sql).
External user/reset IDs belong to Users; server/channel/membership IDs to Servers;
message sequences to Communications. Internal FKs restrict deletion except attempt cleanup.

Indexes support active user scopes, removed-scope/channel cleanup, due jobs, abandoned
leases, expiry and pending/published acknowledgements. Read sequences may exceed local
activity because a confirmed read can arrive before its asynchronous activity event.

## Unread and deletion rules

- Message-created events advance activity by maximum sequence; only an advancing
  sequence changes its timestamp. Duplicate/older events have no extra effect.
- Membership removal is terminal for that incarnation, including out-of-order joins.
  Rejoining creates a new scope. Trusted owner responses can fill missing projections
  during event lag, but cannot revive removed/deleted IDs.
- Validate the current session and authorized membership/channels before reading or
  updating progress. Lock scope before channel activity when both are required.
- Unread is `latest_sequence > COALESCE(read_sequence, 0)` for an authorized live
  channel/current membership; aggregate booleans by server. Own sends do not silently
  mark unseen messages read. Activity is eventually consistent.
- Mark-read validates the channel-scoped committed sequence with Communications and
  applies `GREATEST(existing, confirmed)`. Reject foreign/future sequences.
- Mark-all captures authorized cutoffs in batches of at most 100. Each batch commits
  independently; newer messages remain unread. Partial failure is explicit and safe
  to retry. Use batched owner queries, not remote calls per channel.
- Channel deletion first persists its fence, then removes reads in bounded batches.
  Once empty, clear activity sequence/time and atomically store completion plus
  `notifications.channel_state_deleted.v1` (server/channel IDs, source event ID, time).
  Broker-confirmed retries reuse its stable acknowledgement ID. Membership removal
  similarly fences before cleanup; delayed events cannot restore state.

## Recovery delivery rules

Deduplicate Users recovery events by event/reset ID and compare immutable envelope
fingerprints; conflicting duplicates fail. Commit the job before acknowledging the
broker. Users owns expiry (maximum one hour); late events create payload-free expired
jobs. Queue delays and retries never extend token lifetime.

The shared envelope uses maintained AES-256-GCM APIs, fresh nonce and a dedicated
versioned key. Bind event/user/reset IDs and expiry as authenticated metadata;
fingerprint the immutable envelope and metadata. Persist no plaintext email/token.
Exact binary serialization and key provisioning require contract tests before adapters.

Claim with `FOR UPDATE SKIP LOCKED`; allocate attempt and lease in one transaction.
Perform bounded SMTP I/O outside it; only the matching lease can complete the attempt.
Recover abandoned leases as `unknown`. Retry at most five times with exponential
backoff from 60 seconds, capped at 15 minutes and always before expiry; permanent
errors fail immediately. Erase ciphertext/key ID on sent/failed/expired transitions.

Job states are `pending`, `sending`, `sent`, `expired`, `failed`; only sending has
lease fields. Attempts are `started`, `sent`, `transient_failure`, `permanent_failure`
or `unknown`. `sent` means SMTP acceptance, not inbox delivery. Lost confirmation
can duplicate email: reuse Message-ID and the same single-use link, without claiming
exactly-once delivery. Logs/attempts retain controlled codes, never payloads/provider responses.

## Retention and remaining scope

Read progress lasts for the live membership/channel; minimal terminal tombstones
remain for replay safety. Keep published acknowledgements seven days; delete terminal
jobs seven days after expiry, cascading attempts. Expired protected payloads must be
cleaned even during broker outages.

Flyway runs only in the migration profile; JPA uses `ddl-auto: validate` and
`open-in-view: false`. Framework resources close on shutdown. Runtime readiness
checks schema, PostgreSQL, RabbitMQ and SMTP with bounded waits.

Unread APIs, event consumers, envelope encryption and email/cleanup workers remain to
implement. Current-access and batched high-water contracts are dependencies for them.
Preferences, muting, push/devices, mentions, DMs and notification-center history remain
optional/deferred. Mailpit is only the local delivery dependency.
