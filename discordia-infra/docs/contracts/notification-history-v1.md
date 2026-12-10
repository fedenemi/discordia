# Recent notification history v1

The Web/Android notification center combines two authorized creation-metadata reads through
Gateway. Notifications owns recent mention facts in PostgreSQL; Communications owns received
private-message facts in MongoDB. App Shared merges their pages. Gateway routes and authenticates;
it does not aggregate responses. No message text, private retry digest, push provider, new event or
cross-service database access is added.

## Scope and owner reads

Recent means the last **30 days**, newest first. This history is independent of unread indicators,
personal mutes and all/mentions/none alert modes. Opening the center changes none of those states.
Following a row opens its conversation through the existing current-authorization owner; it does
not grant access or claim that a source message still exists.

| Owner | Authenticated GET through Gateway | Metadata per item |
| --- | --- | --- |
| Notifications | `/api/v1/notifications/history?limit=25&cursor=<UUID>` | `id` (message ID), `server_id`, `channel_id`, `sequence`, `created_at` |
| Communications | `/api/v1/messages/direct-conversations/recent-activity?limit=25&cursor=<UUID>` | `id` (message ID), `conversation_id`, `author_id`, `sequence`, `created_at` |

Both return `{items, next_cursor, lookback_days: 30}`; `next_cursor` is a canonical UUID or null.
Limits default to 25 and allow 1–50. UUIDs are canonical lowercase strings, sequences positive
signed-64-bit decimal strings, and times UTC ISO8601. No caller identity is accepted from request
fields: Gateway supplies the current authenticated identity. Responses use `Cache-Control:no-store`,
including controlled errors. Outsiders cannot use another recipient's cursor.

Example mention page:

```json
{
  "items": [{
    "id": "10000000-0000-4000-8000-000000000001",
    "server_id": "10000000-0000-4000-8000-000000000002",
    "channel_id": "10000000-0000-4000-8000-000000000003",
    "sequence": "9007199254740993",
    "created_at": "2026-11-10T12:00:00Z"
  }],
  "next_cursor": null,
  "lookback_days": 30
}
```

Each owner orders by immutable creation time descending, then message UUID descending. Cursor
lookup is bound to the same user and recent window. Unknown, foreign, reclaimed and out-of-window
cursors receive neutral 422; the client can refresh from the beginning. Newer arrivals do not extend an older
cursor walk. The two owners do not offer a shared distributed snapshot, and delayed mention intake
can become visible on a later refresh.

Notifications rejects malformed limit/cursor syntax with 400, missing/malformed trusted identity
with 401, and uncertain upstream/projection reads with sanitized 503. It uses the existing
`CHANNEL_UNREAD_ENABLED` gate. Communications preserves its current401/422/503 conventions and
recipient-only policy. A block does not remove already committed private history. Tombstones may
appear as metadata but never expose deleted text.

## Mention intake, authorization and lifecycle

The existing membership-aware `communications.message_mentions_created.v1` envelope supplies stable
event ID/time, message/server/channel IDs, sequence and source user/membership pairs. The same
Notifications transaction validates the entire audience, inserts recent creation facts and updates
pending high-waters/invalidations. Already-read and lower high-waters still belong in history;
they do not create new pending indications. Stored exact replays do not extend expiry; contradictory
immutable user/message identities roll back. Existing projection-lag retries and terminal fences
remain authoritative.

V7 stores only content-free mention metadata. It cannot reconstruct past per-message audiences
from coalesced high-waters; no retrospective backfill is invented. History therefore covers source
facts observed by this compatible intake, whereas Communications can read already-retained recent
DM metadata. Individual edits/deletions do not retract a creation fact; conversation reads expose
the current message or tombstone.

Candidate reads limit the indexed raw user/time page to limit+1 before evaluating local eligibility;
retired/expired rows therefore cannot turn a small page into a full-history scan. Local eligibility
flags remain internal, and locally denied candidates do not trigger remote calls. Notifications asks Servers for current complete text
visibility once per represented server, sharing a four-second overall authorization deadline across
those calls. External I/O occurs outside local transactions. A final local statement requires the
exact active membership and live channel/server again. Denied, hidden or retired scopes are filtered;
uncertainty returns 503. These separate authority/local snapshots are not a distributed transaction.
A filtered page may be empty with a continuation based on its last scanned candidate; that is not
evidence of globally empty history.

