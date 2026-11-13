# Servers persistence

[Persistence index](../persistence-design.md) · PostgreSQL / SQLAlchemy / Alembic

Community membership, invitations, channels, roles, moderation and ownership.
User/actor IDs are external Users identifiers.

## Model

| Table | Purpose and key invariant |
| --- | --- |
| `servers` | Owner/default role, access version; unique creator/request ID |
| `server_first_joins` | Immutable `(server_id, user_id)`; nullable legacy date suppresses known repeat joins |
| `server_metrics_state` | Read-only singleton UTC cutovers for first joins and total membership |
| `server_membership_days` | Last membership count on each changed UTC day; PK `(server_id, day)` |
| `memberships` | Unique `(server_id, user_id)`; each rejoin gets a new `id` |
| `invitations` | Unique 32-byte token hash; bounded usage and optional expiry/revocation |
| `categories` | Channel grouping within one server |
| `channels` | Text/voice definition; unique `(server_id, category_id, name)`, including null category |
| `roles` | Unique hierarchy position per server; position zero is the base role |
| `role_permissions` | PK `(role_id, permission)` |
| `membership_roles` | PK `(membership_id, role_id)`; same-server grants |
| `server_bans` | One active ban per server/user; unique server/actor/request ID |
| `member_mutes` | Membership-scoped temporary send/speak restriction; unique server/actor/request ID |
| `ownership_transfers` | One pending transfer per server; retained target membership incarnation |
| `channel_deletions` | PK `channel_id`; tracks both remote purge acknowledgements |
| `community_outbox` | Stable event ID and retry/publication state |

```mermaid
erDiagram
    servers ||--|{ memberships : contains
    servers ||--o{ server_membership_days : records
    servers ||--|{ roles : defines
    memberships ||--o{ membership_roles : receives
    memberships ||--o{ member_mutes : restricts
    roles ||--o{ membership_roles : grants
    roles ||--o{ role_permissions : allows
    servers ||--o{ categories : groups
    servers ||--o{ channels : contains
    categories o|--o{ channels : groups
```

Exact schema: [models](../../../discordia-servers/app/modules/community/models.py),
[migration 0001_community_schema](../../../discordia-servers/alembic/versions/0001_community_schema.py),
and [migration 0007_member_mutes](../../../discordia-servers/alembic/versions/0007_member_mutes.py).
Internal server references restrict deletion. Composite FKs keep owner, default
role, category and role assignments within one server. Owner/default-role FKs are
deferred until commit to permit atomic creation. Membership deletion cascades its
grants and temporary mutes; transfer history and channel tombstones retain IDs
without FKs to removed rows.

## Permissions and ownership

- Owner authority comes from the ownership relation. Global staff grants no community
  permissions. Every member implicitly receives the base role: initially view,
  send, connect, speak and invite; administrative grants belong only to custom roles.
- Effective permissions are the union of base/assigned grants. `administrator`
  grants all permissions but does not bypass hierarchy for non-owners. Lower positive
  position means higher custom rank; base ranks last. New roles append with no grants.
- Non-owners manage/assign only lower roles, grant only privileges they hold, and ban
  only lower-ranked members. Nobody bans the owner. Removing `administrator` from
  a role assigned to the acting user is rejected.
- Owners, administrators, and members with `ban_members` may mute only another
  lower-ranked membership. A current mute suppresses `send_messages` and `speak`
  without editing role grants; `view_channels` and `connect_voice` remain independent.
  It becomes inactive at `expires_at <= PostgreSQL clock_timestamp()` without a
  cleanup job.
- A custom default role applies to future joins only. Transfer needs target acceptance
  and the same current membership incarnation. Acceptance removes the outgoing owner's
  explicit grants, leaving base membership; target departure/ban cancels the proposal.

## Transactions and queries

Lock the server first, then child rows in stable ID order. This serializes mutations
within one community for simpler correctness. Increment `access_version` for admission
or permission changes and commit required events in the same transaction.

| Operation | Atomicity / retry rule |
| --- | --- |
| Create | Server, owner membership, base grants, `general` text and `voice` channels, event; same request returns original result, conflicting parameters fail |
| Join | Ban/invite checks, new membership, default grant, use increment, event; existing member consumes no extra use; last-use race has one winner |
| Leave | Remove grants/membership, cancel target transfer, publish; owner cannot leave; repeated same membership removal is a no-op |
| Ban/unban | Ban plus removal/cancellation/event; deduplicate ban request; unban a specific ban ID, never restore membership or affect a newer ban |
| Mute/revoke | Server-first lock; exact actor/request retry returns the retained row; one current mute per membership; revoke a specific row; version and event commit atomically |
| Transfer | Matching pending retry returns proposal; competing target conflicts; acceptance/rejection resolves once |
| Edit | Channel/role version checks; assignment/default commands check access version; already-applied desired state is a no-op |

