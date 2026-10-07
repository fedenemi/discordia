# Servers architecture

Servers owns community servers, memberships, invitations, categories, text and
voice channels, roles, permissions, moderation, and ownership transfers. It is
the source of truth for whether a user may access a community resource.

Users owns identity and global account state. Communications owns message
history, realtime connections, and voice signaling. Notifications owns delivery.
Those services must use explicit contracts rather than reading Servers data
directly.

## Application boundaries

- `app/main.py` is the process entrypoint and exposes the application created by
  the factory.
- `app/core` owns configuration, application composition, health behavior, and
  technical policy shared by concrete modules.
- `app/db` owns the SQLAlchemy engine, operation-scoped sessions, declarative
  model metadata, and database lifecycle.
- `app/integrations` contains adapters for external services and event transport
  when a concrete use case requires them.
- `app/modules/<capability>` owns a vertical business capability. Routers handle
  transport, services coordinate use cases, repositories implement persistence,
  schemas define transport data, and models define owned database state.

Permission decisions remain inside Servers. Do not duplicate permission truth in
the gateway or another service merely to avoid a contract.

## Gateway contract

Clients access Servers only through the versioned `/api/v1/servers` public path.
The Gateway validates the current session, removes client-supplied reserved
identity headers, and injects `X-Discordia-User-Id`. Servers accepts that header
as its authenticated user identity and still owns membership and permission
decisions for every requested resource.

Direct service calls are limited to health, OpenAPI, isolated tests, and trusted
local diagnostics. They are not an alternative client integration path.

`GET /api/v1/servers` reads current membership rows to return bounded navigation
summaries. It uses the existing `(user_id, joined_at, id)` index for keyset pages;
the cursor is a position, not permission. Each page rechecks membership, so a
removed member cannot keep discovering a server from an earlier list response.

`GET /api/v1/servers/{server_id}` returns each channel's current `topic` and
optimistic `version`, plus `can_delete_channels` and `can_moderate_members` for
the current member. Servers derives these presentation capabilities from the
current ownership and permission rules; their corresponding mutations check the
rule again because membership and roles may change after navigation is loaded.
The response is `Cache-Control: no-store` because both channel visibility and
these UI hints are specific to the current member.

`PATCH /api/v1/servers/{server_id}/channels/{channel_id}` changes `name` and/or
`topic` without moving the channel or changing its kind. The request includes
the version observed in navigation. The repository updates only that version
and increments it atomically, so a concurrent change returns `409` rather than
being silently overwritten. Name uniqueness remains scoped to the channel's
existing category; the database constraint closes races after the service-level
check.

`POST /api/v1/servers/{server_id}/channels` creates text or voice channel
metadata for the current owner or a member with `manage_channels` or
`administrator`. The service checks membership first, so non-members retain
`404 {"detail":"Server not found"}` and cannot discover the server through
this endpoint. It checks the current permission grants before category or name
lookups and before writing; a member without either grant receives
`403 {"detail":"Missing required permission"}` with no channel persisted.
Navigation data does not authorize this mutation: Servers rechecks current
membership and grants when the request is handled.

## Temporary member moderation

The three `/api/v1/servers/{server_id}/members/{membership_id}/mutes` routes
delegate authorization, hierarchy, retry identity, expiry, and commit policy to
`community/moderation.py`. `community/moderation_repository.py` owns the
PostgreSQL statements and row locks. HTTP dependencies translate only the stable
`403`, non-discoverable `404`, `409`, and `422` failures.

Owners, administrators, and members with `ban_members` may mute a strictly
lower-ranked membership. A non-owner cannot target themselves, the owner, or an
equal/higher-ranked member. Mutations lock the server before the target and mute
rows. That shared ordering serializes the time-dependent rule that only one mute
may currently be effective; an exact actor/request retry returns its original
row, while a conflicting command is rejected.

`member_mutes` keeps the actor, request identity, optional reason, expiry, and
revocation audit fields. Its composite `(server_id, membership_id)` foreign key
attaches the restriction to one membership incarnation and cascades on membership
deletion. Applying or manually revoking a mute increments `Server.access_version`
and inserts one `servers.permissions_changed.v1` outbox row in the same transaction.
The underlying role grants are never edited. See the
[temporary member mute decision](adr/0005-temporary-member-mutes.md).

### Moderatable-member projection

`GET /api/v1/servers/{server_id}/moderation/members` is a bounded, public
projection for a moderator UI. It returns only members that the current requester
could target at the time of the read, with their `membership_id`, `user_id`, and an
optional active mute summary (`id` and `expires_at`). `limit` is constrained to
1–100 and `next_cursor` resumes the current keyset traversal; it is not a
membership snapshot or a grant that can be reused for a later mutation.

The read repeats the current membership, moderation-authority, and hierarchy
checks used by mute commands. It returns `403` when the requester lacks current
moderation authority and the existing non-discoverable `404` when moderation is
unavailable. Its response is `Cache-Control: no-store`: both the target set and a
mute's effective state can change after navigation has loaded.

