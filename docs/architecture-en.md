> English translation of [`architecture.md`](architecture.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# Servers architecture

Servers owns community servers and their icon/banner references, memberships,
invitations, categories, text and voice channels, roles, permissions, moderation,
and ownership transfers. It is the source of truth for whether a user may access
a community resource.

Users owns identity and global account state. Communications owns message
history, realtime connections, and voice signaling. Notifications owns delivery.
Those services must use explicit contracts rather than reading Servers data
directly.

## Application boundaries

- `app/main.py` is the process entrypoint and exposes the application created by
  the factory.
- `app/core` owns configuration, application composition, health behavior, and
  technical policy shared by concrete modules, including the log format,
  request correlation and tracing described under [Observability](#observability).
- `app/db` owns the SQLAlchemy engine, operation-scoped sessions, declarative
  model metadata, and database lifecycle.
- `app/integrations` contains adapters for external services and event transport
  when a concrete use case requires them.
- `app/modules/<capability>` owns a vertical business capability. Routers handle
  transport, services coordinate use cases, repositories implement persistence,
  schemas define transport data, and models define owned database state.

Permission decisions remain inside Servers. Do not duplicate permission truth in
the gateway or another service merely to avoid a contract.

The shared role representation, administration rules, and member-data boundary
are recorded in the [role administration contract](adr/0007-role-administration-contract-en.md).
Servers remains the data and policy owner; future App Web and Mobile adapters
consume role APIs through Gateway. Role creation, catalog, member-by-role
listing, current-member enumeration, selected-member reads, default selection,
permission replacement, member assignment and removal, and role deletion are
implemented in the live OpenAPI document.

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

### Public-profile communities in common (DIS-24)

`GET /api/v1/servers/mutual/{target_user_id}?limit=25&cursor=<membership UUID>`
intersects the authenticated viewer's current memberships with the explicit
target's current memberships. Limits are1–50; results contain only
`{servers:[{id,name,icon_url}],next_cursor}`. Suspended/deleted communities are
excluded. Zero-role memberships remain eligible. An unknown target and no
shared communities both yield an empty page; this does not disclose global
account state. Users separately owns active-target public-profile admission.

Pages order by the viewer's descending `(joined_at,id)` and use one lookahead
row. The optional cursor must still belong to this exact eligible pair;
foreign/departed/unqualified anchors return safe422. Leaving and rejoining
cannot revive the old membership UUID. Each page rechecks current rows; it is
not a persistent authority grant or a distributed lease. All controlled responses
are no-store, dependency failure is503, and extra query fields are rejected.

The dedicated `mutual_servers` application/SQL/router modules use existing
membership indexes and a two-second operation-local SQL statement budget inside
a short read transaction. They do not read Users, enumerate rosters, copy private
membership/owner data, mutate state or emit events. See the
[canonical public-profile contract](../../discordia-infra/docs/contracts/public-profile-v1.md).
This change adds zero migrations, environment variables and dependencies.

### Platform staff discovery

`GET /api/v1/servers/admin` is a separate global read capability, not a broader
mode of member navigation. Gateway already strips client identity headers and
injects Users-confirmed `X-Discordia-Is-Staff` on every protected request. Servers
validates exactly one canonical `true` or `false` header within its existing trusted
ingress, then authorizes staff in `community/administration.py` before any database
lookup. Ownership and community role grants do not confer platform staff authority.
No additional Users call or Gateway routing change is required.

`community/administration_repository.py` implements the service's narrow persistence
contract. It selects up to `limit + 1` servers before joining and counting current
membership rows in the same SQLAlchemy statement. This avoids per-server queries,
unbounded total counts and inflated counts from role/channel joins. Counts include
owners and do not depend on another service's user account state. The statement
snapshot is consistent for that response; it does not freeze the platform across pages.

The query uses literal lowercase prefix matching and the existing name-prefix index.
PostgreSQL lowercases both the name and the search pattern with the database collation,
avoiding differences from Python Unicode casing. Wildcard and escape characters in
the user prefix are escaped before adding the trailing wildcard. Creation order uses
the existing `(created_at, id)` index, descending, and the membership index supports page counts.
A cursor is an existing server UUID resolved under the same search, not an authorization
capability. Invalid or removed anchors require a fresh first page with `422`.

The route is declared before the UUID detail route. Domain errors are mapped globally
to safe `403`/`422` responses; administrative identity and query errors are also
non-cacheable. Responses expose only IDs, names, current member counts, creation and
nullable suspension timestamps, and continuation. See [the administrative contract](../README-en.md#administrative-server-listing)
for parameters, examples and the isolated Gateway integration runner. Backoffice
consumes this capability; no administrative UI or new service boundary is introduced.

`GET /api/v1/servers/{server_id}` returns a server-owned navigation contract:
Current active membership preserves server identity even with zero roles. Channel
and category collections are loaded under current per-channel role grants and exceptions. A channel-only allow can
restore an entry; an explicit deny removes only that channel for ordinary members.
Owners and explicit administrators keep their bypass. Independent management hints retain their own policies.
The membership-only internal navigation decision allows zero-role clients to
watch for visibility restoration without authorizing any channel. See the
[shared navigation contract](../../discordia-infra/docs/contracts/server-navigation-v1.md).

For authorized navigation, the response contains `categories` plus channels that
each carry `category_id`, zero-based `position`,
current `topic`, and optimistic `version`, as well as a decimal-string
`order_version` and `can_delete_channels`, `can_manage_messages`, and
`can_ban_members` for the current member. One read-only repeatable-read transaction
projects the server revision, categories, channels, and current hints, so a reload
cannot combine two committed layouts. General is synthetic rather than a
`categories` row: `category_id: null` places a channel there. General channels are
returned first; real categories and channels use their persisted positions.
Servers derives the channel-deletion
hint from ownership, `manage_channels`, or `administrator`; channel
mutations check the rule again because membership and roles may change after
navigation is loaded. The response is `Cache-Control: no-store` because both
channel visibility and these UI hints are specific to the current member.

The message-moderation hint reuses the same effective grant read. It is true
for the owner or a member with `administrator`, or for an ordinary member with
both `view_channels` and `manage_messages`, including grants supplied by different
assigned roles. Sending permission is unnecessary. This server-wide hint is only
for presentation: Communications checks current channel visibility and persisted
authorship on each deletion, then uses the existing internal moderation decision
for a foreign message. Clients may expose author-owned deletion independently of
the hint. A later permission change appears on the next navigation read; an earlier
true hint never authorizes a mutation. Older clients ignore the additive field,
and newer clients must treat its absence from an older server as no moderation hint.

The per-channel `can_send_messages` hint and the response's `mute_expires_at`
are not derived from that grant read. `access_repository._channel_operation_conditions`
is the single definition of a channel operation (owner/administrator bypass,
hierarchy-ordered channel rules over the server grant union, the mute fence and
the channel kind). `find_internal_channel_access`, which Communications calls
before storing a message, and `find_navigation_send_access` both build their
statement from it, so the hint cannot follow a different rule than the refusal.
The navigation read evaluates every channel in one outer-joined statement inside
the same repeatable-read transaction: a muted member, who may write nowhere,
still yields one row carrying the deadline. The deadline uses the mute fence's
own conditions and is the instant that fence lifts. A mute and its manual
revocation already announce `server.member.mute_updated`, and natural expiry
publishes the same event at the deadline; none of them changes a revision, so
clients re-read navigation on that event for their own user or when the
deadline passes. Absent fields from an older server mean "may write".

The ban hint uses that same effective-grant read: current owner, explicit
administrator, or `ban_members` is sufficient without `view_channels`. It does
not decide hierarchy or target state and cannot authorize a command. The ban
service rechecks those facts at execution time; role-management authority alone
does not provide ban capability. Fresh navigation rechecks membership and grants.

### Staff investigation dossiers

`community/investigation.py` owns the Servers part of Backoffice investigation
dossiers for one user or one server. It reuses the platform staff actor above,
authorizes before any lookup, and never consults community roles. Users (account,
activity, platform actions) and Communications (server message activity) serve
their own staff reads; Backoffice composes the three Gateway responses. No service
calls another for a dossier and Gateway does not aggregate.

`community/investigation_repository.py` reads every list of one dossier inside
`read_only_repeatable_read`, so a report resolved mid-request cannot appear twice or
vanish between lists. Each list selects `limit + 1` newest-first rows to expose a
`more_*` flag instead of a cursor. Cross-server user lookups use the
`(target_user_id, created_at, id)` report index and the
`(target_user_id, occurred_at, id)` audit index from `0019_investigation_indexes`;
server lookups reuse the existing server-leading indexes. Deleted servers are
absent because terminal deletion already purged their reports and audit rows;
suspended servers stay visible. Report reasons are exposed to staff exactly as to
moderators, while message content, profiles and account state stay with their
owners. See the [administrative contract](../README-en.md#staff-investigation-dossiers).

### Settings reads and atomic media saves

`community/settings_router.py` owns strict JSON keep/remove and multipart
keep/replace/remove parsing, bounded reads and temporary-upload cleanup. Both
images validate before the service can upload either. Banners share the icon
decoder and immutable value with additional final-pixel dimension rules. The
[implementation guide](server-settings.md) describes availability and verification;
the [canonical settings contract](adr/0010-server-settings-contract-en.md) remains
HTTP/live target and save-to-refresh diagram; the media profile contains the
canonical precheck/upload/final-fence sequence.

`community/settings.py` authorizes current owner/administrator reads inside the
existing read-only repeatable-read scope. Saves reuse the ordering repository's
active-server lock and refresh before current membership, owner/grant and revision
checks. This root fence serializes with role writers, ownership acceptance,
departure/ban, suspension and deletion. Authorization precedes revision checks,
which precede no-op recognition. A cached hint or pre-wait ORM fact is no lease.

Replacements first acquire that same fence and check authority/revision/overflow,
then roll back the read/check transaction to release its connection. The existing
storage adapter uploads icon then banner without an open database transaction.
The final transaction reacquires and refreshes the fence and repeats all checks;
no pre-upload fact authorizes that later write. Keep/remove-only saves need just
the final transaction. Storage keeps its bounded cancellation-safe worker ownership.

`community/settings_repository.py` stages every changed name/image reference, timestamp, one settings
revision increment and one minimal `servers.settings_changed.v1` intent. The
service commits once before returning complete settings. Checked no-ops write
nothing; a confirmed failed flush/commit rolls back data and intent together.
Lost commit acknowledgement requires read-based reconciliation. Access/order
revisions remain unchanged. Completed immutable uploads may be unreferenced after
a provider, final-check or database failure; no compensation or retry is attempted.
The outbox access column retains the
current access revision; only its payload versions settings.

Navigation computes `can_manage_server_settings` from the same current owner/admin
snapshot, independently of channel visibility and mutes. Membership-only internal
navigation admission selects its settings revision in the same statement as the
membership and access revision. Communications' compatibility parser accepts this
additive field without changing navigation authority or controls.

The common publisher selects settings intents with envelope-only time and stable
retry identity. HTTP success reports the local commit only. Full settings consumers
and media/client support remain rollout prerequisites; parser compatibility is
not settings delivery. Reuse the canonical diagram rather than duplicating it.

### Staff suspension

`POST /api/v1/servers/{server_id}/suspension` and
`DELETE /api/v1/servers/{server_id}/suspension` reuse the exact
`AdministrativeActor` and `StaffRequiredError` policy from platform discovery; they
do not introduce a second staff guard or contact Users. The protected Servers prefix
is already routed by Gateway, so no Gateway route change is required. Only global
staff can use these commands: community ownership and `administrator` remain
insufficient.

`community/suspension.py` authorizes before persistence. Its SQLAlchemy adapter then
locks the server row, retaining all memberships, roles, channels, and invitations.
On a real state transition it writes `suspended_at`, `suspended_by_user_id`, and an
optional normalized reason, increments `access_version`, and stages one
`servers.access_changed.v1` outbox row in the same transaction. Repeating the current
state changes none of those values and stages no event. A reactivation clears only
the active suspension audit fields; it does not recreate or delete community data.

Member navigation, member server pages, channel-access decisions, text-channel
visibility, and invitation operations all filter on `Server.suspended_at IS NULL`.
The invitation server-first lock participates in the same fence, preventing a
redemption that began before the command from committing after a suspension. A
suspended server is non-discoverable to members and invitation callers, while staff
discovery continues to show it with `suspended_at`.

The versioned event payload is `{server_id, access_version, suspended,
actor_user_id, acted_at}`. The outbox publisher routes its event type through the
existing topic exchange with at-least-once delivery. Communications owns local
session invalidation: it must retain the highest version it has observed for a server,
deduplicate envelope IDs, and revalidate with Servers for a new access decision. No
Communications consumer is implemented in this repository; its contract is this
event plus the existing internal access provider.

### Administrative and owner server deletion

`DELETE /api/v1/servers/{server_id}` reuses the same `AdministrativeActor` and
`StaffRequiredError` as staff discovery and suspension. The body must confirm the
current server name exactly. The service authorizes staff before persistence, then
the repository locks the active server root. That row is the shared mutation fence:
channel, category, role, moderation, invitation, and membership writers either
commit before deletion and are included in its cleanup, or resume after deletion
and fail the active-server predicate.

The accepting transaction advances `access_version`, sets terminal audit fields,
clears the icon/banner and owner/default references, deletes every Servers-owned operational
child, and retains only the non-restorable server root, one `server_deletions`
operation, and one `servers.server_deleted.v1` outbox row. Active and staff reads,
internal access decisions, suspension, invitation flows, and creation replay all
exclude terminal roots. No code path clears the terminal fields or reconstructs the
deleted graph.

The operation and event share one stable deletion-event UUID. An exact HTTP retry
returns that UUID and current `pending` or `completed` status without repeating the
cleanup or publication. Communications acknowledges with
`communications.server_history_deleted.v1`; Notifications acknowledges with
`notifications.server_state_deleted.v1`. The common durable receipt queue validates
both the server UUID and original event UUID, preserves the first timestamp for each
owner, and closes the operation only after both receipts commit. Neither receipt
handler reads or deletes data owned by the acknowledging service.

The owner command and status read in the following sequence are implemented.
Owner POST requires current ownership
of an unsuspended, nonterminal server under the same mutation lock; role grants
and staff status do not bypass it. GET recovers only the recorded requester's or
current staff's operation after membership removal. New operation projections use
a decimal-string access version; the existing staff response remains numeric.
The [owner API decision](adr/0008-server-deletion-events-en.md#owner-api-v1)
defines exact errors, confirmation, terminal replay and compatibility. DIS-303
owns the App lifecycle contract. Existing audit fields suffice; no new migration,
event, queue, dependency or environment variable is required.

```mermaid
sequenceDiagram
    actor Owner
    actor Staff
    participant Gateway
    participant Servers
    participant DB as Servers PostgreSQL
    participant Broker as RabbitMQ
    participant Communications
    participant Notifications
    alt Implemented staff command
        Staff->>Gateway: DELETE server with exact name
        Gateway->>Servers: Trusted user and staff headers
        Servers->>Servers: Require current platform staff
        Servers->>DB: Lock nonterminal root
    else Current owner command
        Owner->>Gateway: POST server/deletion with exact name
        Gateway->>Servers: Trusted user identity
        Servers->>DB: Lock nonterminal root and refresh current state
        Servers->>Servers: Require active server and current owner under lock
    end
    Servers->>DB: Confirm name and fence/purge owned graph under lock
    Servers->>DB: Retain operation and stable outbox event
    DB-->>Servers: Commit
    Servers-->>Gateway: 202 stable operation after commit
    Servers->>Broker: servers.server_deleted.v1 (retryable)
    par Consumer-owned cleanup
        Broker->>Communications: Stable deletion event
        Communications->>Broker: communications.server_history_deleted.v1
    and
        Broker->>Notifications: Stable deletion event
        Notifications->>Broker: notifications.server_state_deleted.v1
    end
    Broker->>Servers: At-least-once owner receipts
    Servers->>DB: Correlate and record idempotently
    Note over Servers,DB: completed only after both owner receipts
    opt Read-only recovery
        Owner->>Gateway: GET server/deletion after lost response
        Gateway->>Servers: Current user and staff identity
        Servers->>DB: Read retained operation for requester or current staff
        Servers-->>Gateway: 200 pending/completed, or non-disclosing 404
    end
```

Consumers and their durable queues must be deployed before the Servers producer is
enabled. A broker failure leaves the outbox row pending for retry; invalid receipts
use the existing dead-letter path, while transient database failures requeue. Once
terminal state exists, recovery is forward-only. The complete API, wire examples,
concurrency argument, and recovery rules are recorded in
[ADR 0008](adr/0008-server-deletion-events-en.md).

`POST /api/v1/servers/{server_id}/categories` creates one normalized display
name for an owner or a member with `manage_channels` or `administrator`.
Membership is checked before the category name, preserving the ordinary
`404` response for non-members. Category names are unique within a server: the
service reports known duplicates and the database constraint translates a
concurrent creation race to `409`.

`PATCH /api/v1/servers/{server_id}/channels/{channel_id}` changes `name`,
`topic`, and optionally placement without changing the channel kind. Omitted
`category_id` preserves placement; a UUID must identify a category in the same
server, while explicit `null` moves the channel to General. The service checks
the final name and category scope before the repository applies all requested
changes through one versioned update. That update increments the version, so a
concurrent metadata or placement change returns `409` rather than being silently
overwritten. Moving through this metadata route appends the channel to the
destination group, closes its old gap, and advances the separate server order
revision. Channel names remain unique in `(server_id, category_id)` and the
database constraint closes races after the service-level check.

`PATCH /api/v1/servers/{server_id}/navigation-order` owns explicit category and
channel movement. The request carries one resource, a zero-based destination, and
the last observed `order_version`; channel requests explicitly select a real
category or null General group. The application first locks the active server row,
then rechecks membership and `manage_channels`/`administrator` authority. That row
is the single mutation fence for create, move, placement update, and deletion.
Deferred unique constraints permit set-based position shifts inside the transaction
while still rejecting a non-unique committed layout. A successful visible move
increments `order_version` once; a same-position move retains it. Waiters refresh
the locked server and reject a stale revision with `409`, so concurrent clients
cannot both commit from the same snapshot.

`POST /api/v1/servers/{server_id}/channels` creates text or voice channel
metadata for the current owner or a member with `manage_channels` or
`administrator`. The service checks membership first, so non-members retain
`404 {"detail":"Server not found"}` and cannot discover the server through
this endpoint. It checks the current permission grants before category or name
lookups and before writing; a member without either grant receives
`403 {"detail":"Missing required permission"}` with no channel persisted.
Navigation data does not authorize this mutation: Servers rechecks current
membership and grants when the request is handled.

## Server creation and icon storage

The [server settings v1 contract](adr/0010-server-settings-contract-en.md) defines
settings policy, HTTP and multi-server live metadata boundary. Name saves reuse
this storage ownership and mutation fence with an independent revision. Media
saves and Communications/App settings delivery remain pending. The contract is
the canonical save-to-refresh sequence and names each implementation owner.

Creation acknowledgements, member server-list items and detail's nested server
object include nullable `banner_url` and decimal-string `settings_version` beside
`icon_url`. The database supplies revision 1 and no banner for both legacy and
new roots. Replay reads current persisted values without restoring old imagery
or resetting revisions. Existing creation inputs, bootstrap acknowledgements,
navigation envelopes and zero-role channel visibility remain unchanged. Staff
and membership/role discovery shapes do not gain image/settings fields.

The independent settings revision never replaces `access_version` or
`order_version`. Terminal deletion clears both stored image references in its
existing fenced transaction without provider deletion or a settings-revision
reset. The wider outbox constraint admits `servers.settings_changed.v1`; name saves
stage it and the existing worker selects it. Live-delivery owners and production
rollout requirements remain those named by the settings contract.

`POST /api/v1/servers` accepts the existing JSON body and an optional multipart
form containing `name`, `request_id`, and an icon file. The multipart form
cannot supply an `icon_url`. The router validates the image before storage;
the community service and repository still own the bootstrap transaction and
persist the returned immutable URL in Servers' existing `icon_url` column.

An upload provider is called only when a multipart request contains an icon.
Servers can use Cloudinary or the local development image origin through the
`ServerIconStorage` boundary. The provider upload precedes the database commit;
the server, owner membership, default role, channels, and membership outbox event
remain atomic within PostgreSQL. A successful external upload followed by a
failed database transaction can leave an unreferenced object. Unique object
names prevent overwriting stored icons; automatic orphan cleanup is not part of
this boundary. See the [creation and icon decision](adr/0005-server-icon-creation-en.md)
for validation, replay, provider selection, and failure semantics.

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
[temporary member mute decision](adr/0014-temporary-member-mutes-en.md).

`GET /api/v1/servers/{server_id}/moderation/members` exposes a bounded,
non-cacheable control projection. It repeats the same current owner,
administrator or `ban_members` authorization and strict target hierarchy used
by mute commands. Each member contains only `membership_id`, `user_id`, and an
optional effective mute with `id` and `expires_at`; actor, reason and revocation
audit remain private. The page also identifies its `server_id` and current
`access_version`, while its UUID keyset cursor is only a position and never an
authorization lease. Every continuation rechecks current authority and target
eligibility, and clients must still let each mutation reauthorize independently.

## Moderation reports

`community/reports.py` owns report creation, retry identity, pending-target
deduplication, moderator reads, and terminal review policy. The strict HTTP models
live in `community/report_schemas.py`; `community/report_repository.py` owns
PostgreSQL locks and keyset reads. Reports retain user IDs and content-free message
metadata independently of memberships and messages so later removal does not rewrite
review evidence. Terminal server deletion still purges this server-owned aggregate.

Creation requires a current active membership. User reports resolve another current
same-server member under the server mutation fence. Message reports have a two-phase
boundary: Servers first proves current membership and text-channel visibility in a
read-only transaction, rolls it back, then asks Communications for the exact
message's author and creation time. Servers subsequently locks the server and repeats
every local check before inserting. It never holds a PostgreSQL transaction over the
network, and Communications never receives the reason, reporter identity, or a
client-provided permission claim. A provider failure creates no partial report.

The external message decision is a current snapshot, not a lease. A message can be
deleted after confirmation while its stable IDs remain in the report. A committed
`request_id` retry is recovered before another provider call, even after the target
disappears, but the reporter must still be a current member. Different input under
that identity conflicts. Partial unique indexes enforce one pending report for each
`(server, reporter, exact target)` under concurrent or noncooperating writers.

List pages are newest-first by `(created_at, id)` and contain pending reports only.
The retained report UUID cursor is server-scoped and positional, not a snapshot or
authority lease; current owner, administrator, or `ban_members` capability is
rechecked on every page and mutation. A resolution stores the first reviewer,
timestamp, and `reviewed` or `dismissed` outcome. It does not perform another
moderation action or advance access state. Public records exclude content,
attachments, profiles, emails, account state, and internal credentials. The exact
[public and internal contract](contracts/moderation-reports-v1.md) defines shapes,
safe failures, and rollout.

```mermaid
sequenceDiagram
    actor Member
    actor Moderator
    participant Gateway
    participant Servers
    participant DB as PostgreSQL
    participant Communications
    Member->>Gateway: POST report with request ID, target, and reason
    Gateway->>Servers: Trusted current user identity
    Servers->>DB: Read-only membership and channel preflight
    Servers->>DB: Roll back before remote I/O
    Servers->>Communications: Exact server/channel/message metadata decision
    Communications-->>Servers: Stable author and message time, or neutral denial
    Servers->>DB: Lock server; recheck actor, scope, retry, and pending duplicate
    Servers->>DB: Commit one content-free report
    Servers-->>Member: 201 new report or 200 exact retry
    Moderator->>Gateway: GET pending page / PATCH terminal state
    Gateway->>Servers: Trusted current moderator identity
    Servers->>DB: Recheck owner/admin/ban_members and read or resolve
    Servers-->>Moderator: Non-cacheable retained report state
```

## Member expulsion

`community/kicks_router.py` exposes the bodyless
`DELETE /api/v1/servers/{server_id}/members/{membership_id}` through the existing
Gateway prefix. `deps.get_kick_service` maps private no-store policy errors;
`ModerationService.kick_member` owns authorization, hierarchy and commit.

Lock the active server first, recheck the actor's current owner/administrator/
`ban_members` capability, then lock the exact same-server membership. Self/owner
and strict hierarchy guards are shared with mute/ban creation; smaller positive
role positions are stronger, base/unassigned positions rank last, and administrator
never bypasses hierarchy. Role changes, invitation redemption, ownership transfer,
suspension and removal serialize through the same database fence.

An authorized absent incarnation commits an unchanged no-op. Authorization still
precedes that lookup, and the service never resolves another current membership by
user ID. Thus an old retry cannot expel a later rejoin. No request ID, retained kick
row, ban or new migration is required. A valid invitation can create a fresh
incarnation with the existing join semantics.

`SqlAlchemyModerationRepository.remove_member_with_event` is the shared ban/kick
transaction: cancel a pending transfer targeting that incarnation, delete it with
role/mute cascades, increment access_version once, stage the unchanged
`servers.membership_changed.v1` removal payload and update the daily membership
count. Ban creation additionally inserts its durable ban row; kick does not.
Rollback covers these effects together. The removed membership ID remains in the
outbox rather than a foreign key to the deleted row.

Fresh authoritative navigation/channel decisions deny access after commit. The
existing publisher and consumers perform eventual eviction; HTTP204 does not
prove delivery. Communications currently closes all of the user's sockets,
including other communities, without revoking Users login; a delayed removal can
close a socket opened after reentry but cannot revoke that new membership.
Notifications deactivates the removed read scope under the existing version rules.
No synchronous downstream call, new event/routing key or consumer change is added.
The existing [departure decision](adr/0009-voluntary-membership-departure-en.md)
records this consumer limitation and incarnation lifecycle. Voluntary departure
remains a separate self-only command.

## Durable server bans

The dedicated `community/bans_router.py` exposes creation, revocation, active
catalogs and current-user-ban reads under the existing protected Gateway prefix.
`community/moderation.py` and
`community/moderation_repository.py` share current actor and target hierarchy facts
with mutes; ban transport has its own safe failures and non-cacheable validation.
The [public ban contract](../README-en.md#server-bans) defines bodies and responses.

Ban creation locks an active server before mutable actor, retry and target reads,
then locks the user's current membership. This is the same server-first fence used
by invitation redemption, role mutations and suspension. A command targets that
current incarnation, even after leave/rejoin. Self/owner guards and strict hierarchy
apply to creation; administrator capability does not bypass hierarchy. A read checks
active-server actor membership and capability without requiring the deleted target.

Active-ban catalogs reuse that current-actor policy before resolving a same-server
retained UUID cursor. The adapter reads active rows in descending `(created_at, id)`
order through the existing server/creation/ID index, with one lookahead row.
Revoked anchors still identify their immutable creation position; only returned
rows require `revoked_at IS NULL`. These reads acquire no row locks and commit no
changes. Each page is a current observation, not a cross-request snapshot or an
authorization lease. Revocation does not advance `access_version`, so that value
cannot version the catalog. Unknown or foreign anchors return the same safe 422.

Retained `(server_id, created_by_user_id, request_id)` identity is checked after
current actor authorization but before current target lookup. Exact target and
normalized-reason replay returns the original row without a second mutation;
different input or another active command conflicts. A replay of a later-revoked
row reports that row and cannot reapply moderation. Ban audit is user-scoped and
survives membership deletion; role assignments and temporary mutes cascade with
the removed incarnation.

One transaction inserts `ServerBan`, deletes the membership, advances
`Server.access_version` once, and stages one `servers.membership_changed.v1`
outbox row. Its unchanged payload contains `server_id`, `user_id`, the removed
`membership_id`, `present: false`, `access_version`, `actor_id`, and `changed_at`.
Audit reasons remain solely in the ban table. Session closure on failure rolls
back all four effects. A redemption ordered before the ban may return existing
membership, which the subsequent ban removes; a redemption ordered after commit
fails the existing ban check before creating membership or consuming a use.

Revocation locks the active server before reading current actor authority and
locking the same-server ban by its retained ID. Any current owner, administrator,
or ban-members moderator may revoke a ban; neither its original creator nor the
deleted target's hierarchy limits this operation. The first transition writes
the paired revocation timestamp and actor, with time no earlier than creation.
An authorized repeat preserves the first audit, including after rejoin or a
replacement ban. A foreign or unknown ID remains non-discoverable. Commit
precedes the response, and failed writes or commits roll back both audit fields.

Revocation changes no membership, assignments, mutes, invitation uses, access
version or outbox rows. No existing access is restored by changing ban audit:
the user must redeem a still-valid invitation. Redemption's server-first fence
orders its active-ban check with revocation: before revocation it fails without
a use; after commit it may create a new incarnation, current default assignment,
use count, version increment and ordinary membership-present event atomically.
The original ban-creation retry still returns its revoked row rather than
removing the new membership. The retained ban ID prevents a delayed revocation
from lifting a different, newer ban.

```mermaid
sequenceDiagram
    actor Moderator
    actor Member as Banned user
    participant Gateway
    participant Servers
    participant DB as PostgreSQL
    participant Worker as Existing outbox worker
    participant Broker as RabbitMQ
    participant Communications
    participant Notifications
    Moderator->>Gateway: POST server bans with user and request ID
    Gateway->>Servers: Validated current session and trusted actor
    Servers->>DB: Lock active server, authorize, check retry and target hierarchy
    Servers->>DB: Commit ban, membership deletion, version and removal intent
    Servers-->>Gateway: 201 committed or 200 exact replay
    Gateway-->>Moderator: Retained ban result
    Note over Servers,DB: Fresh access denies membership; invitation redemption shares this fence.
    Worker->>DB: Claim committed intent
    Worker->>Broker: Publish stable membership_changed event, present=false
    Broker->>Communications: Existing removal consumer closes user's local sockets
    Broker->>Notifications: Versioned removal deactivates read scope
    Note over Worker,Notifications: At-least-once delivery; API success does not await consumer completion.
    Moderator->>Gateway: DELETE server bans by retained ban ID
    Gateway->>Servers: Validated current session and trusted actor
    Servers->>DB: Lock active server, authorize actor, lock scoped ban
    Servers->>DB: Commit paired revocation audit, or checked unchanged replay
    Servers-->>Gateway: 200 retained revoked ban
    Gateway-->>Moderator: First revocation audit
    Note over Servers,DB: Revocation adds no membership, version or event.
    Member->>Gateway: Redeem a valid invitation
    Gateway->>Servers: Validated user and invitation bearer
    Servers->>DB: Lock server then invitation; recheck validity and active ban
    Servers->>DB: Commit new membership, default role, use, version and join intent
    Servers-->>Gateway: 201 new membership incarnation
    Worker->>DB: Claim committed join intent
    Worker->>Broker: Publish membership_changed event, present=true
    Broker->>Notifications: Project new membership at its committed version
```

This adds no migration, runtime setting or consumer. The publisher can retry a
stable event after failure, and broker downtime delays downstream cleanup.
Rolling back endpoint code retains committed bans, revocations, removals, joins and
pending events; it does not compensate completed moderation or membership changes.

## Moderation audit log

`community/moderation_audit.py` owns current-page authorization and opaque cursor
policy. `moderation_audit_repository.py` resolves server-scoped anchors and reads
immutable entries newest first by `(occurred_at, id)`. The public router returns
stable user and resource UUIDs only, through Gateway, with `Cache-Control: no-store`.
Every continuation repeats active membership plus owner, administrator, or
`ban_members` authority before any cursor lookup.

Mute and ban creation/manual revocation stage an audit row in the same existing
PostgreSQL transaction as the moderation transition. Actor and target are stable
user UUIDs, so later membership deletion cannot erase history. A revocation appends
another action; natural mute expiry appends nothing. Terminal server deletion
explicitly removes its audit rows before deleting the server root.

Communications remains authoritative for message authorship and committed message
deletion. Its transactional outbox publishes the strict, content-free
`communications.message_deleted_by_moderator.v1` event. Servers consumes it on a
dedicated durable work queue, validates the complete versioned shape, and inserts
under a unique source-event constraint. Exact or concurrent duplicates become
no-ops; conflicting reuse is invalid, and transient failures remain pending for
retry. A known channel must belong to the stated server, while an absent channel is
allowed for delayed delivery after channel cleanup.

```mermaid
flowchart LR
  moderation["Servers mute or ban transaction"] -->|same transaction| audit["Servers moderation audit"]
  messages["Communications moderator deletion"] -->|transactional outbox| broker["RabbitMQ"]
  broker -->|at least once| consumer["Servers audit work queue"]
  consumer --> audit
  clients["Web and Android"] -->|Gateway GET| audit
```

Migration `0015_moderation_audit` backfills only mute and ban actions that can be
reconstructed from retained Servers rows. It cannot infer historical message
moderators. The [v1 contract](contracts/moderation-audit-v1.md) defines the exact
HTTP/event shapes, privacy exclusions, rollout, and forward-only rollback policy;
the [decision record](adr/0012-moderation-audit-en.md) explains ownership and tradeoffs.

## Ownership transfers

`community/ownership_transfers_router.py` exposes the protected proposal,
pending-read, and decision routes below the existing Gateway `/api/v1/servers`
prefix. Gateway supplies the current user identity. The router owns strict HTTP
shapes and no-cache responses; `community/ownership_transfers.py` owns proposal
authorization, participant privacy, lifecycle, replay, and terminal-decision
policy; `community/ownership_transfer_repository.py` owns the SQLAlchemy
transaction. The [public contract](../README-en.md#ownership-transfers) and
[ownership-transfer decision](adr/0015-ownership-transfer-lifecycle-en.md) are the
canonical behavior records.

A proposal retains stable source and target user IDs for audit but binds its
receiver to `target_membership_id`. The service locks the active server first,
then resolves current membership incarnations and the retained transfer row. This
shared fence serializes proposals and resolutions with bans, joins, and role
writers. It returns an exact live replay for the same owner and target, conflicts
with another valid pending target, and cancels stale pending state before a new
proposal or a non-actionable response. The database's single-pending guard remains
the final concurrency backstop.

Pending reads do not become a member-discovery API: only the current owner or the
exact current target can see a valid proposal, and a pending read after target
departure remains a non-disclosing 404. Resolution first identifies the retained
target user. If that user's pending target membership is no longer current, the
service cancels the audit and returns the lifecycle 409 before requiring a current
membership. An accept or reject otherwise requires the exact current target
membership. A missing, foreign, inaccessible, or actor-not-target transfer is
hidden behind the same 404. An exact repeat of an accepted or rejected decision
is a checked replay; an opposite decision conflicts and makes no second state
change.

Acceptance is one PostgreSQL transaction. It switches `Server.owner_membership_id`,
retains the outgoing membership, removes only its explicit higher-role assignments,
and ensures its hierarchy-zero base-role assignment. It leaves the incoming owner's
existing assignments intact, records the accepted audit state, increments the
server-wide access version once, and stages one existing
`servers.permissions_changed.v1` intent. Rejection and cancellation only record
their terminal audit state. They do not modify ownership, roles, the access
version, or the outbox. Navigation summaries expose the owner membership ID as a
current presentation field, not an authorization lease.

`moderation_repository.py` cancels a pending transfer targeting the membership
being banned before deleting that membership, inside the same server-fenced
transaction. If the retained target later resolves that proposal, the lifecycle
result is 409 rather than a concealed 404; other actors still cannot discover it.
The cancellation helper is also the maintained ownership boundary for a future
membership-departure workflow; DIS-210 does not add a separate departure endpoint.
The retained transfer audit is not deleted when a target membership disappears.

The outbox publication boundary is unchanged. A committed acceptance proves only
the local ownership, role, version, audit, and intent transition. The existing
publisher may deliver the stable event later or retry it after failure; no route
promises consumer refresh, socket eviction, or a downstream completed action.

## Role administration

Role creation, catalog, hierarchy reordering, default selection, permission replacement, member
role assignment and removal, role deletion, and privileged member reads use the
existing protected `/api/v1/servers` Gateway path. Gateway supplies the
authenticated identity. `community/roles.py` owns mutation policy;
`community/member_reads.py` owns read authorization, snapshots, and presentation;
`community/role_repository.py` persists role data and bounded read projections.
The common role shape and authority contract are recorded in
[ADR 0007](adr/0007-role-administration-contract-en.md), and public request and
response contracts are in the
[README](../README-en.md#roles-and-permissions). The server-wide access version
and permission-invalidation intent are defined in
[ADR 0006](adr/0006-role-access-versioning-en.md).

Creation locks the active server row before reading the actor's membership or
current grants. After any lock wait it rechecks current authority: the owner or
an `administrator` grant bypasses the grant ceiling, while a `manage_roles`
member must already hold all five initial grants. Under this server-first
fence, persistence appends at `max(hierarchy_position) + 1`, flushes the role
before its five grant rows, and leaves the service to commit both together
before returning success. A failed transaction leaves neither half behind.

A created role starts at version 1, is non-default, and is not assigned to any
membership. Creation leaves the bootstrap `Member` role, current default,
assignments, `Server.access_version`, and outbox unchanged; no migration or
event is needed for this operation.

Catalog reads require current membership in an active server but no management
grant. The service checks membership before resolving a cursor. Persistence
selects at most `limit + 1` roles in `(hierarchy_position, id)` order, then loads
the explicit grants for only the returned page in one bounded query. This keeps
the requested page size based on role rows and avoids a query per role. Each
role's `is_default` value is derived from the `default_role_id` read from the
active server for that request; later reads may reflect a changed default
without changing the role's version. Pages are current reads, not a snapshot
spanning requests. Each page also returns the current `Server.access_version`
as a decimal string. Consumers compare it across pages and restart when it
changes, because a reorder or deletion can move the UUID anchor.
The UUID cursor is an ordering position rather than an authorization token, and
catalog results expose no membership, profile, or assignment-audit data. Create,
catalog, default-selection, permission-replacement, and member-listing routes
keep successful and expected error responses out of shared caches with
`Cache-Control: no-store`; Gateway retains its existing session and ingress
error boundary.

### Role hierarchy reordering

`PUT /api/v1/servers/{server_id}/roles/order` moves one positive-position role
immediately before another, or to the weakest slot. The active server row is the
first mutation fence. The service then rechecks membership and current role
authority, compares the catalog's observed `access_version`, and locks the
complete same-server role hierarchy in stable order. Position zero is the fixed
base role and is never a target or reference.

The owner may move any positive role. For every non-owner, the minimum positive
position among their current assignments is the hierarchy ceiling. The target
and requested reference must both be strictly weaker. A `manage_roles` actor
without `administrator` must additionally hold every explicit server grant and
be able to delegate every channel-rule permission on all crossed roles. These
checks prevent reordering from becoming a route around the existing delegation
ceiling.

Persistence permutes the existing positive position values, preserving gaps. It
parks the target in a free positive slot and shifts crossed rows one at a time,
so PostgreSQL's non-deferrable per-server unique constraint is never transiently
violated. A real move increments every affected `Role.version`, advances
`Server.access_version` once, and stages one `servers.permissions_changed.v1`
outbox row in the same transaction. An already-satisfied relative position is a
checked no-op. The response contains the moved role and committed server
revision; clients reload the versioned catalog for every shifted row.

### Member-by-role listing

`GET /api/v1/servers/{server_id}/roles/{role_id}/members` returns a bounded
`200` page from a Servers-owned read. The service checks active-server
membership and owner, `administrator`, or `manage_roles` authority before
resolving the scoped role and then the cursor. Enumeration does not apply the
mutation grant ceiling.

Cursor validation joins the requested role assignment to a current membership
in the same server. The page query then joins explicit `MembershipRole` rows to
current `Membership` rows and selects only `membership_id` and `user_id`.
It orders by membership UUID and fetches at most `limit + 1` rows, so it can
derive `next_cursor` without a total count or per-member query. The existing
`ix_membership_roles_server_role_membership(server_id, role_id, membership_id)`
index supports the scope, ordering, and forward cursor; this endpoint adds no
schema or index.

Default-role selection is not itself an assignment; join processing writes the
selected default as an explicit assignment for a new membership. Membership
departure removes that incarnation's assignments, so a later join with a new
membership UUID does not restore them. Each page repeats authorization and reads
current assignments independently. A concurrent change may invalidate
a cursor with `422 {"detail":"Invalid role member list cursor"}`; clients restart
from the first page. Pages are not a snapshot or an authorization lease. The
read does not change assignments, role/default state, access versions, or
outbox rows.

### Current member and role reads

The bodyless `GET /api/v1/servers/{server_id}/members` and
`GET /api/v1/servers/{server_id}/members/{membership_id}/roles` routes are
mounted beside the existing community router under the protected Gateway
prefix. `community/member_reads_router.py` validates the bounded query and
passes only Gateway's trusted actor ID. `community/member_reads.py` authorizes
that actor before resolving a cursor or selected membership. Roster enumeration
admits current owners, explicit administrators, and members with `manage_roles`
or `ban_members`. Selected-member role and permission-detail reads remain limited
to owner, administrator, or `manage_roles` authority, as does member-by-role listing.
The mutation grant ceiling is not a read restriction. Roster entries remain identity-only;
ban-only access never discloses privileged role metadata. A missing, suspended, or
inaccessible server and a nonmember actor return the same server 404. The
selected membership is looked up inside that server after authorization, so
foreign, departed, or old-incarnation IDs remain a non-disclosing member 404.
Successes and expected Servers validation, identity, and domain errors carry
`Cache-Control: no-store`; Gateway session and ingress failures keep their
existing contract.

Each request uses one session from the existing operation-scoped session
factory. The service begins a transaction and sets PostgreSQL
`REPEATABLE READ READ ONLY` before its first data query. Actor membership and
authority, target and cursor resolution, identity, server revision,
assignments, ownership, grants, and mute state then share that snapshot. The
service rolls the transaction back in `finally` on success, error, or
cancellation, releasing the connection without changing engine-wide isolation,
acquiring the mutation fence, or writing audit or outbox state.
`SET TRANSACTION` configures repeatable-read and read-only behavior before any
data query. PostgreSQL establishes the snapshot at the first
non-transaction-control statement, which is the first actor-data query here;
all later repository reads in the transaction use that same snapshot. Data
reads remain the maintained SQLAlchemy repository queries. See the
[PostgreSQL 17 isolation documentation](https://www.postgresql.org/docs/17/transaction-iso.html#XACT-REPEATABLE-READ).

Both endpoints accept a page limit from 1 through 100, defaulting to 50, and a
bounded opaque cursor. Membership pages request at most `limit + 1` rows in
ascending `(joined_at, id)` order and reuse
`ix_memberships_server_joined_at_id`; unassigned members remain in the page.
Assignment pages request at most `limit + 1` role UUIDs in ascending order
using the `MembershipRole` primary key ordered by
`(membership_id, role_id)`. Their cursor anchor must still be assigned to that
same target membership and server. These page queries keep result
transfer bounded. The complete permission union is a separate database
`DISTINCT` projection over all current assignments, returning no more than
the fixed eleven-name allowlist to Python; the union is not truncated to the
current role-ID page. Active mute expiry uses
`ix_member_mutes_server_membership_expires_at` and returns no reason or audit
data. The number of data queries stays fixed as page sizes grow; none is issued
per returned member or role. No migration or index change is needed.

The read revision is serialized as a canonical positive signed-64-bit decimal
string. Every continuation reauthorizes its actor, then checks endpoint, server,
actor membership incarnation, selected target where applicable, and revision.
A compatible-version mismatch returns 409 before scoped anchor resolution;
an invalid or missing scoped anchor returns 422. Membership discovery remains
a current paginated enumeration: no roster lock or frozen snapshot survives
between requests. The access version detects versioned changes, not every
possible membership change; a disappeared anchor requires a restart. The
selected-member response carries the complete current grant presentation on
every page, while assigned role IDs are complete only after every compatible
page through `next_cursor: null` has arrived. Natural mute expiry can change
eligibility at an unchanged revision. Neither a revision match nor completed
paging grants a time-independent authorization lease.

### Member read and refresh flow

The sequence keeps read snapshots separate from the existing assignment
mutation transaction. The post-mutation read is a new request and new snapshot:

```mermaid
sequenceDiagram
    actor Client as Authorized role manager
    participant Gateway
    participant Servers
    participant PostgreSQL
    Client->>Gateway: GET /api/v1/servers/{id}/members
    Gateway->>Servers: Request with trusted actor identity
    Servers->>PostgreSQL: Read-only snapshot; authorize and page memberships
    PostgreSQL-->>Servers: Current page and access_version string
    Servers-->>Gateway: Member page
    Gateway-->>Client: Member page with next_cursor
    Client->>Gateway: GET /api/v1/servers/{id}/members/{membership_id}/roles
    Gateway->>Servers: Request with trusted actor identity
    Servers->>PostgreSQL: New read-only snapshot; authorize and read assignments
    PostgreSQL-->>Servers: Role-ID page and complete presentation
    Servers-->>Gateway: Selected-member page
    Gateway-->>Client: Selected-member page with next_cursor
    Client->>Gateway: Existing PUT or DELETE member-role mutation
    Gateway->>Servers: Request with trusted actor identity
    Servers->>PostgreSQL: Commit assignment, access_version, and outbox intent
    PostgreSQL-->>Servers: Mutation commit
    Servers-->>Gateway: Mutation acknowledgement
    Gateway-->>Client: Mutation acknowledgement
    Client->>Gateway: Fresh GET /api/v1/servers/{id}/members/{membership_id}/roles
    Gateway->>Servers: Request with trusted actor identity
    Servers->>PostgreSQL: New read-only snapshot
    PostgreSQL-->>Servers: Committed assignment and current presentation
    Servers-->>Gateway: Refreshed member page
    Gateway-->>Client: Refreshed member page
    Note over Client,PostgreSQL: Refresh failure or cancellation does not undo the commit or authorize an automatic mutation retry.
```

### Default-role selection

`PUT /api/v1/servers/{server_id}/default-role` accepts a body containing only
the required `role_id` UUID and returns the existing unwrapped `RoleResponse`
with status `200`. The role service takes the same active-server row lock before
checking current membership and the actor's explicit grant union. It checks
selection authority before resolving the same-server target: the current owner
and a member with `administrator` may select any role, while a `manage_roles`
member may select only a role whose explicit grants are a subset of that
member's current union. After a lock wait, the service uses fresh server,
membership, grant, and target state. Repeating the current choice succeeds only
after these checks run again.

The selection repository helper flushes only `Server.default_role_id`; the
operation-scoped session commits before the router returns success and rolls
back unexpected persistence failures. Existing membership assignments,
role versions, `access_version`, and the outbox remain unchanged. The
invitation-redemption adapter holds the same server lock before it reads the
default and writes a new membership's explicit `MembershipRole`, so a join
ordered before a selection gets the old role and a join ordered after gets the
new role. The redemption commit keeps that assignment, its access-version
increment, and the usual `servers.membership_changed.v1` outbox intent
together, as documented in [ADR 0003](adr/0003-invitation-redemption-en.md). The
event projects membership presence; selection creates no event and does not
change permissions for existing members.

The existing deferred composite `fk_servers_default_role` constraint protects
the current same-server default as a final database guard. To remove it, an
administrator first selects a replacement; selection changes only future-join
policy and leaves existing assignments intact.

`DELETE /api/v1/servers/{server_id}/roles/{role_id}` accepts the last observed
role `version` in a strict JSON body and returns an empty `204` only after
commit. After acquiring the active server's mutation fence, the service reads
current membership and authority before resolving the same-server role. Owners
and administrators bypass the limited-manager grant ceiling; a `manage_roles`
member may delete only a role whose explicit grants are all in the actor's
current grant union. The service rejects the selected default before checking
the role version, so the default-role `409` wins when both conflicts apply.
An absent or foreign target remains a non-disclosing role `404` after the
membership and authority checks.

Deletion and default selection share the server-first fence. If a selection
commits first and makes the target the default, deletion returns the protected
default `409`. If deletion commits first for a non-default target, a waiting
selection receives the absent-role `404`. Invitation redemption uses the same
fence when assigning the current default to a new membership. Any assignment
mutation must cooperate with this fence; the scoped role lock and restrictive
foreign keys remain persistence guards.

The repository locks and refreshes the scoped target role after the server
fence, then uses set-based deletes for its assignments and explicit grants
before deleting the role row. These explicit deletes satisfy the RESTRICT
foreign keys; the deferred same-server default constraint remains a backstop.
Other roles and assignments are untouched, overlapping grants remain
effective, and hierarchy positions are not compacted. No affected-members
query or per-assignment application loop is needed. A large deletion can hold
the server lock longer while PostgreSQL removes its child rows.

Every committed deletion advances `Server.access_version` once and stores one
`servers.permissions_changed.v1` outbox intent in the same transaction,
regardless of how many assignments or grants were removed. The outbox payload
uses the committed server version, authenticated actor ID, and one UTC
`changed_at` instant. A flush or commit failure rolls back the row cleanup,
version, and intent together. Fresh access-provider requests read the committed
role state; an in-flight decision can still reflect its earlier snapshot.
The common worker maps `changed_at` and selects permission-change rows when it
starts with RabbitMQ settings. A committed intent can remain pending while the
broker is absent or unavailable, retry/progress is outstanding, or routing and
confirmation have not completed. Publication progress does not promise
downstream consumption, active socket eviction, or unread refresh. Role deletion
adds no migration, dependency, environment setting, or Gateway route.

### Member role assignment

The bodyless `PUT` and `DELETE`
`/api/v1/servers/{server_id}/members/{membership_id}/roles/{role_id}` routes
grant or remove one role from a current membership incarnation. The actor comes
from Gateway's trusted identity. A current owner or member with `administrator`
may manage the assignment; a member relying on `manage_roles` must also hold
every explicit grant on the target role in their own current grant union. Role
names, hierarchy position, creator identity, and global staff status do not
provide authority.

`community/roles.py` locks the active server before checking authority or
resolving targets. It checks the actor first, locks the actor and target
membership rows in stable UUID order, then locks the scoped role and assignment.
After each potentially blocking lock it rechecks current authority; it checks
the target role's grant ceiling again before writing or accepting a no-op.
Foreign and departed membership IDs are not resolved globally, and membership
is checked before the role so unauthorized callers cannot discover target data.

An existing assignment on PUT or an absent assignment on DELETE is a checked
`200` no-op. It does not rewrite assignment audit data, advance the version, or
stage an outbox row. A real transition writes or deletes only the requested
membership-role pair, increments `Server.access_version` once, and stages one
`servers.permissions_changed.v1` outbox row in the same PostgreSQL transaction.
The bounded response contains `server_id`, `membership_id`, `role_id`,
`assigned`, and the committed `access_version`; it is returned only after commit.
Neither `Role.version`, role grants, hierarchy, nor the selected default changes.
The default role is not an implicit assignment to current members, and another
assigned role continues to supply any overlapping grants.

Every later authoritative access query reads current assignments and combines
their explicit grants, so it observes a committed change without a separate
permission cache. The access-version field describes the committed state; it is
not a lease for an in-flight request. An assignment event has the minimal
payload `server_id`, `access_version`, `actor_id`, and canonical UTC
`changed_at`.

The integrated baseline maps this event through the shared publisher. The
application lifespan starts that worker only when the existing RabbitMQ
settings are present, so publication is a conditional later attempt after the
transaction commits. DIS-182 adds no publisher implementation, dependency,
environment setting, or migration. The HTTP response reports the PostgreSQL
commit only; it does not promise broker confirmation, consumer refresh, or
socket eviction. The routes use `Cache-Control: no-store` for success and
expected errors, including malformed UUID paths.

```mermaid
sequenceDiagram
    actor Client
    participant Gateway
    participant Servers
    participant DB as PostgreSQL
    participant Access as Next access decision
    participant Worker as Shared outbox worker
    participant Broker as RabbitMQ
    Client->>Gateway: PUT or DELETE role assignment
    Gateway->>Servers: Request with trusted actor identity
    Servers->>DB: Lock server, authorize, scope and recheck targets
    Servers->>DB: Change pair, increment access_version, stage outbox intent
    DB-->>Servers: Commit assignment, counter and intent
    par API response
        Servers-->>Gateway: 200 follows database commit
    and next fresh access decision
        Access->>Servers: Read current authoritative access
        Servers->>DB: Read membership and current role-grant union
        DB-->>Servers: Current committed state
        Servers-->>Access: Current access decision
    and optional later publication
        opt RabbitMQ configured and worker started
            Worker->>DB: Claim committed permissions_changed row
            DB-->>Worker: Pending outbox intent
            Worker->>Broker: Attempt routed publication
        end
    end
    Note over Gateway,Broker: HTTP success reports the database commit; publication and consumer effects are separate.
```

### Permission replacement

Permission replacement uses
`PUT /api/v1/servers/{server_id}/roles/{role_id}/permissions` with the complete
explicit grant set and the current role version. The service locks the active
server first, then rechecks current membership and authority after any wait.
Only after the actor passes the base authority check does it resolve the target
role inside that server. A manage_roles-only actor must hold both the role's
current grants and the desired grants in their current assigned-role union.
The service checks the supplied role version before accepting an identical set;
it also prevents removing administrator from a role assigned to the actor's
current membership, even for the owner or an actor with another administrator
role.

For an identical set, the operation commits its checked transaction without
changing grant rows, `Role.version`, the role edit timestamp,
`Server.access_version`, or the outbox. For a real replacement, the repository
replaces only the target role's grants, increments `Role.version` and the
server-wide `Server.access_version` once, and inserts one
`servers.permissions_changed.v1` outbox row in the same transaction. The
common role response is prepared from the locked role/default state and returned
only after commit. Role version is the optimistic revision for one role;
`Server.access_version` is the conservative server-wide invalidation version.
Unassigned roles and edits whose grants overlap another role still advance the
server version once, avoiding member enumeration and effective-grant diffs.

The existing internal channel-access provider reads the committed role grants
on each authoritative query, so current assignees observe a replacement on
their next access decision. A commit is not a lease for a query already in
progress and does not evict an open socket or promise client refresh.

```mermaid
flowchart LR
  gateway["Gateway · trusted actor"] -->|"PUT role permissions"| service["community/roles.py"]
  service -->|"server-first lock and checks"| database["PostgreSQL transaction<br/>role grants · Role.version<br/>Server.access_version · CommunityOutbox"]
  database -->|"commit"| service
  service -->|"200 common role object"| gateway
  access["Internal channel-access provider"] -->|"fresh current-grant query"| database
  database -->|"committed outbox row"| publisher["Existing CommunityOutboxPublisherWorker"]
  publisher -->|"asynchronous, at-least-once delivery"| broker["RabbitMQ"]
```

This path adds no permission-event consumer. Publication can be delayed or
repeated after a broker or process failure; the HTTP success reflects the
Servers database commit, not delivery or downstream completion.

## Channel role overrides

`channel_permissions_router.py` owns strict HTTP shapes;
`channel_permissions.py` reuses current role-management policy and the server-first
mutation fence; `channel_permission_repository.py` replaces the scoped rows and
stages the ordinary access invalidation. `access_repository.py` supplies the SQL
predicates shared by navigation, single-channel decisions, visibility pages and
manager delegation checks. The general repository reexports established access
entrypoints for existing callers without adding another workflow layer.

The [v1 contract](contracts/channel-role-overrides-v1.md) defines hierarchy precedence,
owner/admin bypass, manager ceilings, the independent persistent channel revision,
HTTP shapes and rollback. The [short ADR](adr/0011-channel-role-overrides-en.md)
explains the alternatives. A real edit commits rules, channel revision, access
version and one ordinary outbox row together. A clear never resets the revision.
Role assignment, default selection, deletion and permission replacement also
check channel-rule powers for limited managers.

Navigation filters channels in SQL and preserves persisted positions, including
gaps. Categories retain their existing visibility/ordering contract. The internal
text page gates on ordinary server visibility or a genuinely visible channel,
independently of the cursor, while filtering each row before the limit.
Current members still use membership-only navigation watches to learn restoration.

## Channel mention discovery

`community/mention_options_router.py` exposes the bodyless selector below the
existing protected Gateway prefix. `mention_options.py` owns scoped cursor and
paging policy; `access_repository.py` reuses DIS-366's current author authorization
and recipient visibility predicates. Authorization and the bounded page share one
read-only repeatable-read transaction, with rollback on every exit. User references
are enriched by App through Users; Servers returns no profile or privileged roster
data. Role discovery and the everyone hint require the server-level mass grant or
owner/administrator bypass. The existing administrative directory remains privileged.
The [selector contract](contracts/channel-mention-options-v1.md) owns schemas,
pagination limits, lifecycle and the real Gateway/provider verification path.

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
`ix_channels_server_text_created_at_id` keyset index. Channel exceptions are evaluated by these reads; role-management writes, caching,
events and mutations remain outside this read-only boundary.

The `manage_messages` decision requires a text channel and current membership in
its owning server. Ordinary members need both visibility and an explicit moderation
grant, which may come from different assigned roles; sending permission is not
required. Owners and administrators bypass those grants, never server scope,
membership, or channel kind. The existing query evaluates all of these conditions
in one SQL statement without caching, so a removed permission, assignment, or
membership is reflected by the next request. Its positive `access_version` describes
the queried snapshot, not a lease against subsequent changes.

The `add_reactions` decision uses the same text-channel, current-membership,
active-server, owner/administrator and visibility policy as `manage_messages`,
with its own independent explicit grant. It does not require `send_messages` and
is not restricted by temporary mutes. The grant and visibility may come from
different assigned roles. Single-channel success/error shapes and internal service
authentication remain unchanged. Communications owns reaction state and delivery;
Servers provides only the current authorization snapshot.

Migration `0011_add_reactions` widens the permission CHECK without changing stored
grants or bootstrap defaults. Its downgrade refuses remaining reaction grants
without deleting data. Readiness verifies its exact revision and validated permission
vocabulary. See the [migration guide](../README-en.md#migrations) for image sequencing
and the DIS-322 App compatibility prerequisite before assigning new grants.

Migration `0017_mention_everyone` widens the permission CHECK to include `mention_everyone`.
This single server-level permission authorizes both `@role` and `@everyone` mentions.
Its downgrade refuses remaining grants transactorially. Readiness verifies the
exact revision and validated permission check.

`POST /internal/v1/channel-mention-decisions` tells Communications which mentions
the author may use and which channel members may receive them (DIS-366).
Author sending authority is checked against active membership, text channel kind,
channel role overrides, and mutes; failure yields `404 {"allowed": false}`.
Recipient visibility is evaluated in the same read-only snapshot, where recipient
mutes do not restrict visibility. Mentions are subject to a 1,000 distinct user
quota per message: individual mentions are prioritized, mass mentions are evaluated
in order of appearance, and any mass mention exceeding the quota degrades entirely
to `plain_text`. Candidate expansion is capped at 1,001 in PostgreSQL using a lateral
join to detect excess without unbounded row loading. Transient operational errors
from Servers must be distinguished by Communications from `plain_text` decisions.
See the [v1 mention decisions contract](contracts/channel-mention-decisions-v1.md).

Communications uses the `manage_messages` decision only for deleting another
author's message; it owns author checks, message state, and deletion. Servers
never accepts a client assertion of moderation authority or a message author's
identity as proof.

The `role_permissions` vocabulary is extended by migration `0004_manage_messages`,
which grants nothing automatically and refuses a downgrade while moderation grants
remain. Role assignment and editing continue to use the existing permission model.

La decisión `connect_voice` exige un canal de voz y, para miembros ordinarios,
`view_channels` junto con `connect_voice`. Propietario y administrador conservan
su excepción de permisos, nunca del tipo de canal. El resultado usa el contrato
existente con `text_channel: false`; la versión describe el estado consultado,
no un permiso permanente. Véase la [decisión de entrada a voz](adr/0004-voice-channel-admission-en.md).

`connect_voice` and `speak` both require a voice channel and, for ordinary
members, `view_channels` plus the requested grant. Owners and administrators
bypass those explicit grants, never the channel kind. A current member mute is
an additional predicate for `send_messages` and `speak`, applied after those
grant shortcuts so even owners and administrators remain restricted. It does
not affect `view_channels`, `connect_voice`, or `add_reactions`. PostgreSQL evaluates
the exclusive `expires_at > clock_timestamp()` boundary in the same statement as membership,
grants, and channel kind; the decision is current at that statement, not a lease.
See the [voice admission decision](adr/0004-voice-channel-admission-en.md) and
[temporary member mute decision](adr/0014-temporary-member-mutes-en.md).

## Role access versioning contract

Current decisions use the union of allowlisted grants on roles explicitly assigned
to the current membership incarnation, combined with scoped channel allow/deny
rows. For each channel permission, the strongest assigned role with an explicit
decision wins; absent rules inherit to the next lower role, position zero is
evaluated last, and the server grant union applies only when no role decides.
No base-role assignment is synthesized. The owner membership and an `administrator` grant
bypass permission-specific grants, while membership, server scope, channel kind,
and suspension still apply. A leave and later rejoin has a new membership ID and
does not regain the old role assignments; suspension filters access without
deleting that membership or its role state.

Real role-permission replacements, member-role assignments and removals,
hierarchy reorders, and permitted non-default deletions advance the shared `Server.access_version` once
and commit one `servers.permissions_changed.v1` intent in the same transaction.
Checked no-ops and uncommitted mutations do neither. DIS-216 implements mute
event production and the shared publisher path; DIS-178, DIS-182, and DIS-190
add the permission-replacement, assignment/removal, and role-deletion
producers. The complete mutation matrix, wire contract, and delivery limits are
in
the [role access versioning decision](adr/0006-role-access-versioning-en.md).
DIS-277 adds read-only member and assignment snapshots that expose the same
server revision as a decimal string; they do not change mutation acknowledgements
or event payloads. Cursor, expiry, and consistency limits are recorded in the
[role administration contract](adr/0007-role-administration-contract-en.md). The
[member read and refresh sequence](#member-read-and-refresh-flow) shows how a
fresh read follows the existing mutation commit.

## Observability

Servers writes structured logs, correlates them by request, and can export
traces. The [README](../README-en.md#observability) lists the log members, the
level meanings and every setting; this section records where each concern lives
and why.

### Log pipeline

`app/core/log_config.py` installs one handler on the root logger that writes
each record as a single JSON object to standard output. Uvicorn installs its own
text handlers before it imports the application, so the application factory
removes them and lets those loggers propagate; server, access and service lines
therefore share one format and one `LOG_LEVEL`. The factory configures logging
from the process environment before the first request, and the lifespan repeats
it with the fully loaded settings so a value from `.env` also applies.

`DEBUG` is applied to the `app` logger tree only. The root logger never goes
below `INFO`, because third-party debug output is wire-level detail whose
content Servers cannot vouch for.

Use cases report a completed change through `log_action` in
`app/core/action_log.py`. Services call it **after** the transaction commits and
only when state really changed, so one line means one durable change: idempotent
replays, no-op saves and rolled-back attempts stay silent. Its fields are
identifiers and small outcome values. Reasons, names, tokens, links and message
text are never passed to it, and the access-log filter removes query strings.
The internal access-decision endpoints log at `DEBUG` only, since Communications
and Notifications call them for every message.

### Request correlation

`RequestIdMiddleware` in `app/core/request_context.py` is the outermost
application middleware, so rejections by the gateway-credential check and the
forbidden-word guard are logged and answered with the identifier too.

```mermaid
sequenceDiagram
    participant Gateway
    participant Servers
    participant Communications
    Gateway->>Servers: request with X-Request-ID
    Note over Servers: accept ^[A-Za-z0-9._-]{8,128}$ or generate a UUID,<br/>bind it for the duration of the request
    Servers->>Communications: message-report target read with the same X-Request-ID
    Communications-->>Servers: metadata
    Servers-->>Gateway: response with X-Request-ID
```

The identifier lives in a context variable that is reset when the request ends,
so it cannot leak into the next request handled by the same worker. An unhandled
error is logged once with the identifier and then re-raised; the `500` body is
still produced by the framework's outermost error handler, which runs outside
this middleware, so that one response carries no `X-Request-ID` header.

The RabbitMQ consumer binds a delivery's AMQP `correlation_id`, when it passes
the same check, while the delivery is handled. Servers sets **no**
`correlation_id` on the events it publishes. Every publication is made by the
outbox worker after the request has ended, and `community_outbox` has no column
for metadata: its `payload` is the published payload itself and the event
envelope is fixed at `id`, `type`, `occurred_at` and `payload`. Carrying the
identifier from the request to the publication therefore needs a schema
migration and is not implemented.

Servers has no WebSocket endpoints; the middleware passes non-HTTP scopes
through unchanged.

### Tracing

`app/core/tracing.py` owns OpenTelemetry. `OTEL_EXPORTER_OTLP_ENDPOINT` in the
process environment is the only switch. Without it the `Tracing` object is
inert: no tracer provider, exporter or thread is created and no library is
patched. The standard `OTEL_*` variables are read by the SDK from the process
environment, which is why the settings field is not populated from `.env`: a
value there would enable tracing in Servers while the exporter itself saw no
endpoint.

When enabled, one application instance owns one tracer provider, passed
explicitly to each instrumentation rather than registered globally:

| Boundary | Instrumentation | Scope |
| --- | --- | --- |
| Inbound HTTP | FastAPI/ASGI, wrapping the whole middleware stack | This application; `/livez` and `/readyz` excluded |
| Outbound HTTP | httpx | The Communications client only |
| PostgreSQL | SQLAlchemy, on the application engine | Statements of that engine; the outbox `LISTEN` connection is not traced |
| RabbitMQ | aio-pika | Process-wide publish and consume; trace context travels in AMQP headers |

The inbound span is the parent of the database and outbound spans of the same
request, and the active span's identifiers are added to each log line. Spans
record the request path without its query string and statement text without
bound values. Export happens on a background thread with a bounded queue, so an
unreachable collector drops spans instead of delaying requests. Shutdown removes
the process-wide patches and flushes pending spans after the engine is disposed.

The Datadog daily gauges in `app/integrations/datadog.py` are an independent
exporter with their own settings and are not part of tracing.

## Persistence and lifecycle

Servers owns the `discordia_servers` PostgreSQL database. API operations use the
runtime identity and a fresh scoped session; Alembic uses a separate migration
identity. Importing modules must not connect to PostgreSQL, and application
startup must not call `create_all()` or apply migrations.

The application owns one reusable engine and disposes it during shutdown.
`/livez` reports process health without external I/O. `/readyz` checks PostgreSQL
with a bounded timeout. Readiness requires exactly `0020_merge_investigation_indexes`,
preserving every independent migration history, plus scoped channel-rule
foreign keys/checks/indexes, the forbidden-word schema, moderation-report and moderation-audit schemas
with their per-target investigation indexes,
the independent typed channel revision, the existing required tables/indexes and
category/channel position constraints, and
the settings column types, nullability/defaults, positive-version check and exact
validated outbox vocabulary, the custom emoji table constraints and columns,
plus the exact validated thirteen-name role-permission CHECK. A forged revision stamp or same-named weaker check
does not establish compatibility. Catalog reads and connection cleanup share the
existing deadline and safe unavailable response.

The settings migration preserves old rows and supplies defaults. An unchanged
old binary requires revision 0009, so rollout must stop/drain it before migration
and compatible-image startup. Downgrade locks settings roots and outbox rows
before checking for populated banners, revisions above 1 or retained new events;
any such state refuses rollback without losing data. Prefer a forward repair.
The [migration guide](../README-en.md#migrations) records operator sequencing.

## Community event delivery

The delete request removes the channel row and commits a tombstone plus one
`servers.channel_deleted.v1` outbox event. When RabbitMQ is configured, the
background worker attempts publication and schedules failed attempts for retry.
The transport requires broker routing confirmation for a successful call, but
a configured attempt can still fail, and the delete response does not report
that later outcome or consumer progress. The receipt consumer binds one durable
queue to `communications.channel_history_deleted.v1` and
`notifications.channel_state_deleted.v1`; it validates the original event ID
against Servers' outbox before marking either owner complete. See the
[deletion event decision](adr/0002-channel-deletion-events-en.md).

Administrative server deletion uses the same outbox publisher and durable receipt
consumer with distinct versioned contracts. Its accepting transaction makes the
server inaccessible and removes Servers-owned data before returning; remote cleanup
is deliberately asynchronous. The retained operation closes only after matching
`communications.server_history_deleted.v1` and
`notifications.server_state_deleted.v1` receipts reference the exact
`servers.server_deleted.v1` event. See
[the terminal server deletion decision](adr/0008-server-deletion-events-en.md).

The shared publisher sends `servers.membership_changed.v1` and
`servers.permissions_changed.v1`, plus the envelope-only-time
`servers.settings_changed.v1`. Application lifespan starts the integrated
worker only when the existing RabbitMQ settings are present. It claims due
mapped rows, canonicalizes payload timestamps, and publishes with persistent,
mandatory routing and publisher confirms; failed attempts remain eligible for a
later retry. This is a conditional publication attempt, not a guarantee that a
consumer applies the event.

The mute payload retains the target membership and user, affected
`send_messages` and `speak` permissions, restriction state, optional effective
deadline, actor, change time, and access version defined in ADR 0014. Role
permission replacement, assignment/removal, and deletion use the smaller
invalidation payload `server_id`, `access_version`, `actor_id`, and `changed_at`; it
contains no mute-specific recipient, restriction, or expiry fields. The shared
event type does not make those fields part of a role payload. Notifications
does not consume permission-change events. Compatible Communications instances
requery local text/voice resources and navigation watches on server-wide notices;
text delivery also makes a fresh Servers decision before emitting content. Broker confirmation does not prove
consumer refresh or socket eviction.

### Publication is woken by the commit

The worker does not poll while idle. A trigger on `community_outbox` notifies on
insert, PostgreSQL delivers the notification at commit, and
`app/db/outbox_wake.py` holds one dedicated `LISTEN` connection that wakes the
worker. The notification is a hint, not the record of work: the worker still
claims rows from the table, wakes on every (re)connection of the listener, and
keeps a safety sweep. Rows that become due without an insert (a rescheduled
publication, or an event written for a future instant) are covered by reading
the earliest pending `available_at` once when the worker goes idle.

### Live events for connected clients

Servers also records `servers.live_dispatch.v1` rows through the same outbox.
Each carries the exact object a client receives, the audience allowed to receive
it, and the server's `live_seq`, written in the transaction that changes the
data (`live_events.record_live_event`, called while the server row lock is held
so the sequence increases in commit order). Communications relays the payload
unchanged to its connected session sockets; Servers stays the only authority for
the data and for who may see it.

Role administration records these events, all addressed to every member:

| Event | `data` | Recorded when |
| --- | --- | --- |
| `server.role.created` | `role` | A role is created |
| `server.role.updated` | `role`, `access_version` | A permission replacement really changes the grants |
| `server.role.deleted` | `role_id`, `access_version` | A role is deleted |
| `server.role.reordered` | `roles` (`id`, `hierarchy_position`, `version` of every positive role), `access_version` | A reorder really changes the order |
| `server.default_role.selected` | `role_id` | The default pointer really changes |
| `server.member.roles_updated` | `user_id`, `membership_id`, `role_ids`, `access_version` | A role is really assigned or removed |

Channel-tree changes (category creation, channel creation, edit, move and
deletion, and a reorder that really changes the order) record one
`server.navigation.changed` event with only `order_version`. Navigation is
filtered per viewer and carries per-viewer capability hints, so the event names
no channel and each client re-reads its own authorized tree once in response.

Membership changes record two events. `server.member.joined` or
`server.member.removed` (`user_id`, `membership_id`) goes to every member so
open member lists can re-read. `server.joined` or `server.left` (`server_id`)
goes only to the affected user's own sockets so their server list follows on
every device; it carries no server sequence, because the recipient may not hold
that server's scope. Creating a server records `server.joined` for its creator.
Emoji uploads and deletions record `server.emojis.changed` with no data.

Moderation and administration record content-free events for the readers of
each list, so a recipient re-reads it through its own authorized request:

| Event | Audience | Recorded when |
| --- | --- | --- |
| `server.bans.changed` | permission `ban_members` | A ban is created or revoked |
| `server.reports.changed` | permission `ban_members` | A report is created or resolved |
| `server.invitations.changed` | permission `create_invites` | An invitation is created or revoked |
| `server.forbidden_words.changed` | permission `manage_messages` | The list really changes |
| `server.ownership_transfer.changed` | the outgoing owner and the candidate only | A proposal is created, cancelled, rejected or accepted |
| `server.member.mute_updated` | every member | A mute starts or ends |

An accepted transfer also records `server.navigation.changed`, because every
member's tree shows the owner. A mute's natural expiry has no request to attach
an event to, so creating a mute also stores its expiry announcement with
`available_at` set to the deadline; the outbox worker publishes it when due and
a manual revocation deletes it. That scheduled row carries no sequence, since
its number would be assigned now but delivered behind newer events.

`role` is the same object the HTTP role endpoints return. A command that changes
nothing (a repeated assignment, an already-selected default, an already-satisfied
order) records no event. `access_version` is the server revision after the
change, so a client can keep presenting a current revision without a read.

Two internal endpoints behind the runtime service credential answer delivery-time
questions and return identifiers only:

- `POST /internal/v1/user-server-scopes` lists a user's active memberships with
  each server's `live_seq`.
- `POST /internal/v1/server-audience-decisions` returns which of up to 500
  candidate users currently hold one permission, or can currently view one
  channel. Owners and administrators are included, as on the guarded HTTP read.

Live events repeat state the tables already hold. They are published
non-mandatory because, with no Communications process bound, there is no socket
to deliver to and reconnecting clients re-read. A payload above 16 KiB is stored
as `data: null`, which is delivered as a request to re-read. The contract is
[realtime gateway v1](../../discordia-infra/docs/contracts/realtime-gateway-v1.md).

## Invitation management

`POST` and `GET /api/v1/servers/{server_id}/invitations` create links and list active
manageable metadata. `DELETE /api/v1/servers/{server_id}/invitations/{invitation_id}`
revokes an existing link. Current inviters manage their own links; current owners and
administrators manage all. `community/invitations.py` keeps that policy independent of
HTTP and SQLAlchemy, using the concrete adapter in `community/repository.py`.

Only a token hash is stored. Mutations lock the server before the invitation and
commit before success; redemption uses the same order. Invitation management
needs no broker, schema migration, or new dependency. See the [invitation decision
record and walkthrough](adr/0001-server-invitations-en.md) for the API, alternatives,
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
decision. See the [redemption decision](adr/0003-invitation-redemption-en.md).

## Voluntary membership departure

`community/membership_router.py` exposes the current user's minimal membership
snapshot and an exact-incarnation departure command. `community/memberships.py`
owns the self-only and owner rules; `community/membership_repository.py` owns the
shared server lock and persistence. Suspended members may leave. A retry against
an old membership ID cannot remove a later rejoin. The existing ownership helper
cancels a pending transfer targeting the departing incarnation; role assignments
and mutes cascade without deleting invitations or message history.

```mermaid
sequenceDiagram
    participant Client
    participant Gateway
    participant Servers
    participant DB as Servers PostgreSQL
    participant Worker as Existing outbox worker
    participant Broker as RabbitMQ
    participant Consumers as Communications instances / Notifications
    Client->>Gateway: Read own membership; DELETE exact membership ID
    Gateway->>Servers: Current authenticated user
    Servers->>DB: Lock server, recheck own incarnation and owner
    alt Current owner's own target
        Servers-->>Client: 409 without mutation
    else Current non-owner's own target
        Servers->>DB: Cancel target proposal, remove membership, version + outbox
        DB-->>Servers: Commit
        Servers-->>Client: 204
        Worker->>DB: Claim committed membership event
        Worker->>Broker: servers.membership_changed.v1, present=false
        Broker->>Consumers: Independent durable deliveries
        Note over Client,Consumers: 204 does not prove socket eviction or read cleanup
    else Unknown or obsolete target
        Servers-->>Client: 204 without mutation
    end
```

Communications currently closes all user sockets, including other communities;
Users login sessions remain valid. Notifications deactivates the removed scope
and deletes its reads. Socket eviction depends on event delivery, and outgoing
chat delivery can continue during that delay. The [departure decision](adr/0009-voluntary-membership-departure-en.md)
records the API, retry, concurrency and rollout limits. No new schema or setting
is needed; the existing publisher and consumer contracts are reused.

## Global server creation metrics

Staff reads `GET /api/v1/servers/admin/metrics?start_date=YYYY-MM-DD&end_date=YYYY-MM-DD`
through Gateway. The bounded UTC aggregation reuses the existing creation index and
includes retained suspended/deleted roots. Membership is not a filter and no other
service's database is accessed. Existing timestamps supply complete creation history.
No new migration is required.

Optional backend-only `DATADOG_SITE` / `DATADOG_API_KEY` enable a five-minute export of
daily global creation gauges. Provider failure does not gate requests or readiness.
See the [shared metric contract](../../discordia-infra/docs/contracts/global-metrics-v1.md)
and [Datadog setup](../../discordia-infra/docs/observability/datadog.md) for the 90-day
period contract, dashboard, configuration and real Gateway verification.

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

### Total membership history

The same authorized read returns `total_members` alongside first joins.
`server_metrics_repository` counts current membership through its server index
after successful bootstrap/join/departure/ban changes, in the existing server
lock and transaction. Bootstrap records its creation-day baseline; later
transitions sample the database clock after lock acquisition.
The `(server_id, day)` snapshot key supports bounded range reads plus one prior
row; reads carry unchanged days forward without scanning all retained history.
Coverage is independent of first joins and cannot be rewritten by runtime.
Terminal purge removes snapshots; they contain no user identifiers. The canonical
contract defines end-date stock semantics, unknown coverage and ordered rollout.

## Forbidden words

Servers owns a versioned list per server. Current owners and administrators read
and replace it through Gateway; the active-server fence serializes replacement
with authority and lifecycle changes. Communications reads committed snapshots
through a separately authenticated internal endpoint. The [contract](forbidden-words.md)
describes validation, concurrency and deployment.

## Custom emojis

`community/custom_emojis.py` owns each server's catalog of at most 50 immutable
emojis (name `^[A-Za-z0-9_]{2,32}$`, PNG/WebP/GIF up to 5 MiB). Any current member
reads it; uploads and deletions require the owner, `administrator` or the new
`manage_emojis` grant. `custom_emojis_router.py` validates the multipart name and
the fully decoded image before the service locks the server. Uploads reuse the
settings media sequence: a fenced precheck (authority, then capacity, then name),
rollback, immutable upload, and a fenced final recheck before the insert. Common
rejections therefore never upload a file; a lost race can orphan one immutable
object, which is not compensated.

Deletion removes only the catalog row. Communications keeps message tokens
`<:name:id>` and stored reactions unchanged; its `POST /internal/v1/custom-emoji-decisions`
call rejects only new custom reactions. See the
[custom emoji contract](contracts/custom-emojis-v1.md).
