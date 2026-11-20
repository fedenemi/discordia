# Communications persistence

[Persistence index](../persistence-design.md) · MongoDB / asynchronous PyMongo

Durable channel text history, sequence allocation, send deduplication and deletion.
Voice participants, mute state and WebRTC signaling are transient; media stays peer to peer.
Communications does not persist mute policy. It treats
`servers.permissions_changed.v1` as an invalidation hint and rechecks the current
Servers decision for affected local voice participants; the event, its access version,
and its deadline are never an authorization cache. Natural mute expiry is therefore
observed by the next current access check rather than by a Communications timer.

## Model

| Collection | Purpose and key invariant |
| --- | --- |
| `direct_conversations` | Unique canonical pair, two immutable participants and durable last sequence |
| `direct_messages` | Unique author/attempt and conversation/sequence; author revisions and content-free tombstones |
| `private_calls` | One ringing/active call per participant; conditional lifecycle revisions, independent socket leases and terminal retry retention |
| `server_streams` | `_id = server_id`; write guard, terminal deletion fence, purge completion and acknowledgement ID |
| `channel_streams` | `_id = channel_id`; server ID, sequence counter, last-message time, terminal deletion fence and purge acknowledgement ID |
| `messages` | Message UUID, external server/channel/author IDs, client request ID, sequence, content and time |
| `message_outbox` | Stable event UUID, metadata payload, retry lease, publication/failure state and retention deadline. Community events carry `server_id`; the content-free direct-message push event (migration 0015) and the two private-call ringing events (migration 0017) carry neither server nor channel and are never touched by purges |
| `server_metric_days` | Unique `(server_id, day)`; sent-message total in the message transaction |
| `server_activity_days` | Unique `(server_id, day, user_id)`; distinct participation/foreground observations |
| `server_metrics_state` | Read-only singleton server metrics rollout boundary |
| `usage_metric_days` | UTC-midnight `_id`; content-free global sent-message count committed with each new message |
| `usage_metrics_state` | Immutable singleton rollout timestamp; distinguishes untracked dates from empty days |

```mermaid
flowchart LR
    servers[server_streams] -->|server_id| streams[channel_streams]
    streams[channel_streams] -->|channel_id| messages[messages]
    messages -->|Atomic send| outbox[message_outbox]
    streams -->|Purge acknowledgement| outbox
    servers -->|Server purge acknowledgement| outbox
```

Exact fields and validators: [documents](../../../discordia-communications/app/modules/messages/documents.py),
[version 0001_message_storage](../../../discordia-communications/app/db/migrations/versions/v0001_message_storage.py),
and [version 0003_server_deletion](../../../discordia-communications/app/db/migrations/versions/v0003_server_deletion.py).
Server/channel IDs belong to Servers, author IDs to Users; MongoDB has no FKs.
Transactions enforce local server/channel agreement. Streams contain no replicated
names, permissions or membership arrays.

Strict validators enforce shapes, states and counters. UUIDs use standard subtype 4;
JSON Schema accepts binary values, so typed boundaries also reject non-UUID decoding.
Sequences use BSON int64 and decimal strings in transport. Dates use UTC BSON precision.
Messages contain 1–2,000 Unicode code points, cannot be all whitespace and retain submitted text.

## Indexes

| Index beyond built-in `_id` | Purpose |
| --- | --- |
| Unique `messages(channel_id, sequence)` | History ordering, replay and channel purge |
| Unique `messages(author_id, client_message_id)` | Send deduplication across retries/channels |
| Outbox `(available_at, _id)`, pending only | Due publication claims |
| Outbox `(channel_id, event_type, _id)` | Purge message events while retaining acknowledgements |
| Outbox `(server_id, event_type, _id)` | Purge every obsolete server event while retaining its terminal acknowledgement |
| Outbox TTL `purge_after`, zero delay | Seven-day published-event retention |
| Streams `(deleted_at, _id)`, fenced/unpurged only | Resume interrupted purges |

## Send, replay and publication

- Validate current Users session and Servers text-channel admission before creating
  a stream or accessing history. Client permission claims are never authoritative.
- In one bounded transaction, reject fenced streams, resolve author/request retries,
  increment the counter, and insert message plus metadata event. Matching retries
  return the original result; changed channel/content conflicts. Message time is
  `max(now, last_message_at)`; rolled-back sends consume no sequence.
- Use primary reads, snapshot transactions and majority commit/write acknowledgement.
  Driver retries may rerun callbacks: never perform external side effects inside them.
  Confirm acceptance only after commit; uncertain results retain the client request ID.
- History pages use channel-scoped sequence cursors, default 50, maximum 100, with
  primary/majority reads. On reconnect, attach live delivery before capturing the
  high-water sequence, replay to it and merge buffered events. Deduplicate IDs and
  advance only contiguous cursors; buffer overflow triggers replay.