Invitation links are disclosed once: 256 random bits, stored as SHA-256 hashes.
Issuance creates a new link; revocation is idempotent. Names are trimmed/nonempty;
channels are also lowercase and their kind is immutable. Name limits are 100,
channel topic 1,024, ban reason 500 characters. Icons use external JPEG/PNG/WebP
URLs, at most 5 MB; never log invite tokens or private reasons. Custom emojis
(`custom_emojis`, at most 50 per server) store an immutable unique name
`^[A-Za-z0-9_]{2,32}$` and an external PNG/WebP/GIF URL of at most 5 MB; the local
CDN therefore also accepts GIF objects under `server-icons/`.

Cursor pages default to 50, maximum 100. Indexes support user communities, server
members/channels/categories/invites, name-prefix search, role assignments, bans,
pending transfers, deletion backlog and outbox cleanup. Fetch grants in a bounded
join and exact member counts in one grouped query for the current server page.

## Internal channel-access provider

Servers exposes `POST /internal/v1/channel-access-decisions` as an authenticated,
read-only contract for Communications and Notifications. A single-channel body
contains `user_id`, `channel_id`, an optional `server_id`, and an optional
`permission` (`view_channels` by default, `send_messages`, `connect_voice`, or
`speak`). Communications subscription and history requests omit `server_id`;
Servers derives the server through the channel and enforces a supplied server
when present. A
visibility-page body must contain `user_id`, `server_id`, `limit` (1–100), and
an optional opaque keyset `cursor` ordered by `(created_at, id)`. The text-channel
page is backed by the partial `ix_channels_server_text_created_at_id` index on
`(server_id, created_at, id)`.

Each query reads the current membership incarnation, ownership relation, role
grants, requested server/channel scope, and positive `access_version` in one
PostgreSQL statement. Owners are authorized through `owner_membership_id`;
other members need `view_channels` plus the relevant assigned grant or
`administrator`. Sending requires text, while connecting and speaking require
voice. A current `member_mutes` row adds an overriding denial for
`send_messages` and `speak`, even for owner/administrator shortcuts, but does not
affect visibility or voice admission. Visibility pages contain text channels only
and recheck authorization for every page. Successful responses include the
membership/version identity; every missing or denied case is the same
non-discoverable `404 {"allowed": false}` response. Service credentials are
validated before the database dependency and are never logged or cached.

## Events and deletion

| Event | Contract |
| --- | --- |
| `servers.membership_changed.v1` | Server/user/membership IDs, present state, access version, actor/time; order per affected user/server |
| `servers.permissions_changed.v1` | Target user/membership, access version, affected `send_messages`/`speak`, restriction state, optional effective deadline, actor/time; invalidate and requery Servers |
| `servers.channel_deleted.v1` | Server/channel IDs, access version, request time; fence, purge, acknowledge |

Channel deletion removes the row, records a tombstone and enqueues its event atomically.
Admission stops immediately; completion remains pending until both Communications
and Notifications acknowledge their purge. Acknowledgements use trusted producer
identity and local receipt time. Stable event IDs, broker confirmation and retryable
publication provide at-least-once delivery; channel IDs are never reused.

Mute creation and manual revocation increment `access_version` and enqueue
`servers.permissions_changed.v1` with the state change. Natural expiry emits no
punctual event; `effective_until` tells consumers when to request another current
decision. The access version records a committed change, not an authorization
lease. DIS-216 implements the Servers producer; Communications consumption and
active connection enforcement remain pending in DIS-217.

## Retention and remaining scope

Retain server data, invitations and active bans for their required lifetime; resolved
transfers and revoked bans for 180 days, published events for seven days. Ban request
deduplication lasts only while its record is retained. Keep deletion tombstones for
the server lifetime; scrub requester after 180 days once both purges complete.

Mute rows remain available for exact retries and specific revocation until the
membership is deleted. There is no expiry cleanup scheduler; current queries ignore
revoked rows and rows whose deadline has passed.

General permission-management endpoints, remaining permission publishers and purge
coordination remain to implement; transport envelopes and icon storage provider need
contracts. Optional
server editing/deletion/suspension, reordering, role deletion, channel overrides,
kicks/timeouts/reports, audit UI, word filters and monetization remain deferred.

## Server administration metrics

Migration `0012_server_metrics` seeds retained memberships/events and adds the
server/join-time index. Membership writes stage first joins atomically; departure
preserves them and terminal server deletion removes them. Runtime may select,
insert, and delete first joins but cannot rewrite dates or coverage. See the
[server metrics contract](../contracts/server-metrics-v1.md) for authorization,
coverage semantics and ordered rollout.

### Daily total membership

Migration `0013_member_growth` seeds actual member counts and separate coverage.
Membership commands update their UTC-day snapshot under the existing server lock
and transaction; terminal purge removes scoped aggregates. The primary key
supports one prior snapshot plus a bounded date range, carrying unchanged counts
forward. Runtime has scoped snapshot CRUD and read-only coverage. Earlier dates
remain unknown; downgrade refuses retained history. See the canonical metrics
contract for the end-date stock, compatibility, readiness and rollout rules.
