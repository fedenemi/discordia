# Channel message reactions

Communications owns reaction memberships for standard Unicode emojis and for a
server's custom emojis, their current counts and delivery. Servers remains the
current channel-access authority and the custom emoji catalog. The existing
Gateway `/ws` route carries commands and transient channel events; no new route,
broker exchange, service or notification event is introduced. Web and Android
consume this contract. DMs are excluded.

## Commands and authority

Send either desired state, never a backend toggle:

```json
{
  "type": "add_reaction",
  "request_id": "<uuid>",
  "channel_id": "<uuid>",
  "message_id": "<uuid>",
  "emoji": {"kind": "unicode", "value": "👍"}
}
```

A custom server emoji is referenced only by its Servers UUID:

```json
{"kind": "custom", "id": "<emoji-uuid>"}
```

Command emoji objects are strict: a custom reference with `name`, `value` or any
other field is `invalid_format`. `remove_reaction` has the same fields. Extra
fields, including `user_id`, are rejected. The actor comes exclusively from the authenticated Gateway handshake.
Adding requires a current Servers `add_reactions` decision. Removing requires
current `view_channels`, allowing an existing reaction to be removed after loss
of the add grant. Both decisions must identify an active text channel and its
server. Missing provider authority fails closed, including standalone fallback.
Servers decides membership, visibility, channel overrides and owner/admin policy;
Communications neither infers grants from `send_messages` nor stores permissions.
The Servers decision is a query snapshot, not a cross-database authorization lease.
Before persistence, its access version is reconciled with the existing process
suspension fence, as for send_message. A suspension observed while awaiting Servers
wins over equal/older grants; only a strictly newer grant can clear that fence.
A blocked command returns correlated `server_suspended` without writing or publishing.

### Custom server emojis

Adding a custom reaction runs these decisions in order:

1. The current Servers `add_reactions` channel decision, as for Unicode. It yields
   the channel's server and access version.
2. `POST /internal/v1/custom-emoji-decisions` with `{"server_id", "emoji_id"}`,
   using the existing Servers base URL, internal credential header, timeout and
   lifespan client. It answers emoji availability only, never actor authority.
3. The local suspension fence, immediately before persistence, so a suspension
   observed while either Servers request was in flight still blocks the write.

A `404` (emoji missing, deleted, from another server, or the server suspended or
deleted) returns `not_found` without writing. Any other status, transport failure
or a `200` that does not echo the requested `emoji_id` with a valid name fails
closed as `reaction_unavailable`. The canonical name from Servers is stored with
the membership; clients never supply it.

Removing a custom reaction requires only the current `view_channels` decision and
never asks Servers about the emoji, so a reaction remains removable after its emoji
is deleted. The result takes the name stored with a remaining membership of that
emoji on the message. When no membership of that emoji remains on the message
(for example, a repeated remove of the last one), there is nothing to name and the
command returns `not_found` rather than a zero-count ACK; clients treat that as
already absent. Unicode removal keeps the zero-count ACK.

Emoji names match `^[A-Za-z0-9_]{2,32}$`, are immutable in Servers and are
display data only: clients key custom reactions by `kind` and `id`.
Deleting an emoji in Servers does not modify stored reactions, counts, history or
message text; Communications receives no deletion event. Message text may contain
`<:name:uuid>` tokens, which clients render; Communications stores them as plain
text and does not validate them. Mention extraction ignores them, while the
forbidden-word filter still sees their visible name and ID as ordinary text.

### Unicode emojis

Emoji values must be complete sequences from the Unicode Emoji 17.0
data supplied by the pinned `emoji==2.15.0` Python dependency. Supported
presentation variants normalize to the fully-qualified
spelling. Skin tones, flags and ZWJ compositions remain distinct identities.
Components alone, arbitrary text and multiple emojis are invalid. Validation uses the dependency's local data without runtime downloads.
Dependency upgrades must review accepted identities and canonical spellings before
changing the pin, because these spellings identify persisted reaction memberships.

## Persistence and lifecycle

`message_reactions` stores server, channel, message, user, canonical `emoji_key`
and creation time. Unicode keys are the canonical spelling; custom keys are
`custom:<lowercase-uuid>` and additionally store `emoji_name`. A unique `(message_id, user_id, emoji_key)` index prevents
membership duplicates. Channel/server indexes support bounded cleanup. Message
rows gain only optional `reactions_revision`, interpreted as zero when absent;
content `revision` and original creation `sequence` retain their meanings.

Adding an existing membership or removing an absent membership succeeds without
incrementing the revision. Every actual change increments it once. Membership,
revision and result count share one primary snapshot/majority transaction. Real
writes to both channel and server stream guards serialize against terminal
purges. Retries are bounded to five attempts within eight seconds. Concurrent
operations resolve by commit order, including opposite states from different
sessions. No historical request ledger or exactly-once delivery is promised.

Message deletion removes memberships in the same redaction transaction, retaining
the original tombstone. Terminal channel/server cleanup drains reactions in
batches of at most 500 and verifies their absence before staging the cleanup
receipt. Existing global aggregate-retention rules are unchanged.

## Confirmation and fan-out

After commit, `message_reaction_ack` echoes `request_id` and these state fields:

```json
{
  "channel_id": "<uuid>",
  "message_id": "<uuid>",
  "sequence": 42,
  "emoji": {"kind": "unicode", "value": "👍"},
  "count": 4,
  "user_id": "<actor-uuid>",
  "reacted_by_user": true,
  "reactions_revision": 7
}
```

For a custom emoji, `emoji` is `{"kind": "custom", "id": "<emoji-uuid>", "name": "party_cat"}`.
`message_reaction_updated` broadcasts the same state fields with its event type,
without `request_id` or personalized `reacted_by_me`. The count is absolute,
including zero on removal of the final membership. Current recipient access is
revalidated before delivery. Reaction events never advance the message-creation
cursor. Existing clients ignore the additive event type.