- Claim publication atomically with a fresh lease ID/deadline. Only its current owner
  may complete the attempt after broker confirmation. Crashes can duplicate or reorder
  events; retain stable IDs and explicit failed work.

| Event | Payload |
| --- | --- |
| [`communications.message_created.v1`](notifications.md#implemented-channel-activity-workflow) | Server/channel/message/author IDs, sequence and time; no body or recipient array |
| `communications.channel_history_deleted.v1` | Server/channel IDs, source deletion event ID and completion time |
| `communications.server_history_deleted.v1` | Server ID, source deletion event ID and completion time |

Communications owns the `communications.message_created.v1` event schema and its
publication. The publisher remains deferred; when implemented, it must publish to
the `discordia.events` exchange with routing key
`communications.message_created.v1`. Notifications owns the consumer queue,
binding, retry, and dead-letter topology described in the [channel-activity
workflow](notifications.md#implemented-channel-activity-workflow).

## Channel deletion and retention

On `servers.channel_deleted.v1`, first persist a terminal stream fence (even for an
empty channel). Concurrent sends write the same stream and therefore commit before
the fence or fail/retry against it. Close live access, then batch-delete messages
and message-created outbox entries. Once empty, atomically record completion and
its acknowledgement event. Replays reuse the stored acknowledgement ID, even after
outbox retention. Delayed publications cannot revive deleted state.

Messages live until channel deletion; minimal stream tombstones remain for replay
safety. Published events expire after seven days; pending/failed work has no TTL.
TTL is cleanup, never authorization or proof of purge. Do not log message bodies,
tokens, database URIs or signaling payloads.

## Server deletion

On `servers.server_deleted.v1`, every message transaction first writes the
`server_streams` guard. The deletion fence therefore commits before a concurrent
message write or forces that transaction to retry against terminal state. A
restart resumes bounded deletion of messages, channel projections, and obsolete
outbox rows from the retained server tombstone. Finalization verifies those owned
collections are empty and atomically records the stable
`communications.server_history_deleted.v1` acknowledgement. Communications never
deletes data in another service database and the fence has no restoration path.

## Runtime and remaining scope

Version collections, validators and indexes outside API startup; retries reject
incompatible definitions and unknown versions. Run one migration executor at a time.
An authenticated local replica set enables transactions, not high availability.
Each process owns/closes its async client; each transaction owns its session.

Send/history APIs, publishers, purge workers and realtime replay remain to implement.
Admission envelopes, multi-instance fan-out, voice coordination and connection expiry
need explicit contracts; revocations must reach every live instance. Voice is capped
at seven participants. DMs, attachments, reactions, individual message editing/deletion,
search, custom status, video and screen sharing remain optional/deferred.

## Global usage retention

The runtime role can find/insert/update daily counts and only find coverage; it may
not remove aggregate history or rewrite the cutover. Transaction rollback and client
message deduplication include the counter. Channel/server purges name only their
owned history/projection collections, never global metrics. See the
[metric contract](../contracts/global-metrics-v1.md) for periods and coverage.

## Server administration metrics

Migration `0006_server_metrics` owns the scoped collections, strict validators,
compound unique indexes, and immutable coverage. The server/date prefix supports
bounded daily scans and period-wide user deduplication in MongoDB. Runtime may
remove scoped facts only through the terminal purge, while global aggregates keep
their retention privileges. See the [server metrics contract](../contracts/server-metrics-v1.md)
for the fresh Servers authorization decision and client observation boundary.

## Private message storage

Migration `0009_direct_messages` adds the two direct collections, strict validators,
pair/attempt/sequence uniqueness and bounded participant listing/history indexes.
Private history has no server/channel reference and is never part of community
purges. Its transaction counts committed new sends in the existing global metric;
replays, edits and deletions do not change that count. Runtime has only
find/insert/update on private collections, preserving tombstones. Readiness checks
migration history, both collections and usable exact indexes. Apply this one new
Communications migration after runtime-role reconciliation and before starting
compatible writers. The [DM contract](../../../discordia-communications/docs/direct-messages.md)
owns recovery, digest retention, retry behavior and rollout.

## Private call control

Migration `0010_private_calls` adds one collection of IDs, state and deadlines.
A partial unique multikey index reserves both participants while ringing/active;
ending a call releases both in the same document write. Separate endpoint leases
and conditional revisions settle races without storing audio or SDP/ICE. Ended
metadata has a 24-hour minimum retry-retention window followed by TTL cleanup.
Runtime receives find/insert/update/listIndexes on this collection only. The
[call contract](../../../discordia-communications/docs/private-calls.md) owns
reconciliation, authorization, exact index readiness and compatible replacement.
