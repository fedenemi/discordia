# Servers persistence

[Persistence index](../persistence-design.md) · PostgreSQL / SQLAlchemy / Alembic

Community membership, invitations, channels, roles, moderation and ownership.
User/actor IDs are external Users identifiers.

## Model

| Table | Purpose and key invariant |
| --- | --- |
| `servers` | Owner/default role, access version; unique creator/request ID |
| `memberships` | Unique `(server_id, user_id)`; each rejoin gets a new `id` |
| `invitations` | Unique 32-byte token hash; bounded usage and optional expiry/revocation |
| `categories` | Channel grouping within one server |
| `channels` | Text/voice definition; unique `(server_id, category_id, name)`, including null category |
| `roles` | Unique hierarchy position per server; position zero is the base role |
| `role_permissions` | PK `(role_id, permission)` |
| `membership_roles` | PK `(membership_id, role_id)`; same-server grants |
| `server_bans` | One active ban per server/user; unique server/actor/request ID |
| `ownership_transfers` | One pending transfer per server; retained target membership incarnation |
| `channel_deletions` | PK `channel_id`; tracks both remote purge acknowledgements |
| `community_outbox` | Stable event ID and retry/publication state |

```mermaid
erDiagram
    servers ||--|{ memberships : contains
    servers ||--|{ roles : defines
    memberships ||--o{ membership_roles : receives
    roles ||--o{ membership_roles : grants
    roles ||--o{ role_permissions : allows
    servers ||--o{ categories : groups
    servers ||--o{ channels : contains
    categories o|--o{ channels : groups
```

Exact schema: [models](../../../discordia-servers/app/modules/community/models.py),
[migration 0001_community_schema](../../../discordia-servers/alembic/versions/0001_community_schema.py).
Internal server references restrict deletion. Composite FKs keep owner, default
role, category and role assignments within one server. Owner/default-role FKs are
deferred until commit to permit atomic creation. Membership deletion cascades its
grants; transfer history and channel tombstones retain IDs without FKs to removed rows.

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
| Transfer | Matching pending retry returns proposal; competing target conflicts; acceptance/rejection resolves once |
| Edit | Channel/role version checks; assignment/default commands check access version; already-applied desired state is a no-op |

Invitation links are disclosed once: 256 random bits, stored as SHA-256 hashes.
Issuance creates a new link; revocation is idempotent. Names are trimmed/nonempty;
channels are also lowercase and their kind is immutable. Name limits are 100,
channel topic 1,024, ban reason 500 characters. Icons use external JPEG/PNG/WebP
URLs, at most 5 MB; never log invite tokens or private reasons.

Cursor pages default to 50, maximum 100. Indexes support user communities, server
members/channels/categories/invites, name-prefix search, role assignments, bans,
pending transfers, deletion backlog and outbox cleanup. Fetch grants in a bounded
join and exact member counts in one grouped query for the current server page.

## Events and deletion

| Event | Contract |
| --- | --- |
| `servers.membership_changed.v1` | Server/user/membership IDs, present state, access version, actor/time; order per affected user/server |
| `servers.permissions_changed.v1` | Server/access version, actor/time; invalidate access, coalescing by server version |
| `servers.channel_deleted.v1` | Server/channel IDs, access version, request time; fence, purge, acknowledge |

Channel deletion removes the row, records a tombstone and enqueues its event atomically.
Admission stops immediately; completion remains pending until both Communications
and Notifications acknowledge their purge. Acknowledgements use trusted producer
identity and local receipt time. Stable event IDs, broker confirmation and retryable
publication provide at-least-once delivery; channel IDs are never reused.

## Retention and remaining scope

Retain server data, invitations and active bans for their required lifetime; resolved
transfers and revoked bans for 180 days, published events for seven days. Ban request
deduplication lasts only while its record is retained. Keep deletion tombstones for
the server lifetime; scrub requester after 180 days once both purges complete.

Permission evaluation, business endpoints, publishers and purge coordination remain
to implement; transport envelopes and icon storage provider need contracts. Optional
server editing/deletion/suspension, reordering, role deletion, channel overrides,
kicks/timeouts/reports, audit UI, word filters and monetization remain deferred.