Errors use the existing `error` envelope with a safe message and codes
`invalid_format`, `forbidden`, `not_found` or `reaction_unavailable`; a valid
request UUID is echoed even when other input is invalid. Missing, deleted and
wrong-channel messages remain indistinguishable, and an unavailable custom emoji
uses the same `not_found` code. A failed post-commit publish
reports `delivery_unavailable` after the durable ACK, with the same request UUID.
A disconnected sender does not suppress publication. A retry of the same desired
state re-reads and republishes current state, even when no write is needed.
A process crash after commit and before publish is repaired through history;
there is no durable reaction-publication outbox.

Clients must serialize commands for their same message/emoji membership and
resolve an uncertain retry before issuing the opposite state. ACK means stored;
a later delivery error does not mean the reaction was rolled back.

## History, ordering and recovery

The existing history page keeps `items`, `has_more` and `next_cursor`. Each active
message retains all prior fields and additionally contains:

```json
{
  "reactions_revision": 7,
  "reactions": [
    {"emoji": {"kind": "unicode", "value": "👍"}, "count": 4, "reacted_by_me": true},
    {
      "emoji": {"kind": "custom", "id": "<emoji-uuid>", "name": "party_cat"},
      "count": 1,
      "reacted_by_me": false
    }
  ]
}
```

Custom names come from the stored memberships, not a live Servers lookup.

The authenticated HTTP user supplies own-presence identity. One snapshot reads
the page and one aggregation for all returned IDs; there is no per-message
reaction query. Empty summaries are `[]`; zero-count entries are omitted.
Personalized history responses use `Cache-Control: no-store`. Neither shared
message results nor broker events contain personalized summaries. Search keeps
its existing minimal result contract. Adding fields preserves old client reads.

For live state, keep the latest revision separately for each message/emoji count
and for each message/user/emoji presence. An event from another actor cannot
advance the revision used to decide own presence. Ignore duplicate/older state
for each key. A history snapshot establishes a baseline for all its summaries,
including absent emojis; preserve newer buffered events when merging it.
After a message tombstone, discard reaction events regardless of their revision.

Wait for `subscribed`, then refresh every retained history page on reconnection.
The `after` cursor recovers message creations and cannot replay reaction changes
on older messages. The same refresh repairs transient event loss.

```mermaid
sequenceDiagram
    participant Client as Web / Android
    participant Communications
    participant Servers
    participant MongoDB
    participant Broker as Existing channel fan-out
    Client->>Communications: Gateway /ws desired reaction state
    Communications->>Servers: current add or view decision
    Communications->>Servers: custom emoji availability (custom add only)
    Communications->>MongoDB: guards + membership + revision transaction
    MongoDB-->>Communications: committed absolute state
    Communications-->>Client: correlated ACK
    Communications->>Broker: reaction updated
    Broker->>Communications: each subscribed process
    Communications->>Servers: current recipient access
    Communications-->>Client: absolute reaction state
    Client->>Communications: HTTP history after subscribed / reconnect
    Communications->>MongoDB: page + summaries in one snapshot
    Communications-->>Client: personalized authoritative history
```

## Migration and rollout

Apply one new migration, `0008_message_reactions`, after `0007_moderator_deletion_audit`.
It creates the collection, validator and three indexes and widens the message
validator while preserving moderator audit fields and without rewriting existing rows. Readiness requires all eight recorded
versions, the collection and usable indexes, including the unique membership key.
Runtime index checks use existing find privileges rather than listIndexes.

Infra's MongoDB bootstrap grants CRUD only on `message_reactions` and recognizes
the exact previous role, retaining restricted global metric permissions. Stop both
old Communications instances, reconcile the runtime role, execute exactly one
migration job, then start both compatible images and verify readiness. Old images
reject unknown migration history: after migration use forward repair, preserving
history and data. Run bootstrap before migration/new API startup in each environment.
No environment variables are added. The runtime adds the pinned `emoji==2.15.0`
dependency through `pyproject.toml` and `uv.lock`; rebuild and deploy the
Communications image so the dependency is installed. Replacing the bundled
catalog adds no migration beyond `0008_message_reactions` described above.
Do not assign the Servers reaction grant to existing App clients before DIS-322's
permission-parser compatibility is deployed. Enabling reaction UI also requires
its new wire contract.

Custom emoji reactions add `0016_custom_emoji_reactions`, which widens only the
`message_reactions` validator (custom keys require `emoji_name`; Unicode keys forbid
it). It rewrites no data, changes no index or runtime privilege and adds no
environment variable. Readiness then requires all fourteen recorded versions. Deploy
Servers with the custom emoji decision endpoint first; an older Servers answers that
path with `404`, so custom adds return `not_found` until it is upgraded. Clients must
accept the custom `emoji` shape before custom reactions are enabled in a server.

## Verification

Run documented Ruff, coverage and runtime-image checks. For real dependencies:

```sh
TEST_DATABASE_ENV_FILE=../discordia-infra/.env.test RUN_MONGODB_INTEGRATION_TESTS=1 RUN_RABBITMQ_INTEGRATION_TESTS=1 .venv/bin/pytest tests/integration
bash tests/integration/assert-reactions-flow.sh
```

The runner creates private test storage and accounts, authenticates through real
Users/Gateway, checks two distinct RabbitMQ process bindings, and exercises
add/replay, two actors, removal after grant loss, denial, personalized history,
reconnection and message deletion. It removes only its disposable Compose project.
It does not test Web/Android UI. Infra's bootstrap reconciliation can also be
verified with `node scripts/assert-reactions-bootstrap.cjs` from Infra.