Membership departure/replacement hides old facts immediately through the active-incarnation fence;
physical retention cleanup is bounded rather than adding an unbounded departure DELETE. Expiry is
derived from the earlier of source/receipt time plus 30 days, and source-future facts are not returned.
A scheduled pass removes at most 100 expired leaf rows. Channel/server deletion purges at most 100
history rows per batch before activity/membership removal and completion acknowledgement. The
server-leading channel index supports both cleanup scopes; user/time and expiry indexes support
pages and retention. Runtime receives CRUD only, not schema or truncate privileges.

## Client pagination and privacy

```mermaid
sequenceDiagram
    participant V as Web / Android center
    participant A as App Shared
    participant G as Gateway
    participant N as Notifications
    participant S as Servers
    participant C as Communications
    V->>A: Open or refresh
    par Mention metadata
        A->>G: GET notification history
        G->>N: Trusted current identity
        N->>S: Current visible scopes, outside DB transaction
        N-->>G: Locally refenced mention page
        G-->>A: Authorized metadata
    and Received private metadata
        A->>G: GET recent private activity
        G->>C: Trusted current identity
        C-->>G: Indexed recipient-only metadata page
        G-->>A: Authorized metadata
    end
    A-->>V: Chronological bounded window or explicit error / empty state
    V->>A: Open row
    Note over A,C: Existing channel / DM owner reauthorizes the conversation
```

Shared keeps independent source buffers and cursors and emits replacement windows of at most 25
rows. An exhausted source is refilled before an older head from the other source is emitted.
At most 3 fetches per source/action bound empty filtered-page work; continuation remains available
when that budget ends. UTC fractional normalization preserves PostgreSQL microseconds when merged
with MongoDB millisecond timestamps. Equal instants use kind, then descending UUID as deterministic
tie breakers.

Any source failure is an error, never a false empty result. Cursor state is copied and committed
only after a complete successful window read. A terminal empty continuation keeps the last nonempty
window visible. Refresh starts over. Each view/login owns only finite in-memory state; logout,
replacement, route teardown and backgrounding retire requests/cursors. Token renewal preserves
the same login. No private metadata is written to local/native storage or DM URLs. HTTP bodies and
payloads are not logged. The client bounds complete owner reads to 8 seconds and 512 KiB each.

## Deployment and verification

- New migrations: Notifications exactly 1 (`V7__notification_history.sql`); Communications exactly 1
  (`0013_notification_history`); App 0; Infra 0. Apply all prerequisite migrations first.
- New environment variables: None. New dependencies: None. Existing Gateway, Servers and internal
  authentication configuration keeps its meaning.
- V7 readiness requires its revision, table and three indexes. Deploy V7-aware intake/cleanup before
  exposing the center; retain that cleanup owner on rollback because older workers cannot truthfully
  acknowledge a purge while history rows remain.
- Communications 0013 adds only the recipient/time/UUID index to existing private data. Readiness
  requires ordered migration history and the exact usable index. Drain older processes before
  migrating/replacing both instances: old exact-history readiness rejects the additional version.
  Keep recorded migrations/indexes and repair forward; no new runtime collection privilege is needed.
- Deploy compatible owner APIs before App. Older clients are unaffected; a new client with an
  incompatible/unavailable owner shows an error rather than claiming no recent activity.
- Verify real PostgreSQL/RabbitMQ intake, read/retirement/expiry and bounded deletion; isolated MongoDB
  recipient/cursor/index behavior; actual Gateway metadata privacy; Shared ordering/session behavior;
  both platform presentation/builds and browser layout. Installed Android/background-device and
  full multi-service UI acceptance remain separate from tests and bundle exports.

No production deployment or shared database migration is implied by a code merge. OS push and
notification delivery attempts remain separate capabilities.
