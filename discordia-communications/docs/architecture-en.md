> English translation of [`architecture.md`](architecture.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# Communications architecture

The service combines messaging and voice-session coordination because both
depend on authenticated real-time connections, channel access, presence, and
the same client lifecycle. It does not transport media.

## Ownership

- MongoDB defines channel text history, channel counters, terminal channel/server
  deletion fences, and a metadata outbox, with versioned validators and indexes.
  Unicode and custom server emoji reactions use separate memberships; attachments
  remain deferred.
- The WebSocket protocol carries messaging commands and ephemeral WebRTC signaling.
- WebRTC carries audio, video, and screen media directly between clients.
- Servers owns channels, memberships, roles, and permission truth.
- Communications enforces an approved access decision before admitting a client
  to a text or voice channel.
- Notifications owns unread state and its HTTP snapshots. Communications relays
  only live invalidations to authorized sockets; it does not calculate unread state.

Authorization data must never be accepted from an untrusted client. The exact
contract with Servers must be defined before implementing channel admission. A
synchronous check is acceptable when the user needs an immediate join decision;
longer-lived state changes should be propagated through idempotent events.

## Realtime boundary

`SettingsSubscriptions` owns additive metadata scopes independently of navigation's
selected-server watch and unread visibility. It uses the same membership admission
provider, process-local revocation consumer and shared socket writer. Pending scope
generations fence asynchronous admission; ready precedes coalesced invalidations and
each delivery rechecks membership incarnation and lifecycle fences. The revocation
consumer probes its actual queue/consumer and retires settings socket baselines before
rebinding after loss. Servers remains the only metadata/authorization authority.
See the [settings protocol](settings-protocol.md), including the canonical sequence,
per-instance broadcast topology, safe poison handling and verification commands.

Navigation watches use the same authenticated Gateway `/ws` route and existing
per-instance revocation queues, independently of unread visibility. The
`NavigationWatches` coordinator authorizes current active membership through
Servers, including zero-role members, and forwards only server/revision hints.
Role permission replacement, assignment/removal, and deletion cause fresh HTTP
navigation reads on Web and Android. Both the server-wide role and member-mute
permission-event payloads are accepted; existing mute voice enforcement remains.
Admission ordering, membership-incarnation checks, bounded writes, cleanup and
reconnect behavior follow the
[canonical navigation contract](../../discordia-infra/docs/contracts/server-navigation-v1.md).
This adds no channel admission shortcut, unread policy, broker topology, setting,
or migration.

The strict Servers admission schema accepts an optional independent
`settings_version` for compatibility with the settings backend. Present values
must be canonical positive bigint strings; explicit null and other extra fields
remain invalid. Omission supports old Servers. Existing navigation watches still
use only `access_version`; settings subscriptions require the independent metadata
revision. Deploy compatible parsing before the additive Servers response.

The `/ws` endpoint handles realtime bidirectional channel messaging over WebSocket.
It defines standard command and event envelopes:
- Client commands: `subscribe` (channel subscription and optional `after` cursor), `send_message` (content and client UUID), `edit_message` (author's replacement text), and `delete_message` (redaction by `channel_id` and `message_id`). The authenticated user comes from Gateway handshake headers, never a command body.
- Server events: `connected`, `subscribed`, `message_ack`, `message_edit_ack`, `message_delete_ack`, `message_created`, `message_updated`, `message_deleted`, and structured `error` events. Mutation acknowledgements and fan-out carry the current persisted message state.

### Message mutation contract

Each message retains its ID, author, client message ID, channel, creation time, and
channel-local creation `sequence` through edits and deletion. `revision` starts at
zero and increases on each mutation; missing revisions on legacy rows read as zero.
`edited_at` and
`deleted_at` are optional; missing fields on pre-migration documents mean the
message is active and unedited. An edited message has nonempty `content` and an
`edited_at` date. A deleted message is a tombstone with `content: null` and a
`deleted_at` date; it keeps its row and sequence so recovery can advance past it
without displaying removed text. HTTP history filters tombstones from its pages.

The `message_updated` and `message_deleted` WebSocket events carry
`channel_id` and the full current message state. Their `message.sequence` is the
original creation position, not a new channel cursor. Live delivery validates and
forwards mutation events without advancing the creation cursor. Recovery emits a
`message_deleted` event for tombstones after `subscribe.after`; edits on earlier
sequences require the client to refresh current history and apply the highest
revision per message. An edit checks current view access with Servers on every
command, then MongoDB atomically requires the authenticated author and an active
message before changing only its text, edit time, and revision. The edit also
temporarily advances the stream's `last_message_at` inside the same MongoDB
transaction so a concurrent channel deletion fence conflicts with the edit.
It restores the timestamp before commit, preserving the creation time bound for
later sends. The temporary advance is at least one millisecond to avoid a no-op
guard. Concurrent edits by the same author resolve by commit order; clients
apply the highest revision when live events arrive out of order. A missing,
deleted, or foreign message gets the same `not_found` error. Transient write
conflicts retry a bounded number of times; exhaustion returns `edit_unavailable`
without an acknowledgement.

Delete checks current view access on every command and requires either the
stored author or a current Servers `manage_messages` decision
for that channel. The default standalone verifier never grants moderation, and
denied or unavailable decisions fail closed. MongoDB
redacts text and increments revision once inside a transaction that also writes
the stream document, forcing a conflict with a concurrent channel-deletion fence.
An authorized retry returns and republishes the same tombstone without changing
its revision or sequence. If the requester differs from the stored author, that
same transaction retains `deleted_by_user_id` and a stable `moderation_event_id`
on the tombstone and inserts one content-free moderation audit outbox row. An
author deletion retains neither field and creates no audit event. Clients apply
repeated mutation events idempotently by message ID and revision.

### Reconnect recovery

When a client reconnects after a brief disconnect, it supplies an optional `after` sequence cursor in the `subscribe` command. The connection is subscribed to channel events and retrieves any missed messages strictly after the cursor from MongoDB, emitting active messages as `message_created` and tombstones as `message_deleted` in chronological order. Mutations of messages at or before the cursor are reconciled through a fresh history read.
Communications sends `subscribed` only after authorization, durable recovery, and the live handoff finish. The client can then read its first HTTP history page without a gap between that page and live events. Failed subscriptions emit an error instead.

Durable message state belongs in MongoDB. WebRTC signaling is transient and
must not be stored as message history. Media must never pass through FastAPI,
MongoDB, RabbitMQ, or the API gateway.

### Realtime authentication and channel authorization

A WebSocket connection requires trusted identity forwarded by the API Gateway via the
`X-Discordia-User-Id` and `X-Discordia-Session-Id` headers during the HTTP handshake.
Missing or malformed identities are rejected with WebSocket close code `1008` (Policy
Violation) prior to accepting the connection.

Channel operations are verified via the `ChannelAccessVerifier` port:
- `can_view_channel(user_id, channel_id)`: gates `edit_message` and `delete_message` on every command. Read-only channel access still permits an author to correct or remove their own text.
- `resolve_view_admission(user_id, channel_id)`: gates `subscribe` and returns the owning
  server and access version from that same current Servers decision, so server-scoped
  enforcement can find the subscription and reconcile its local fence later.
- `can_send_message(user_id, channel_id)`: remains the boolean current-decision port.
- `resolve_send_admission(...)` and `resolve_voice_admission(...)`: gate sends and voice
  joins with a matching server, channel kind, and versioned current decision.
- `can_speak(user_id, channel_id, server_id)`: controls microphone capability independently of
  participation and signaling, and requires the matching voice channel and
  server so a decision for another resource cannot become a voice grant.
- `can_manage_messages(user_id, channel_id, server_id)`: asks Servers whether a current member may delete another author's message.

In integrated environments, `HttpServersChannelAccessVerifier` checks permissions against Servers at `POST /internal/v1/channel-access-decisions`. Standalone development uses `DefaultChannelAccessVerifier`.

### Live unread notification delivery

Notifications publishes committed unread invalidations and source checkpoints to
the durable topic exchange `discordia.notifications.unread`. Each Communications
process binds both exact v1 routing keys to its own exclusive, auto-delete queue
named `discordia.communications.unread.v1.<process-epoch-uuid>`. This is broadcast
fan-out: a shared competing queue could send a signal to a process that does not own
the affected socket. The process queue rejects publishes at 4,096 queued messages.

The authenticated `/ws` feed accepts notification subscribe, unsubscribe, receipt
ACK, and resync controls independently of chat channel subscriptions. A subscription
contains server scopes, at most 100 per request and 500 active per socket. Communications
uses only Gateway-injected user and session identity, then asks Servers for current
visibility. It checks channel activity against the current channel decision; read and
mark-all events are restricted to the authenticated recipient and current membership
incarnation. Membership events with an old incarnation are ignored. A channel fence
is considered only for channels that were in the socket's admitted visibility page.
Visibility pages are refreshed when Servers says access may have changed: a
`servers.permissions_changed.v1` notice rechecks that user's scopes in the server, and a
navigation notice rechecks every local scope of the server. Nothing is rechecked on an
interval while scopes are healthy. Refreshes are grouped by user and server, with at
most eight concurrent Servers requests per process. A timeout fails closed and marks
the scope degraded; it is not treated as confirmed access loss. Degraded scopes, and
only those, are retried every 30 seconds until Servers answers, because no event
announces that Servers is reachable again. Confirmed loss removes
the affected server scope. While a scope is degraded, ordinary invalidations for it
are suppressed until a fresh visibility page resolves the authorization barrier. A
current allowed page emits a new invalidation; confirmed loss revokes the scope, and
another timeout leaves it degraded.

The feed carries no unread count, unread channel list, or internal event revision. It
sends generic invalidations or recovery controls so Web and Android can read the existing
Notifications snapshot. The first `ready` follows current authorization and queue
binding and is sent before state controls, but it does not signal that a snapshot has
loaded. A receipt ACK advances only counters the client actually received; it does
not mean the snapshot sweep completed. Communications shares one socket write lock
with chat to keep frames from interleaving.

All notification feed replies, including `ready`, `error`, and `unsubscribed`, use a
four-second write deadline. If a socket stalls, Communications closes and removes it;
this bounds how long a reply can hold the feed admission lock and lets other sessions
continue after cleanup. A `caught_up=false` source checkpoint starts an all-scope
reconciliation. The first later caught-up checkpoint queues a final all-scope recovery
barrier, which waits behind any outstanding recovery receipt. Each recovery has its
own receipt ACK before later state controls resume; the client still keeps the relevant
scopes dirty until the authoritative snapshot sweep finishes.

```mermaid
flowchart LR
  notifications["Notifications<br/>committed invalidations and checkpoints"]
    --> exchange["RabbitMQ topic exchange<br/>discordia.notifications.unread"]
  exchange --> processQueue["Exclusive queue per Communications process"]
  processQueue --> consumer["Serial unread consumer"]
  consumer --> feed["Feed selects local socket recipients"]
  feed -->|current access decision| servers["Servers"]
  feed --> delivery["Bounded per-socket writer"]
  delivery --> ws["Authenticated Gateway /ws"]
  ws --> clients["Web and Android"]
  clients -->|authoritative snapshot GET| gateway["Gateway"]
  gateway --> notifications
```

Each socket coalesces at most 64 distinct pending server invalidations and has one
reserved recovery control. Overflow, source gaps, queue loss, and stale checkpoints
lead to bounded snapshot reconciliation rather than durable event replay. Source
heartbeats are forwarded every two seconds once a checkpoint has arrived; a source
checkpoint older than four seconds marks delivery unhealthy. Pending consumer
callbacks, queue backlog, and retry/failure state also make socket heartbeats unhealthy.
While a recovery frame awaits receipt ACK, later state changes coalesce by server
scope. Failure to write or ACK recovery within four seconds closes the socket so
reconnect performs a new authorized baseline.

Each consumer processes messages serially with prefetch one and up to five delivery
attempts (immediately, then after 250 ms, 1 s, 4 s, and 16 s). Terminal local poison
records only safe metadata in the durable queue
`discordia.communications.unread.v1.failed`, retained for seven days, and registers
recovery controls before ACKing or skipping the original message. It never stores the
event body in the failure queue. Notifications owns the publisher gate; keep
`NOTIFICATIONS_UNREAD_LIVE_ENABLED` disabled until the full service and client path
is ready for DIS-273. Disabling the gate stops new live publication while preserving
the authoritative HTTP snapshots. Communications introduces no new environment
variables or database migrations for this feed.

The fixed [v1 contract](https://github.com/discordia-is2/discordia-infra/blob/ae630383c8287a2204487adbb9fda75be6c3a359/docs/contracts/unread-notifications-v1.md)
defines the wire fields, complete recipient rules, recovery timelines, and bounds.
The [accepted ADR 0006](https://github.com/discordia-is2/discordia-infra/blob/ae630383c8287a2204487adbb9fda75be6c3a359/docs/adr/0006-live-unread-notifications.md)
records why the path reuses the authenticated socket and a dedicated exchange.

### Session socket and owner live events

A signed-in client opens one session socket on the same `/ws` route and sends
`gateway.identify.v1`. `GatewaySessions` (`modules/realtime/gateway_session.py`)
asks Servers for the user's server scopes, answers `gateway.ready.v1`, and from
then on relays `gateway.dispatch.v1` frames. The payload is built by the owning
service and forwarded unchanged; Communications decides only which local sockets
receive it. Server-wide audiences use the local scope registry, kept current from
`servers.membership_changed.v1`. Permission and channel audiences are decided by
Servers for the locally connected members at delivery time; if Servers cannot
answer, nobody receives the payload and those members get `gateway.resync.v1`.

`RabbitMQLiveEventConsumer` (`integrations/live_events.py`) binds one exclusive,
auto-delete queue per process, `discordia.communications.live.v1.<uuid>`, to the
three `*.live_dispatch.v1` keys and the membership key on `discordia.events`. It
is separate from the durable revocation queue so a malformed presentation event
cannot delay an eviction, and it always acknowledges: the owner's outbox is the
durable record.

There is no resume or replay. Every break ends in a client re-read: a failed or
slow write closes the socket (1011); regaining the broker after a loss closes all
session sockets (1012); an oversized, malformed or unknown-audience event becomes
a resync for every local socket; an event arriving while a socket is still
identifying becomes a resync right after its ready frame. The contract is
[realtime gateway v1](../../discordia-infra/docs/contracts/realtime-gateway-v1.md).
The existing navigation, settings and unread controls are unchanged.

### Notifications exact-sequence validation

Notifications first checks the user's channel access with Servers, then calls
`POST /internal/v1/channel-sequence-validations` using the shared internal
service credential in `X-Service-Authorization`. Communications accepts
canonical server/channel UUIDs and a positive decimal-string sequence within
the signed 64-bit range. It verifies that the stream belongs to the server and
has no deletion fence, then looks up the exact message by server, channel, and
sequence in one snapshot transaction on the primary. The high-water counter
alone is never sufficient. Responses contain only the decision and, on success,
the echoed identifiers and sequence; they never include message content.

The decision reflects the transaction snapshot. A later deletion fence may
commit before Notifications consumes a positive result, so this check is not a
lease against later deletion.

### Moderation report target validation

Servers owns moderation reports and current reporter/channel authorization. For a
new message report it calls the separately authenticated
`POST /internal/v1/message-report-target-decisions` boundary with only the exact
server, channel, and message IDs. The shared internal credential is checked before
body validation or database dependency resolution.

`MessageRepository` uses one primary snapshot transaction to reject a terminally
deleted server, a missing/mismatched/fenced channel, and a missing or tombstoned
server message. It projects only message ID, author ID, and creation time. Private
messages live in a separate collection and cannot match. The read does not reserve
the message or write any state; a later deletion does not invalidate a report
already committed by Servers. The maintained wire and rollout contract is
[`moderation-report-targets.md`](moderation-report-targets.md).

### Access loss and revocation enforcement

Active connections are registered in `ConnectionManager` by both `user_id` and
`session_id`:

- An asynchronous consumer (`RabbitMQRevocationConsumer`) listens to
  `servers.membership_changed.v1` (with `present: false`),
  `users.session_revoked.v1`, `servers.permissions_changed.v1`, and
  `servers.access_changed.v1`, and `servers.server_deleted.v1` events on the topic
  exchange `discordia.events`.
- A session revocation closes only sockets carrying that session. Membership loss
  closes that user's community transports, preserving private-only endpoints.
  Dispatching any community command marks a mixed socket before admission awaits;
  that sticky mark retains existing user-wide community eviction until disconnect.
- Each Communications instance owns a uniquely named durable revocation queue. This
  retains enforcement events while its consumer is temporarily offline and ensures
  every instance gets a copy; sharing one queue would load-balance events incorrectly.

`servers.permissions_changed.v1` is different from a session or membership
revocation. Communications validates its versioned envelope, then uses the affected
user and server only to select local voice participants for a fresh Servers query.
The event never grants access and is not persisted as mute state. Duplicates, delays,
and reordering merely cause another current participation and speak check. A
denied participation check removes only that voice participant with `voice_left: access_revoked` and
publishes the roster update; it keeps the authenticated WebSocket, readable text,
text subscriptions, watches, and unrelated server rooms. Text authorization remains
per `send_message` command, so unmute and PostgreSQL-driven expiry take effect on the
next decision even though natural expiry has no broker event.

#### Server suspension

Servers owns the suspension decision (DIS-229) and publishes
`servers.access_changed.v1` with a monotonic `access_version` and a `suspended` flag.
Communications applies the decision, never derives it:

- Suspension evicts every local text subscription and voice room whose owning server
  matches, sending a `server_suspended` error event per channel and a
  `voice_left: server_suspended` to voice participants before closing their shared
  WebSockets with policy code `1008`. Closing a global socket also cleans its other
  transient subscriptions; the client reconnects for unaffected servers. No durable
  data is fenced or purged, so message history is conserved and readable again after
  reactivation.
- Reconnection during suspension is denied by the current synchronous admission
  decision from Servers. Once the event reaches a process, its local suspension
  fence also rejects an admission that races with that event, even if that admission's
  earlier HTTP decision completed just before Servers changed state.
- A newer reactivation event removes that local fence. A strictly newer positive
  synchronous decision does the same, which heals stale event state after a process
  restart; an equal or older grant can never overtake a newer suspension. Clients
  still re-subscribe or rejoin normally, and Servers remains the authority.
- The per-server `access_version` fence in `ConnectionManager` makes duplicate and
  out-of-order deliveries idempotent within a process. The fence is deliberately
  in-memory: the durable instance queue reapplies unacknowledged events after a
  restart, while every new subscription or join still asks Servers for the current
  decision. Communications does not duplicate Servers state in MongoDB.
- Channel-to-server scope and `access_version` come from the admission decision itself.
  Channels admitted in standalone mode carry neither and therefore take no part in
  server-scoped eviction or version reconciliation.

#### Server deletion

Server deletion is terminal rather than an authorization invalidation. Each process
records the source event ID before awaiting cleanup, withdraws only that server's
text, notification, participant, and observer state, and emits `server_deleted` to
affected sockets. The socket and its resources for other servers remain active. New
admission checks the local fence and the MongoDB `server_streams` tombstone so a
restart cannot revive access while a delayed local revocation is being redelivered.

Local active connections are tracked by `ConnectionManager`. Multi-instance event
distribution is abstracted behind the `FanoutAdapter` protocol. Standalone execution
without broker settings uses `MemoryFanoutAdapter`; integrated execution uses a
`RabbitMQFanoutAdapter` with one exclusive, auto-delete queue per process and actively
subscribed channel. A direct exchange copies each persisted event to every process
that currently owns a recipient socket.

Fan-out messages are non-persistent and acknowledged before local socket writes.
RabbitMQ therefore does not become a second message history or retry an event into an
unrelated socket. MongoDB remains authoritative, message identifiers/sequences allow
deduplication, and `subscribe.after` repairs missed delivery after reconnect. A failed
publish preserves the persistence acknowledgement and returns
`delivery_unavailable`; readiness fails while the broker connection is unavailable.

Reconnect first binds the transient live queue, then snapshots MongoDB's durable
channel high-water sequence. Communications sends every persisted row through that
snapshot before releasing buffered live events above it. This history-to-live handoff
prevents an event committed during recovery from being missed, displayed before older
history, or displayed twice. A cursor ahead of durable history is rejected. A gap in
live sequence delivery stops that channel subscription and asks the client to recover
from its last cursor instead of silently skipping the missing event.
Peer audio/video media must never pass through FastAPI, MongoDB, RabbitMQ, or the API gateway.
Message attachment bytes use the separate authenticated HTTP storage boundary.

## Message reactions

`ReactionService` consumes current Servers authority; for a custom emoji add it also
asks Servers whether that emoji is available in the admitted server. `ReactionRepository`
owns membership/revision transactions, stores the custom emoji name captured at add
time, and reuses the channel/server deletion guards.
`HistoryRepository` reads personalized summaries together with messages in one
snapshot and also owns bounded recovery pages and their durable high-water reads.
The realtime reaction transport reuses committed ACK/fan-out ordering,
while `ConnectionManager` validates the new event without advancing creation cursors.
Message redaction removes memberships atomically; terminal scope cleanup verifies
all reaction batches are absent before issuing its receipt. Content revisions and
retained global metrics remain independent. The [reaction contract](message-reactions.md)
is canonical for wire examples, ordering, recovery, rollout and its sequence diagram.

## Server message search

The HTTP search transport composes `MessageSearchService` with the existing
Gateway identity and Servers visibility verifier. The application service owns
complete current admission and a final revalidation. `MongoMessageSearchReader`
accepts only that authorized channel scope, checks local terminal fences and
reads a bounded page in one primary snapshot. Cross-channel ordering uses creation
time and UUID rather than a channel-local sequence. No new service, broker event,
Gateway route, profile lookup or environment variable is introduced.

The [search v1 contract](message-search.md) is the maintained consumer authority
for literal matching, minimal results, continuation, authorization consistency,
residual query cost, index migration and verification. The fourth migration adds
only server/time/UUID and server/author/time/UUID indexes. Readiness checks their
query plans using runtime read privileges without listing indexes.

## Inter-service read resilience

Communications asks another service for a current decision before most commands,
so a slow or restarting dependency would otherwise stall every socket for a full
timeout. `app/integrations/resilience.py` owns one policy for those reads;
the HTTP adapters keep their request shape, response validation and fail-closed
translation and only hand the policy a callable that sends the request.

| Call | Adapter | Kind | Policy |
| --- | --- | --- | --- |
| Servers `POST /internal/v1/channel-access-decisions` (decision and visibility pages) | `HttpServersChannelAccessVerifier` | Read-only decision | Retry and Servers breaker |
| Servers `POST /internal/v1/server-navigation-access-decisions`, `server-metrics-access-decisions`, `custom-emoji-decisions` | `HttpServersChannelAccessVerifier` | Read-only decision | Retry and Servers breaker |
| Servers `POST /internal/v1/channel-mention-decisions` | `HttpChannelMentionDecisionsProvider` | Read-only decision | Retry and Servers breaker |
| Servers `GET /internal/v1/servers/{server_id}/forbidden-words` | `HttpForbiddenWordsProvider` | Idempotent read | Retry and Servers breaker |
| Servers `POST /internal/v1/user-server-scopes`, `server-audience-decisions` | `HttpLiveAudience` | Read-only decision | Retry and Servers breaker |
| Users `POST /internal/v1/account-existence`, `contact-decisions` | `HttpRecipientDirectory` | Read-only decision | Retry and Users breaker |
| Users `POST /internal/v1/activity-preferences` | `HttpActivityPreferences` | Read-only decision | Retry and Users breaker |
| Attachment storage upload and delete | `app/modules/attachments/storage.py` | Provider write | None; sent once |
| Datadog series submission | `app/integrations/datadog.py` | Provider write | None; its exporter loop is unchanged |

The decisions use `POST` only to carry a JSON body; the owning services change no
state when they answer, so repeating one is safe. Communications makes no
state-changing HTTP call to another Discordia service: what it reports to other
services travels as RabbitMQ events, and the transactional outbox that publishes
them has its own retry rules.

A failure is transient when it is a connection error, a timeout or an HTTP
502, 503 or 504. Everything else is the dependency's answer and is never retried:
a 4xx is a denial or a contract error, and a 500 will not improve by asking again.
Waits grow exponentially from `RESILIENCE_RETRY_BASE_DELAY_SECONDS` up to
`RESILIENCE_RETRY_MAX_DELAY_SECONDS`, each drawn from the upper half of its
ceiling so simultaneous callers do not retry in step. One read, with all its
attempts and waits, ends by `RESILIENCE_RETRY_BUDGET_SECONDS` (or by the
dependency's own timeout when that is longer). An enclosing caller deadline
cancels the read as before; the policy never catches that cancellation.

The composition root creates one `DependencyReads` per dependency, so all Servers
adapters share one breaker and the Users adapters share another:

```mermaid
stateDiagram-v2
  [*] --> Closed
  Closed --> Open: consecutive transient failures reach the threshold
  Open --> HalfOpen: open interval elapsed and a read arrives
  HalfOpen --> Closed: the single probe gets an answer
  HalfOpen --> Open: the probe fails
  Closed --> Closed: any answer resets the count
```

While a breaker is open, reads are rejected without a request. The rejection is
an `httpx` transport error, and exhausted retries surface the last transient
failure unchanged, so both follow the adapters' existing failure branch: boolean
admissions deny, and the typed paths raise `ChannelAccessUnavailable`,
`MentionsUnavailableError`, `MessageFilterUnavailable`, `LiveAudienceUnavailable`,
`PreferencesUnavailable` or `DirectError("unavailable")`. No state grants access.
An answer counts as breaker success even when it is a 4xx or a 500, because it
shows the dependency is reachable and responding quickly.

Breaker state lives in process memory. Each Communications instance detects an
outage and a recovery on its own, and a restart begins closed. Readiness does not
include it, as it never included Servers or Users: an unavailable Servers must not
take Communications out of rotation, because direct messages and private calls
depend on Users and not on Servers.
Transitions are logged at warning level with the dependency name; retries are
logged with the failure kind and attempt number, never a URL, header or body.

## Observability

Three modules in `app/core` implement the contract shared by the Discordia
backends; the README lists the settings and log members.

| Module | Responsibility |
| --- | --- |
| `logs.py` | One JSON formatter and handler on stdout for the root and Uvicorn loggers; applies `LOG_LEVEL` |
| `request_context.py` | The request-id context variable, the ASGI middleware, the outbound header, AMQP correlation binding, and the starter for shared tasks |
| `tracing.py` | OpenTelemetry setup, active only when `OTEL_EXPORTER_OTLP_ENDPOINT` is set |

`app/main.py` configures logging before it builds the application, so Uvicorn's
own startup lines are JSON too. `LOG_LEVEL` is therefore read by a small settings
class of its own; the rest of the configuration is still resolved in the lifespan.

```mermaid
sequenceDiagram
  participant K as Kong
  participant C as Communications
  participant S as Servers / Users
  participant B as RabbitMQ
  participant P as Another Communications process
  K->>C: request or WebSocket handshake, X-Request-ID
  Note over C: id bound to the context; every log line carries request_id
  C->>S: internal read, X-Request-ID (same on each retry)
  C->>B: live fan-out event, AMQP correlation_id
  B->>P: delivery
  Note over P: listener rebinds request_id from correlation_id
  C-->>K: response or handshake response, X-Request-ID
```

`RequestIdMiddleware` is the outermost application middleware, so requests the
Gateway or internal-credential checks reject are logged with their id and still
answer with the header. The id is a context variable: code awaited by the request
and tasks it starts for its own socket see it without any parameter. That
inheritance is wrong for tasks that outlive their creator. The per-channel,
per-user and per-room fan-out listeners are created by whichever connection
subscribes first and then serve every later one, so they are started with
`start_shared_task` in an empty context. Each event a RabbitMQ listener receives
then rebinds the listener to the publisher's `correlation_id`, or to none, which
is how a delivery on a second process is logged under the request that caused it.
The in-memory adapter used without a broker carries no id.

Durable-event consumers (revocation, deletion, unread, live dispatch) bind a
usable `correlation_id` for the duration of one handler call. Outbox publication
carries none: the worker runs outside any request, and persisting the id would
need a new field in the strictly validated `message_outbox` collection, hence a
migration. A received id is used only when it matches the accepted token shape;
anything else is ignored, because the value is logged and forwarded.

Tracing instruments the application in `create_app` and is shut down last in the
lifespan, from a worker thread because the final flush waits for the collector.
The provider is passed to each instrumentation instead of being installed as the
process-global provider. The log formatter reads the active span from the
OpenTelemetry context, which is why `trace_id` and `span_id` need no coupling
between the two modules. Shared listeners start without a parent span for the
same reason they start without a request id. A WebSocket connection is one span
for its whole life; operations inside it are child spans exported as they end,
before their parent. Per-frame receive and send spans are excluded.

The optional Datadog exporter (`app/integrations/datadog.py`) publishes business
gauges and is unrelated to logs and traces.

## Health and lifecycle

`/livez` checks only the process. `/readyz` checks the RabbitMQ fan-out connection,
the unread, revocation, and domain-event consumer bindings, and a writable replica-set
primary, required collection names and the expected
complete ordered migration history from `0001_message_storage` through
`0017_private_call_ring_events` within a
deadline. It additionally verifies the two search indexes through hinted query
plans, without auditing collection validators or unrelated indexes. An
optional configured replica-set name pins its identity; omitting the name permits
discovery, not standalone operation. The in-memory standalone adapter has no external
readiness dependency.

Readiness passively confirms that the local unread queue still exists and has an
active consumer. On queue loss or broker reconnection, readiness fails, participating
sockets close, and the consumer recreates its process queue before readiness returns.
Backlog and callback retry/failure state degrade socket heartbeats even when the
consumer remains bound. Readiness does not require a current Notifications publisher
checkpoint; the per-socket heartbeat reports source freshness and local delivery health.

The application owns one lazy lifespan client and closes it on shutdown. Each
readiness probe creates and closes a separate client with shorter timeout caps;
this isolates probe deadlines at the cost of extra connections. Future critical
pub/sub dependencies belong in readiness once implemented.
Only changes in readiness state or failure category are logged, naming the failed
MongoDB probe command and its numeric error code when available but never provider
messages or credentials;
the public endpoint retains its generic response.

## Transactional outbox publication

When a channel message is created, `MessageService` atomically writes a
`communications.message_created.v1` record with status `pending` into MongoDB's
`message_outbox` collection alongside the message document and stream counter. A
moderator deletion similarly writes its content-free
`communications.message_deleted_by_moderator.v1` intent with the tombstone. A new
direct message writes a content-free `communications.direct_message_created.v1`
push intent in its own transaction; that row has no server or channel ID, so no
community purge can match it (see [direct messages](direct-messages.md#push-notification-event)).

An asynchronous background worker (`OutboxProcessor`) runs continuously during the application lifespan:
- Atomically leases pending records (`find_one_and_update` on `available_at <= now()`) with an assigned `lease_id` to prevent duplicate concurrent processing across horizontal service instances.
- Formats each document into an `EventEnvelope` matching the `discordia-notifications` contract, encoding `sequence` as a decimal string to preserve precision across architectures and formatting timestamps as ISO-8601 with UTC `Z`.
- Publishes the payload to the durable topic exchange `discordia.events` with the exact persisted event type as its routing key.
- On successful publication, marks the record as `published`, unsets `lease_id`, timestamps `published_at`, and computes `purge_after` for eventual TTL collection cleanup.
- On transient failure, schedules bounded exponential retry backoff and increments
  `attempt_count`. Ordinary message-created events fail after the configured attempt
  limit. Deletion acknowledgements and moderator audit facts remain pending across
  that limit because losing them would make committed destructive actions
  unauditable. Mention and direct-message push events use mandatory routing and also
  stay pending, so a missing Notifications queue delays rather than drops them.
  Permanently malformed rows fail without retrying forever.

The processor no longer polls the outbox every second. `OutboxCommitListener`
(`app/db/outbox_wake.py`) is registered on the MongoDB client and watches the
driver's own commands: when a transaction that inserted into `message_outbox`
reports a successful `commitTransaction`, it sets the processor's wake event.
The signal therefore cannot run ahead of the commit, a read-only or aborted
transaction raises none, and no repository has to signal by hand. Only session
and transaction identifiers are tracked, never command documents.

The signal is in-process and only a hint. `OUTBOX_POLL_INTERVAL_SECONDS` now sets
a safety sweep (default 30 seconds) that recovers rows written by the other
instance, leases abandoned by a crash, and any missed signal; the processor also
wakes for the earliest retry it scheduled itself. Change streams were not used,
in line with [infra ADR 0005](../../discordia-infra/docs/adr/0005-local-multi-instance-channel-messaging-en.md).

### Moderator deletion audit boundary

```mermaid
flowchart LR
  command["Authenticated delete command"]
    --> decision["Current Servers manage_messages decision"]
  decision --> transaction["MongoDB transaction"]
  transaction --> tombstone["Content-free tombstone<br/>first moderator, time, event ID"]
  transaction --> outbox["Durable audit outbox intent"]
  outbox --> worker["Leased outbox publisher"]
  worker --> broker["RabbitMQ discordia.events"]
  broker --> servers["Servers idempotent audit consumer"]
```

The stored message author is the audit target; the authenticated requester is the
actor. The command body supplies neither identity. The event ID is generated once,
serves as both tombstone evidence and outbox `_id`, and survives command replay,
concurrent deletion attempts, broker failure, and process restart. Delivery is at
least once, so Servers owns consumer-side deduplication. The complete wire schema and
privacy restrictions are maintained in
[`moderation-audit-events.md`](moderation-audit-events.md).

## Channel deletion, stream fencing, and history purge

When `discordia-servers` deletes a channel, it publishes `servers.channel_deleted.v1` to `discordia.events`.
Communications uses a hybrid RabbitMQ topology:
- A shared durable work queue (`discordia.communications.events`) load-balances deletion work so only one process fences the stream and purges storage. Poison or conflicting messages route to `<queue>.failed`.
- Process-local revocation queues also bind the event to evict active WebSockets in memory and emit a `channel_deleted` error event.

`ChannelDeletionHandler` immediately sets a persistent fence (`deleted_at`, `deletion_event_id`) in `channel_streams` (creating a tombstone if no messages were ever sent), rejecting subsequent writes and replays with `ChannelStreamFencedError`. Owned messages and unleased `message_created` outbox events are deleted in bounded batches of 500 documents. Once empty, an atomic transaction transitions the stream tombstone with `history_purged_at` and enqueues a `communications.channel_history_deleted.v1` outbox acknowledgement. The outbox processor retries this acknowledgement indefinitely with bounded backoff, and duplicate requests safely rearm or reconstruct the acknowledgement from the stream tombstone.

## Server deletion, terminal fencing, and owned-data purge

`servers.server_deleted.v1` uses the same hybrid topology. Every process-local queue
withdraws active resources, while the shared `discordia.communications.events` queue
assigns persistent cleanup to one worker. Before every message create, edit, delete,
or channel fence transaction, Communications performs a real write to the owning
`server_streams` row. The terminal fence updates that same row, so concurrent work
commits first or receives a MongoDB write conflict and retries against deleted state.

```mermaid
sequenceDiagram
    participant Servers
    participant Broker as RabbitMQ
    participant Local as Every Communications instance
    participant Worker as One Communications worker
    participant Mongo as MongoDB
    Servers->>Broker: servers.server_deleted.v1 (stable id)
    Broker->>Local: per-instance durable revocation copy
    Local->>Mongo: persist/verify terminal server fence
    Local-->>Local: remove server text, notification, and voice state
    Broker->>Worker: shared durable work delivery
    Worker->>Mongo: persist/verify same fence
    loop batches of at most 500
        Worker->>Mongo: delete owned server rows
    end
    Worker->>Mongo: verify empty + record purge and outbox ACK atomically
    Worker->>Broker: communications.server_history_deleted.v1
```

The retained server tombstone contains the incoming deletion event ID, completion
time, and stable acknowledgement ID. Same-event redelivery resumes or republishes;
a different ID is a contract contradiction. The purge removes `messages`,
`channel_streams`, and obsolete `message_outbox` rows only. It never reaches another
service database, never restores state, and keeps the server fence after completion.

## Voice rooms

Voice shares authenticated sockets and revocation enforcement with text, while
`VoiceRooms` owns room admission, per-connection participant identities, current
`connect_voice` and `speak` checks, and transient presence/signaling. The internal `voice_participation` decision combines connect access with absence
of moderation mute for joining, signaling and retention; signaling reuses a
30-second signal grant and treats a Servers outage as unavailable rather than as
revocation (see the voice protocol). The separate speak
decision controls `can_speak`; denied role speech forces mute while retaining listeners. Its separate fan-out adapter uses
`voice.<channel-id>` routes so SDP/ICE cannot enter text history or sequence recovery.
No voice state or mute policy is written to MongoDB.

`voice_watch` / `voice_unwatch` extend the same room coordinator with independent
observer subscriptions. Servers `view_channels`, matching server and voice kind
authorize observation; `connect_voice` remains admission only. Current visibility
and socket identity are checked before every `voice_presence` delivery and during
maintenance. Complete per-channel rosters include final empty lists; names remain
owned by Users. Room bindings survive while either observers or participants remain.
Observers cannot send or receive peer signals. See
[ADR 0004](adr/0004-authorized-voice-observers-en.md) and the observer protocol section.

Each process announces its local participants. Snapshot discovery and timed
renewal converge remote rosters; expiry clears silent instances. This is eventual
presence, not a shared transactional roster. The clients close media when voice
admission ends. [ADR 0003](adr/0003-transient-voice-rooms-en.md) explains the decisions;
[the voice protocol](voice-protocol.md) defines commands, errors and lifecycle.

```mermaid
sequenceDiagram
    participant Client
    participant Rooms as VoiceRooms A
    participant Servers
    participant Broker as RabbitMQ
    participant Other as VoiceRooms B
    participant Peer as Other client
    Client->>Rooms: voice_join over authenticated /ws
    Rooms->>Servers: voice_participation + speak decisions
    Servers-->>Rooms: current admission
    Rooms-->>Client: voice_joined
    Rooms->>Broker: local presence + snapshot request
    Broker->>Other: discover remote peers
    Other->>Broker: local presence snapshot
    Broker->>Rooms: remote peers
    Rooms-->>Client: voice_participants
    Client->>Rooms: directed offer / answer / ICE
    Rooms->>Broker: authorized peer signal
    Broker->>Other: forward only to admitted target socket
    Client->>Rooms: voice_set_microphone: own muted + deafened
    Rooms->>Servers: current connect_voice decision
    Rooms->>Broker: full sequenced roster with muted + deafened
    Rooms-->>Client: voice_microphone_set (local acceptance)
    Broker->>Other: updated roster
    Other-->>Peer: voice_participants / authorized voice_presence
    Servers->>Broker: servers.permissions_changed.v1
    Broker->>Rooms: durable invalidation for local user/server
    Rooms->>Servers: requery voice_participation + speak
    alt participation is denied
        Rooms-->>Client: voice_left: access_revoked + roster update
    else participation is currently allowed
        Rooms-->>Rooms: retain participant and refresh can_speak
    end
```

### Own microphone declarations

`VoiceRooms` owns each participant's temporary `muted`/`deafened` pair, independently of
other tabs/devices. The authenticated socket can assign only its own current
participant after a fresh Servers `connect_voice` check; identity is rechecked
after permission and broker awaits. `voice_microphone_set` confirms local
acceptance after publishing, while the existing full process snapshots distribute
state to peers and authorized observers. Sequence fences and periodic discovery
remain the ordering and recovery mechanism. Reconnect creates a new participant
with the state supplied by its new join. No MongoDB write or session change occurs.
The flag reports client intent; audio track control stays in Web/Android.
See [ADR 0005](adr/0005-own-microphone-state-en.md) and the
[wire contract](voice-protocol.md#own-microphone-state), including coordinated
replacement/rollback of the two backend instances.

The [voice listening contract](../../discordia-infra/docs/contracts/voice-listening-v1.md) defines listen-only capability, current moderation enforcement and coordinated rollout.

## Global sent-message metrics

Staff reads `GET /api/v1/messages/admin/metrics?start_date=YYYY-MM-DD&end_date=YYYY-MM-DD`
through Gateway. The service authorizes canonical staff identity independently of
channel permissions. New messages increment an identifier-free UTC-day counter in
the same transaction as their message and outbox row. Replays, failed transactions,
edits, redactions and channel/server history purges cannot inflate or remove counts.

Drain older writers, reconcile Infra's scoped runtime role, and apply
`0005_global_message_metrics` before starting this image. Runtime needs find/insert/
update on `usage_metric_days` and find-only on `usage_metrics_state`; it never needs
remove, schema or coverage-write privileges. The migration adds strict collections
with built-in unique date `_id` indexes, plus a stored coverage boundary. Readiness
requires them and the new migration history. No historical message backfill is inferred.

Optional backend-only `DATADOG_SITE` / `DATADOG_API_KEY` enable five-minute daily
aggregate export; provider failure does not gate messaging, reads or readiness.
The [shared contract](../../discordia-infra/docs/contracts/global-metrics-v1.md) and
[Datadog guide](../../discordia-infra/docs/observability/datadog.md) define periods,
coverage, provider setup and integrated Gateway acceptance.

For local development, Infra's optional `datadog-local` profile selects the fixed
HTTP emulator using `DATADOG_LOCAL_EMULATOR_ENABLED`. Every environment other than
`development` rejects that switch, including when intake is disabled. Local exports
reconcile real owner data every five seconds; production keeps 300 seconds. The
emulator caches aggregates only and owns no domain persistence or migration.

## Server-scoped metrics

The [server metrics contract](../../discordia-infra/docs/contracts/server-metrics-v1.md)
is the canonical boundary and flow. Servers owns immutable first-join history and
current owner/administrator authority. Communications owns daily activity and
transactional message counts. Its activity observations use the existing terminal
fence; scoped purges preserve global aggregate retention. Clients combine the two
protected reads through Gateway without a new aggregation service.

Backoffice investigation dossiers read the same counters through
`/api/v1/messages/admin/servers/{server_id}/metrics`. That route authorizes the
Gateway-confirmed global staff flag instead of a Servers administration decision,
because investigators are usually not members. The counters stay content-free, and
an unknown server reads as zero activity; existence remains a Servers answer.

## Current channel authority on open connections

`ConnectionManager` uses the existing `ChannelAccessVerifier` for each protected
live text delivery, including buffered replay handoff. Confirmed denial removes
only that channel subscription. An unavailable provider also stops the subscription
and reports safe delivery loss so a later sequence cannot silently skip content.
The manager checks identity and the exact subscription again after HTTP awaits;
a late positive result cannot revive logout or a replacement subscription.

The existing per-instance permission consumer rechecks the server's local text
subscriptions, voice participants and observers before refreshing navigation watches.
The event contains no grant result; stale or repeated notices query current state
and never auto-rejoin resources. Login sessions and unrelated channels stay usable.
Voice still carries signaling only; peer media remains client-owned.
The Servers [contract](../../discordia-servers/docs/contracts/channel-role-overrides-v1.md)
and [ADR](../../discordia-servers/docs/adr/0011-channel-role-overrides-en.md) own the
channel policy, transaction and unchanged event boundary. No new schema or runtime
setting is needed in Communications.

## Private conversations

`DirectService` owns participant and author policy through `DirectStore` and consumes
Users-owned recipient-existence and directed-contact decisions. Every non-replay send
rechecks the contact decision, including established conversations; denied or
unavailable decisions fail closed without changing durable history. `DirectRepository` owns pair/attempt
uniqueness, primary snapshot/majority transactions, bounded retries, durable
creation sequences, author mutation revisions and global send counts. Private
collections have no server/channel identifiers and remain outside community purges.
`DirectMessaging` adds identity-derived personal subscriptions to the existing
`ConnectionManager` lifecycle and serialized socket writer. It uses the existing
fan-out adapter in the separate `dm.user` namespace; HTTP snapshot pages provide
finite recovery after live admission. The [DM contract](direct-messages.md) is
canonical for commands, ordering, privacy, failure behavior, rollout and verification.

## Private calls

`PrivateCalls` owns the two-party lifecycle using DM membership and Users' current
directed-contact decision. `CallRepository` stores control metadata in one document;
partial participant uniqueness and conditional revisions settle races across instances.
`PrivateCallSockets` owns temporary endpoint IDs, personal listeners, lease renewal
and state reconciliation through the existing connection-manager lifecycle.

```mermaid
sequenceDiagram
    participant Ana
    participant A as Communications A via Gateway
    participant Users
    participant Mongo as MongoDB
    participant Bus as RabbitMQ
    participant B as Communications B via Gateway
    participant Bruno
    Ana->>A: Start from existing DM
    A->>Users: Current caller-to-recipient contact decision
    A->>Mongo: Reserve both users in one ringing document
    A->>Bus: State hint on each participant's personal route
    Bus->>B: Recipient hint
    B->>Mongo: Read authorized current state
    B->>Bruno: Incoming call
    Bruno->>B: Accept from one endpoint
    B->>Users: Recheck original contact direction
    B->>Mongo: Conditional ringing-to-active transition
    B->>Bus: State hint to both participants
    Ana->>A: Offer for selected peer
    A->>Bus: Transient authorized signal
    Bus->>B: Directed signal
    B->>Bruno: Deliver only to selected endpoint
    Ana-->>Bruno: WebRTC media outside the backend
```

The broker distributes hints; it does not arbitrate acceptance or retain call
history. Five-second state reads repair lost hints. Independent endpoint leases
expire a crashed process's participation; logout/disconnect use the existing
socket cleanup. Calls do not use Servers' room permissions or community purge
scopes. The [wire contract](private-calls.md) and [ADR](adr/0006-private-call-coordination-en.md)
define device ownership, races, retention and client-media limitations.

## Channel mentions

Channel messaging supports user (`<@UUID>`), role (`<@&UUID>`), and `@everyone` mentions (DIS-367).

### Mention lifecycle

1. **Token extraction & deduplication:**
   During message handling (`_save_filtered_message`), `extract_mention_targets` parses the message
   text using regular expressions for `<@UUID>`, `<@&UUID>`, and lowercase `@everyone` bounded as an
   independent word (excluding email addresses such as `user@everyone.com` and double `@@everyone`).
   Targets are deduplicated by `(kind, target_id)` in order of appearance. If a message contains
   more than 20 distinct targets, the command fails validation immediately with `validation_error`.
   Tokens that do not match canonical UUID syntax remain plain text.

2. **Servers mention authority:**
   When distinct targets exist, Communications calls Servers' `POST /internal/v1/channel-mention-decisions`
   via `HttpChannelMentionDecisionsProvider` using the caller's session identity, server ID, and channel ID.
   The provider checks:
   - Status 200: all requested targets must receive a decision (`allowed` or `plain_text`), and the
     resolved audience must contain at most 1,000 distinct UUIDs.
   - Status 404 with `{"allowed": false}`: author lacks permission; rejected with `forbidden`.
   - Timeout or transient error: raises `MentionsUnavailableError`, which emits a WebSocket
     `mentions_unavailable` event carrying `channel_id` and `client_message_id`. The socket remains open
     and the client may retry with the same ID.
   - Idempotent retries (`find_send_retry`): confirmed retries bypass mention resolution.

3. **Atomic persistence & outbox publication:**
   Inside `_execute_send_transaction`:
   - Message document stores `mentions: [{kind, target_id}]` for all `allowed` targets (`target_id` is
     `null` for `everyone`).
   - Standard `communications.message_created.v1` outbox row is staged for general activity.
   - When `recipients: [{user_id, membership_id}]` is non-empty, an additional outbox row with event type
     `communications.message_mentions_created.v1` is staged for the `discordia.events` topic exchange.
     Its payload contains only metadata: `server_id`, `channel_id`, `message_id`, `sequence` as a
     decimal string, and `recipients: [{user_id, membership_id}]`. An approved mention with an empty audience creates no
     mention outbox row.
   - If the outbox write fails, the entire transaction rolls back cleanly.
   - The outbox worker publishes mention events with mandatory routing, requiring the durable queue
     binding of Notifications (DIS-368) on `discordia.events`. If emitted before the binding exists,
     the unroutable return keeps the event in `pending`.
   - Mentions events are registered in `DURABLE_RETRY_EVENT_TYPES`; broker outages or unroutable
     conditions back off without transitioning to `failed`, resuming automatically once the broker
     and queue binding are available.

4. **Mutations and tombstone redaction:**
   - **Edits:** Message edits never query Servers. `intersect_mentions` computes the intersection between
     the message's previously approved mentions and the tokens present in the updated text. Any newly added
     or reintroduced tokens remain plain text.
   - **Deletions:** Message deletion tombstones redact mentions to `[]`.
   - **Historical documents:** Documents without a `mentions` field return `[]`.

## Effective presence

Presence uses the existing authenticated socket independently of channel and DM
subscriptions. The coordinator serializes a socket's renewal, observations and
cleanup; each successful heartbeat maintains one shared MongoDB lease. Server time
sets expiry and activity boundaries, while the TTL index only reclaims old rows.
Users' private preference is read in bounded batches before visible state is sent.
Invisible masks all live activity; a Users or MongoDB failure invalidates an existing
baseline instead of assuming automatic preference.

Each instance receives durable preference change hints and uses transient
`presence.user` fan-out for lease invalidations. Both are hints: a five-second
reconciliation rereads the authorities after loss, expiry, or a crashed process.
At most 128 users per instance have transient hint listeners; observations beyond
that limit continue to receive updates through reconciliation without allocating
additional broker channels or queues.
The socket writer has a four-second deadline, and session revocation removes only the
affected socket's lease. The public frame contract is maintained in
[Infra](../../discordia-infra/docs/contracts/presence-v1.md).


## Private message attachments

`AttachmentService` applies existing Servers/Users send policy without creating
empty conversations, while `AttachmentRepository` owns immutable reservations and
conditional lifecycle transitions. Existing message repositories associate files in
the message transaction and stage cleanup during redaction; fenced purges retire
attachment references before removing history. `AttachmentCleanup` resolves uncertain
uploads and deletes bytes with shared MongoDB leases. The small storage port has
local private-origin and authenticated Cloudinary adapters. No file bytes enter
MongoDB, RabbitMQ or the Communications filesystem. HTTP responses proxy authorized
originals with no-store rather than exposing signed provider URLs. See the maintained
[attachment contract](message-attachments.md) for wire shapes, races, operational
limits, provider requirements and the `0014_message_attachments` rollout.