The projection deliberately excludes the mute actor, reason, and revocation audit
fields. Names remain owned by Users, so a client resolves the returned `user_id`
values through the approved Users contract rather than treating Servers as a
profile directory. Server navigation also exposes `can_moderate_members` as a
current UI affordance. That flag can hide controls, but neither it nor this page
authorizes a create or revoke operation; the existing mutation routes always
repeat their own authorization and hierarchy checks.

## Internal channel-access provider

`POST /internal/v1/channel-access-decisions` is mounted separately from the
public `/servers` router and is read-only. Communications uses the single-
channel form for message and realtime admission; Notifications uses the
visibility-page form for text-channel read scopes. Both callers authenticate
with the configured `INTERNAL_SERVICE_AUTH_HEADER` and the runtime-only
`INTERNAL_SERVICE_CREDENTIAL`.

Single-channel requests may omit `server_id`—as Communications does for
subscriptions and history—and Servers derives the server through `channel_id`;
a supplied server remains an enforced constraint. Visibility-page requests
must include `server_id`.

The provider returns the current membership ID and positive `access_version`
with each successful decision. It returns the same `404 {"allowed": false}`
body for missing, cross-server, inaccessible, or permission-denied resources,
so this service boundary cannot become a resource-discovery API. The page
form uses an opaque `(created_at, id)` keyset cursor and rechecks authorization
on every request; it returns text channels only and is backed by the partial
`ix_channels_server_text_created_at_id` keyset index. No channel overrides,
role management, caching, events, or mutations belong to this boundary.

`connect_voice` and `speak` both require a voice channel and, for ordinary
members, `view_channels` plus the requested grant. Owners and administrators
bypass those explicit grants, never the channel kind. A current member mute is
an additional predicate for `send_messages` and `speak`, applied after those
grant shortcuts so even owners and administrators remain restricted. It does
not affect `view_channels` or `connect_voice`. PostgreSQL evaluates the exclusive
`expires_at > clock_timestamp()` boundary in the same statement as membership,
grants, and channel kind; the decision is current at that statement, not a lease.
See the [voice admission decision](adr/0004-voice-channel-admission.md) and
[temporary member mute decision](adr/0005-temporary-member-mutes.md).

## Persistence and lifecycle

Servers owns the `discordia_servers` PostgreSQL database. API operations use the
runtime identity and a fresh scoped session; Alembic uses a separate migration
identity. Importing modules must not connect to PostgreSQL, and application
startup must not call `create_all()` or apply migrations.

The application owns one reusable engine and disposes it during shutdown.
`/livez` reports process health without external I/O. `/readyz` checks PostgreSQL
with a bounded timeout. Readiness requires migration `0004_member_mutes`, the
`member_mutes` table, and its current-mute lookup index.

## Community event delivery

The delete request removes the channel row and commits a tombstone plus one
`servers.channel_deleted.v1` outbox event. When RabbitMQ is configured, the
background worker retries publication until the broker confirms routing. The
receipt consumer binds one durable queue to
`communications.channel_history_deleted.v1` and
`notifications.channel_state_deleted.v1`; it validates the original event ID
against Servers' outbox before marking either owner complete. See the
[deletion event decision](adr/0002-channel-deletion-events.md).

The same publisher sends `servers.membership_changed.v1` and
`servers.permissions_changed.v1`. Permission-change payloads identify the target
membership/user, affected `send_messages` and `speak` permissions, restriction
state, optional effective deadline, actor, change time, and access version.
Broker confirmation does not prove a consumer updated a connection; consumers
must tolerate duplicate stable event IDs and requery Servers. Communications
consumption and active connection enforcement remain pending in DIS-217.

## Invitation management

`POST` and `GET /api/v1/servers/{server_id}/invitations` create links and list active
manageable metadata. `DELETE /api/v1/servers/{server_id}/invitations/{invitation_id}`
revokes an existing link. Current inviters manage their own links; current owners and
administrators manage all. `community/invitations.py` keeps that policy independent of
HTTP and SQLAlchemy, using the concrete adapter in `community/repository.py`.

Only a token hash is stored. Mutations lock the server before the invitation and
commit before success; redemption uses the same order. Invitation management
needs no broker, schema migration, or new dependency. See the [invitation decision
record and walkthrough](adr/0001-server-invitations.md) for the API, alternatives,
configuration behavior, concurrency contract, and client integration limits.

## Invitation redemption

The initial owner membership follows the same projection boundary as later joins:
server creation persists a `servers.membership_changed.v1` outbox row in its bootstrap
transaction. Migration `0003_owner_membership_backfill` queues a deterministic event
for owners whose servers predate that behavior, avoiding a permanent unread-projection
gap without duplicating later invitation-join events.

`POST /api/v1/servers/invitations/redeem` accepts the bearer in an authenticated
body. Servers locks the server and invitation, rechecks validity and active bans,
and returns an existing membership without consuming a use. A new join commits
membership, default role, use count, access version, and a membership-change
outbox row together. The community outbox worker publishes that committed event
through RabbitMQ for Notifications; broker delivery is not part of the HTTP join
decision. See the [redemption decision](adr/0003-invitation-redemption.md).
