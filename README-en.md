> English translation of [`README.md`](README.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# discordia-servers

Owns Discordia community servers, membership, channels, roles, and permissions.

See [Architecture](docs/architecture-en.md) before adding modules or cross-service
contracts.

The accepted [server settings v1 contract](docs/adr/0010-server-settings-contract-en.md)
defines the owner/admin settings API, atomic saves, independent revisions and live
metadata refresh. Atomic name/icon/banner saves, capability/admission revisions
and settings outbox publication are implemented. Settings socket delivery and
platform integration remain pending. See the [settings implementation guide](docs/server-settings.md)
for supported requests, rollout limits and isolated Gateway/provider verification.
Migration `0010_server_settings` supplies banner/revision storage and projections.

The [moderation audit v1 contract](docs/contracts/moderation-audit-v1.md) defines
the protected newest-first catalog and the content-free Communications event used
to retain committed moderator message deletions. Servers remains the authority for
catalog access and never exposes reasons, profiles, or deleted message content.

## Public-profile communities in common (DIS-24)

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
[canonical public-profile contract](../discordia-infra/docs/contracts/public-profile-v1.md).
This change adds zero migrations, environment variables and dependencies.

## Requirements

- Python 3.13
- `uv` 0.12.5 or compatible
- PostgreSQL 17

## Setup

```bash
cp .env.example .env
uv sync --locked --all-groups
```

The application and readiness probe use the runtime identity configured through
`DATABASE_USER` and `DATABASE_PASSWORD`. Alembic uses the separate
`DATABASE_MIGRATION_USER` and `DATABASE_MIGRATION_PASSWORD` identity. Both share
`DATABASE_HOST`, `DATABASE_PORT`, and `DATABASE_NAME`. The example targets the
database port published by `discordia-infra`; Compose injects its internal address.
`HEALTH_READINESS_TIMEOUT_SECONDS` only controls the dependency probe deadline.

The internal channel-access provider uses `INTERNAL_SERVICE_AUTH_HEADER` for the
HTTP header name and the required, single-line `INTERNAL_SERVICE_CREDENTIAL`
for service authentication. The credential is shared only by approved runtime
services through `discordia-infra`; replace the example placeholder and never
commit the real value.

`POST /internal/v1/channel-access-decisions` is a separately mounted,
read-only endpoint for Communications and Notifications. It accepts either a
single-channel request (`user_id`, `channel_id`, optional `server_id`, and
optional `permission`) or a visibility page (`user_id`, required `server_id`,
`limit`, optional `cursor`). Single-channel permissions are `view_channels`,
`send_messages`, `connect_voice`, `speak`, `manage_messages`, `add_reactions`, and
internal-only `voice_participation`. The latter uses connection grants plus absence
of a moderation mute, independently of speak. It is not a stored role permission.
Communications subscription and history requests omit `server_id`; Servers derives it from the channel and, when
supplied, enforces that it matches. Servers evaluates current membership,
ownership, role grants, channel scope, and temporary moderation state for every
request. A current mute denies `send_messages` and `speak`; it does not deny
`view_channels`, `connect_voice`, or `add_reactions`.

Communications requests `permission: "manage_messages"` before deleting another
author's message. This decision requires a text channel and current membership.
Ordinary members need both `view_channels` and `manage_messages`, possibly from
different assigned roles; they do not need `send_messages`. Current owners and
administrators bypass role grants, but never membership, server scope, or channel
kind. Missing resources and denied permissions return the same
`404 {"allowed": false}` response. Servers decides moderation authority;
Communications owns message authorship and deletion.

Reaction authorization uses `permission: "add_reactions"` on that same internal
endpoint. Ordinary members need current membership, `view_channels` and
`add_reactions`, possibly from different assigned roles, on an active server's
text channel. Sending permission is unnecessary. Owners and administrators bypass
the explicit grants, never membership, server scope, suspension/deletion or channel
kind. Temporary mutes do not restrict reactions. Decisions are current query
snapshots, not leases; Communications owns storing and delivering reactions.

## Observability

### Logs

Every line the process writes to standard output is one JSON object. Uvicorn's
server and access lines go through the same formatter, so there is no second
format to parse.

| Member | Present | Content |
| --- | --- | --- |
| `timestamp` | always | ISO-8601 UTC with milliseconds, for example `2026-12-04T10:15:30.123Z` |
| `level` | always | `DEBUG`, `INFO`, `WARNING` or `ERROR` |
| `logger` | always | Logger name, for example `app.actions` or `uvicorn.access` |
| `message` | always | The rendered message |
| `service` | always | `servers` |
| `request_id` | while a request or correlated delivery is handled | See [request identifiers](#request-identifiers) |
| `trace_id`, `span_id` | while a span is active | Lowercase hexadecimal identifiers of that span |
| `exception` | when the line reports an exception | The traceback as one string |

Lines may carry further members holding identifiers and outcomes, such as
`server_id`, `actor_user_id` or `status`.

`LOG_LEVEL` selects the minimum level: `DEBUG`, `INFO` (default), `WARNING` or
`ERROR`, case-insensitive. A blank value means `INFO`; any other value stops
startup with a validation error. It is read from the process environment or
`.env`.

| Level | Meaning in this service |
| --- | --- |
| `ERROR` | A failure prevented the operation: an unhandled request error, an inbound event that could not be applied and stays pending |
| `WARNING` | An anomaly that did not: a rejected inbound event, a failed Communications read, a publication that will be retried |
| `INFO` | An action started by a user or the system took effect: one `app.actions` line per committed change, plus startup and access lines |
| `DEBUG` | Technical context at integration boundaries: internal access decisions, Communications reads, confirmed publications, applied deliveries, stored images |

`DEBUG` applies to this service's own `app.*` loggers. Libraries stay at `INFO`
because their debug output is wire-level detail that may contain payloads or
connection parameters.

Each completed server, category, channel, navigation-order, role, invitation,
membership, moderation, report, ownership-transfer, emoji, forbidden-word and
settings change writes one `INFO` line from `app.actions` after its transaction
commits.
Idempotent replays and requests that change nothing write none. The internal
access-decision endpoints that Communications and Notifications call for every
message log at `DEBUG` only.

Log lines hold UUIDs, counts and outcomes. They never hold e-mail addresses,
invitation tokens or links, credentials, authorization headers, request bodies,
message text, report or moderation reasons, or names typed by users. The access
line keeps the path and drops the query string, which carries search text.

### Request identifiers

The Gateway sends `X-Request-ID` with every request. Servers accepts a value
matching `^[A-Za-z0-9._-]{8,128}$`; a missing or different value is replaced by
a generated UUID. The identifier is added to every log line of that request,
returned in the `X-Request-ID` response header, and forwarded to Communications
on the message-report target read. A consumed RabbitMQ delivery whose AMQP
`correlation_id` passes the same check is logged under that identifier.

Events published by Servers carry no `correlation_id`; see
[Observability](docs/architecture-en.md#observability) in the architecture
document for the reason.

### Tracing

Tracing uses OpenTelemetry and exports OTLP over HTTP to any compatible
collector. It is **off** unless `OTEL_EXPORTER_OTLP_ENDPOINT` is set: without it
no exporter, background thread or library patch is created and no network call
is made.

| Variable | Default | Read by | Purpose |
| --- | --- | --- | --- |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | unset (tracing off) | Servers and the SDK | Collector base URL; spans are posted to `<endpoint>/v1/traces`. Must be `http` or `https` without embedded credentials, otherwise startup fails |
| `OTEL_SERVICE_NAME` | `discordia-servers` | Servers | `service.name` of exported spans |
| `OTEL_EXPORTER_OTLP_HEADERS` | unset | the SDK | Collector authentication headers; a secret, never logged |
| `OTEL_TRACES_SAMPLER`, `OTEL_TRACES_SAMPLER_ARG` | SDK default (`parentbased_always_on`) | the SDK | Sampling policy |

These are the standard OpenTelemetry names, and the SDK reads them from the
**process environment only**. They are not loaded from `.env`; export them in
the shell or the deployment environment:

```bash
OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318 uv run uvicorn app.main:app --host 127.0.0.1 --port 8002
```

When enabled, one request produces a server span with child spans for its
PostgreSQL statements and its outbound Communications call; RabbitMQ
publications and deliveries produce their own spans. `/livez` and `/readyz` are
not traced. Spans record statement text without bound values and the request
path without its query string. Spans are exported in the background, so an
unreachable collector does not delay or fail requests.

The Datadog daily gauges configured by `DATADOG_*` are a separate exporter and
are unaffected by these settings.

## Custom emojis (DIS-92)

Members read `GET /api/v1/servers/{server_id}/emojis`; the owner, administrators
and holders of the new `manage_emojis` grant upload (`POST`, multipart `name` +
PNG/WebP/GIF `image` up to 5 MiB) and delete them, up to 50 per server.
Communications checks new custom reactions with
`POST /internal/v1/custom-emoji-decisions`. See the
[custom emoji contract](docs/contracts/custom-emojis-v1.md). Migration
`0019_custom_emojis` adds the table and permission; no environment variables or
dependencies are added.

## Channel mention decisions

`POST /internal/v1/channel-mention-decisions` provides authoritative mention
authorization and recipient audience resolution for Communications (DIS-366).
See the [v1 API and policy](docs/contracts/channel-mention-decisions-v1.md).
It receives the author's `user_id`, `server_id`, `channel_id`, and between 1 and 20
mention targets (`user`, `role`, or `everyone`). Targets are deduplicated
preserving their first appearance.

The author must be a current member capable of sending in the text channel
(accounting for channel overrides and mutes). The server-level `mention_everyone`
permission authorizes both `@role` and `@everyone` mentions; owners and administrators
bypass this check. Recipient users and their source membership IDs are resolved in the same read-only snapshot based
on channel visibility (`view_channels`), where a recipient mute does not remove visibility.
Mentions are subject to a 1,000 distinct recipient ceiling: individual mentions take priority,
mass mentions are evaluated in order of appearance, and any mass mention that would
cause the union to exceed 1,000 distinct users degrades to `plain_text` in its entirety.
PostgreSQL expansion is capped at 1,001 candidates per mass target to detect excess
without unbounded row loading.

Migration `0017_mention_everyone` widens the `role_permissions` check constraint
and updates the catalog and `/readyz`. Downgrade transactorially refuses to proceed
if any `mention_everyone` grant remains.

## Channel mention selector

`GET /api/v1/servers/{server_id}/channels/{channel_id}/mention-options` gives
current channel writers minimal visible user references or permitted role IDs
and names. Each bounded page reuses the mention sending/visibility policy; this
read does not open the administrative directory or authorize a later message.
See the [selector contract](docs/contracts/channel-mention-options-v1.md) for
schemas, lifecycle, client fixtures and the isolated real Gateway runner.
No new migrations, environment variables or dependencies are required.

## Channel role overrides

Per-role exceptions can allow or deny access in one channel without changing the
role elsewhere. See the [v1 API and policy](docs/contracts/channel-role-overrides-v1.md)
and [short decision record](docs/adr/0011-channel-role-overrides-en.md). Navigation and
both internal access-provider forms apply the same rule; existing text delivery
also needs the compatible Communications image. Editors are separate App work.

Migration `0012_channel_role_overrides` follows the main baseline
`0011_add_reactions`. It adds one scoped rule table and an independent persistent
channel edit revision. Drain old Servers writers before migration; readiness
requires the new objects and validated checks. No new environment variable or
dependency is required. Downgrade refuses retained rules or any advanced channel
revision, including after clearing rules: prefer forward repair after use.
The independent metrics migration history on dev must be reconciled at integration
before deployment; do not erase either history or treat this work branch as that merge.

## Moderation reports

Current members create user or accessible server-message reports at
`POST /api/v1/servers/{server_id}/moderation/reports`. Current owners, explicit
administrators, and members with `ban_members` list pending reports and mark them
`reviewed` or `dismissed` through the same route family. Every response is
non-cacheable. The [v1 report contract](docs/contracts/moderation-reports-v1.md)
defines strict public shapes, retry identity, pending-target uniqueness, cursor
ordering, safe errors, retained identifiers, and the internal Communications
metadata decision.

Set `COMMUNICATIONS_BASE_URL` to the compatible internal Communications origin to
enable new message reports. Servers uses `COMMUNICATIONS_TIMEOUT_SECONDS` and the
existing `INTERNAL_SERVICE_AUTH_HEADER`/`INTERNAL_SERVICE_CREDENTIAL`; it sends no
reason, reporter identity, content, or permission claim. If the origin is absent or
unavailable, user reports and moderator review remain operational while new message
reports fail closed. Nonlocal origins require HTTPS.

## Migrations

Apply migrations before starting the service:

```bash
uv run alembic upgrade head
uv run alembic check
```

Migration `0005_category_name_uniqueness` precedes the suspension revision. It
adds one exact normalized category name per server. The migration stops when existing rows contain duplicate
`(server_id, name)` pairs; it deliberately does not rename or delete those
rows, so resolve them explicitly before retrying. Roll back the application
before downgrading to `0004_manage_messages`; the downgrade removes
only the category-name constraint.

Migration `0006_server_suspension` follows that category revision and adds nullable
suspension audit state and the `servers.access_changed.v1` outbox vocabulary.
`/readyz` requires this revision. Apply it before deploying the staff suspension
endpoints or an outbox publisher that can emit the new event. It neither deletes
community content nor grants new role permissions. To roll back from it, first
reactivate every server and handle retained access-change events according to the
deployment retention plan; its downgrade intentionally fails while either remains.

Migration `0007_member_mutes` follows the suspension revision and adds the
membership-scoped mute table and current-decision index. `/readyz` requires this
revision. It adds no configuration variable or dependency; its downgrade removes
only mute history after the newer schema revisions remain in place.

Migration `0008_server_deletion` adds the terminal server audit fields, retained
`server_deletions` operations, and `servers.server_deleted.v1` outbox vocabulary.
Deploy the Communications and Notifications consumers before enabling the Servers
producer, then apply this migration before starting the new Servers image. Its
downgrade is permitted only before any terminal server or deletion event exists;
after a deletion, recovery is forward-only.

Migration `0009_channel_ordering` follows the server-deletion revision. It adds a
positive `servers.order_version`, zero-based category positions per server, and
zero-based channel positions per `(server_id, category_id)`, treating null as the
General group. Existing rows are backfilled losslessly in their prior
`(created_at, id)` order; the migration does not create a General category or change
any channel's category. Apply it before deploying code that writes positions because
the new columns become non-null and `/readyz` requires both ordering constraints. Its
downgrade retains every category, channel, and placement, but necessarily discards
manual order and the concurrency revision.

Migration `0010_server_settings` adds nullable `banner_url`, positive bigint
`settings_version` defaulting to 1, and the `servers.settings_changed.v1` outbox
vocabulary. Existing active and terminal roots retain their previous data.
`/readyz` requires this exact revision, compatible settings columns/defaults,
validated settings/version and outbox checks, and all previously required objects.
The new event type is admitted in storage; name saves stage it and the existing
worker selects it when broker settings are configured. No new environment
variable is required.

Drain/stop old Servers processes before applying this migration, then start the
compatible image: the old binary requires exactly `0009_channel_ordering` and
cannot remain ready against the new schema. Ship terminal image-reference cleanup
with the schema/read projections before enabling future settings writers/clients.
Those writers must also wait for their required event consumers.

Prefer forward repair after settings edits. Before a schema downgrade, stop
settings writers and retire outstanding edit forms. Downgrade refuses any
non-null banner, settings revision above 1, or retained settings-event row,
including published/failed rows. It never deletes intents to make rollback pass.
An allowed downgrade removes only the new columns/check and restores the previous
event vocabulary; names/icons and provider bytes remain. See the
[media/data contract](docs/contracts/server-settings-media-v1.md#schema-rollout-and-rollback-owned-by-dis-304).

Migration `0011_add_reactions` follows `0010_server_settings` and widens only
`ck_role_permissions_permission`. It grants nothing to existing roles and leaves
new-role/bootstrap baseline grants unchanged. `/readyz` requires the exact new
revision and a validated permission CHECK with the complete eleven-name vocabulary,
in addition to the existing schema checks. A revision stamp alone is insufficient.
There are no new environment variables or dependencies.

Drain/stop the old Servers image before migrating, then start the compatible image:
the old binary requires exactly revision 0010. Deploy Servers before a Communications
consumer begins requesting `add_reactions`. Web/Android role and member validators
must accept the new name before granting it in communities used by those clients;
that App compatibility is owned by DIS-322. The role administration UI is separate.

To roll back, stop writers and explicitly remove every `add_reactions` grant through
the existing role-permission API before downgrading to `0010_server_settings` and
starting the old image. Downgrade refuses remaining reaction grants transactionally,
without deleting them or changing the revision. Prefer forward repair after use.

Migration `0015_moderation_reports` follows the merged metrics/channel-override
head `0014_merge_channel_overrides`. It adds empty report storage, retained retry
identity, validated target/review invariants, newest-first lookup, and concurrent
pending-target uniqueness. `/readyz` requires the table, all three indexes, and all
five validated checks. Apply it before starting this image; deploy the compatible
Communications metadata decision before enabling message-report clients.

The migration does not invent historical reports or copy message content. Its
downgrade is allowed only before the first report is retained. After use, preserve
the evidence and schema, roll back client exposure if necessary, and use forward
repair rather than a destructive downgrade. The new Communications settings are
runtime-only and do not change migration identity or expose the internal credential.

Integration revision `0016_merge_reports_words` preserves both independent
`0015_moderation_reports` and `0015_forbidden_words` histories. Deploy and verify
this single merged head; do not rewrite either applied migration to linearize them.

Migration `0015_moderation_audit` follows the merged channel-override and metrics
history at `0014_merge_channel_overrides`. It adds an append-only server-scoped
audit table, backfills only reconstructable mute and ban actions, and grants the
runtime role bounded table access. Drain old Servers writers before migrating so
every later local moderation action and its audit entry commit together. No new
environment variable or dependency is required.

Readiness requires the exact revision, table shape, source-event uniqueness,
action/source-shape checks, and newest-first index. Deploy the compatible Servers
consumer before enabling the Communications message-deletion producer. Once any
history exists, downgrade refuses to erase it; keep the schema and use forward
repair. Historical message deletions are intentionally not backfilled.

Integration revision `0018_merge_moderation_audit` preserves the independent
`0015_moderation_audit` history beside `0017_mention_everyone`. `/readyz`
requires this single merged head plus every moderation-report and audit object.
Drain old Servers writers, migrate, then start the compatible image; do not
rewrite either branch to linearize it. A downgrade below the merge must pass
both branches' own refusal rules, so retained reports or audit history keep the
schema in place and require forward repair.

Migration `0019_investigation_indexes` follows `0018_merge_moderation_audit` and
adds two additive, non-unique indexes for staff dossiers:
`(target_user_id, created_at, id)` on `moderation_reports` and
`(target_user_id, occurred_at, id)` on `moderation_audit_entries`. It changes no data.
Its downgrade drops only those two indexes. No new environment variable or
dependency is required.

Integration revision `0020_merge_investigation_indexes` joins it with the
independent `0019_custom_emojis` history without rewriting either branch. `/readyz`
requires this single merged head plus both investigation index definitions and the
custom emoji objects, so migrate before starting the compatible image. A downgrade
below the merge must pass both branches' own rules: retained custom emojis or
`manage_emojis` grants refuse it.

Revision `0021_live_dispatch` adds `servers.live_seq` (constant default `1`, no
table rewrite) with its positive check, and admits `servers.live_dispatch.v1` in
the outbox event check. `/readyz` requires this head, the column, its check and
the widened vocabulary, so migrate before starting the compatible image. Its
downgrade deletes only undelivered live-dispatch outbox rows, which repeat state
the tables already hold, then restores the previous check and drops the column.
No new environment variable or dependency is required.

Revision `0022_outbox_notify` adds a statement-level `AFTER INSERT` trigger on
`community_outbox` that calls `pg_notify('community_outbox', '')`. PostgreSQL
delivers it only when the inserting transaction commits, and one dedicated
listening connection per process wakes the publisher, so an idle process issues
no periodic outbox query. `/readyz` requires this head and the enabled trigger.
`RABBITMQ_POLL_INTERVAL_SECONDS` keeps its name but now sets only the safety
sweep (default 30 seconds); a deployment that still sets it to `1` keeps polling
every second. The downgrade drops only the trigger and its function.

Generate a revision after adding or changing models:

```bash
uv run alembic revision --autogenerate -m "change description"
```

## Run

```bash
uv run uvicorn app.main:app --host 127.0.0.1 --port 8002
```

The Docker environment is managed by the `discordia-infra` repository.

Creating a server commits an initial `servers.membership_changed.v1` outbox event
for its owner. Migration `0003_owner_membership_backfill` queues the same projection
input for owners of servers created before this behavior existed, allowing
Notifications to serve unread snapshots for both old and new communities.

Channel deletion commits an immediate access fence and a durable outbox row.
Local Compose supplies `RABBITMQ_*` settings so the background publisher can
send `servers.channel_deleted.v1`, `servers.membership_changed.v1`,
`servers.access_changed.v1`, `servers.permissions_changed.v1`, and
`servers.server_deleted.v1`, plus `servers.settings_changed.v1`, and Servers can
consume channel/server receipts from both data owners plus the strict
`communications.message_deleted_by_moderator.v1` audit event on its dedicated
durable work queue. Without broker settings the outbox remains
pending. The common worker maps and selects permission-change rows when it starts
with RabbitMQ settings; an intent can remain pending while the broker is absent
or unavailable, retry/progress is outstanding, or routing and confirmation have
not completed. The HTTP response never means a downstream projection or session
invalidation is already complete. See the
[deletion event decision](docs/adr/0002-channel-deletion-events-en.md).

The [role access versioning contract](docs/adr/0006-role-access-versioning-en.md)
also applies to role-permission changes. DIS-216 activates publication for
member mutes; DIS-178 adds the replacement producer, and DIS-190 adds deletion
intents selected by the same publisher. Assignment producers and permission-
change consumers remain pending.

Applying or manually revoking a member mute commits the mute state, increments
the server `access_version`, and adds a `servers.permissions_changed.v1` outbox
row in the same transaction. Broker publication is retried with a stable event
ID. Consumers must requery Servers; the event is an invalidation notice rather
than permission authority. The existing `RABBITMQ_*` settings publish this event,
so the mute, permission-replacement, and role-deletion producers add no
configuration variables. Member-mute payloads may carry `effective_until`;
role-replacement and deletion events use a separate server-scoped payload.

| Endpoint | Local process | Docker Compose |
| --- | --- | --- |
| Liveness | `http://127.0.0.1:8002/livez` | `http://127.0.0.1:18002/livez` |
| Readiness | `http://127.0.0.1:8002/readyz` | `http://127.0.0.1:18002/readyz` |
| OpenAPI | `http://127.0.0.1:8002/docs` | `http://127.0.0.1:18002/docs` |

Clients use the protected public base path
`http://127.0.0.1:18006/api/v1/servers` through the Gateway. They must not call
the direct Servers port or provide trusted identity headers themselves.
`GET /api/v1/servers` returns only the authenticated user's current servers,
newest membership first, in pages of up to 100. Pass the returned `next_cursor`
as `cursor` for the next page; a missing or foreign cursor is rejected. No
server names or membership lists are cached in the client as authority.
The [member discovery decision](docs/adr/0013-member-server-discovery-en.md)
explains pagination, cursor lifetime, and why this read needs no broker event.

### Ownership transfers

The current owner can propose transferring a server to one other **current
membership incarnation**. Clients submit the target's `membership_id`, rather
than only a stable user ID, so a user who leaves and later rejoins cannot accept
an earlier proposal. Gateway supplies the authenticated actor; request bodies
never supply an owner, source user, audit timestamp, or trusted identity.

`POST /api/v1/servers/{server_id}/ownership-transfers` accepts exactly:

```json
{"target_membership_id":"00000000-0000-4000-8000-000000000211"}
```

Only the current owner may propose. The target must be another current
membership in the same active server. A successful new proposal returns `201`;
an exact retry of the same still-pending proposal returns its retained audit with
`200`. A valid pending proposal for a different target returns
`409 {"detail":"Ownership transfer already pending"}`. Targeting the current
owner returns `422 {"detail":"Ownership transfer target must differ from owner"}`.
An absent, departed, or foreign target returns `404 {"detail":"Member not found"}`.
There is no manual-cancel endpoint and no public history listing.

Participants receive this unwrapped audit representation:

```json
{
  "id":"00000000-0000-4000-8000-000000000213",
  "server_id":"00000000-0000-4000-8000-000000000214",
  "from_user_id":"00000000-0000-4000-8000-000000000210",
  "to_user_id":"00000000-0000-4000-8000-000000000211",
  "target_membership_id":"00000000-0000-4000-8000-000000000212",
  "status":"pending",
  "created_at":"2026-10-14T12:00:00Z",
  "resolved_at":null
}
```

The possible states are `pending`, `accepted`, `rejected`, and `cancelled`.
`GET /api/v1/servers/{server_id}/ownership-transfers/pending` returns the current
pending audit only to the current owner or the exact target membership. Other
members, a missing proposal, and inaccessible servers receive the same
non-disclosing `404 {"detail":"Ownership transfer not found"}`. A pending-read
attempt after the target membership has departed also returns that `404`; it does
not expose the retained transfer audit.

Only the retained target user may ask to resolve a proposal, and an accept or
reject requires that user's exact current target membership:

```http
PUT /api/v1/servers/{server_id}/ownership-transfers/{transfer_id}
Content-Type: application/json

{"decision":"accepted"}
```

The body permits only `"accepted"` or `"rejected"`. Repeating the same terminal
decision returns the retained audit without another mutation. A different later
decision returns `409 {"detail":"Ownership transfer already resolved"}`. A
retained target whose target membership has disappeared causes the pending audit
to be cancelled before returning
`409 {"detail":"Ownership transfer no longer actionable"}`. The same retained
target receives that `409` for an already-cancelled proposal. An actor other than
the retained target, or an absent or other-server transfer, remains a
non-disclosing `404`.

Acceptance changes `owner_membership_id` once. The outgoing owner remains a
member, retains (or is restored to) the hierarchy-zero base-role assignment, and
loses only explicit higher-role assignments; the new owner keeps their existing
assignments. The same PostgreSQL transaction records the terminal audit,
increments `Server.access_version` once, and stages one existing
`servers.permissions_changed.v1` outbox row. Rejection, cancellation, and a
terminal replay do not change the owner, access version, role assignments, or
outbox. Navigation and server-list responses now include the current
`owner_membership_id` as presentation data; clients must still rely on a fresh
Servers authorization check for a later mutation.

Any pending proposal whose target membership is removed by a server ban is
cancelled in that same membership-removal transaction. The service also cancels
a stale proposal before returning the retained target's non-actionable `409`.
A transfer response confirms only the committed Servers transaction: the existing
outbox publisher may deliver the invalidation later, retry it, or remain pending
while RabbitMQ is unavailable. Every success and expected Servers validation,
authorization, and domain failure uses `Cache-Control: no-store`.

To exercise the flow with real Users sessions, Gateway routing, Servers state,
and an isolated Compose stack, run:

```bash
bash scripts/assert-ownership-transfer-contract.sh \
  /absolute/path/to/discordia-infra/.env.test \
  /absolute/path/to/discordia-infra/compose.test.yaml
```

The runner uses disposable fixtures and removes only its own temporary Compose
project. It demonstrates proposal, participant visibility, rejection,
acceptance, idempotent state, session rejection, and committed-state evidence;
it does not turn broker publication into a synchronous HTTP guarantee.

### Roles and permissions

The shared v1 role object and administration policy are in
[ADR 0007](docs/adr/0007-role-administration-contract-en.md). Servers owns the
policy. Role creation, the role catalog, member-by-role listing, current-member
enumeration and selected-member role reads, default selection, permission
replacement, member assignment and removal, and role deletion use the protected
Gateway path; client adapters must not call the Servers port directly or supply
trusted identity headers.

#### Create a role

`POST /api/v1/servers/{server_id}/roles` accepts exactly one field:

```json
{"name":"  Support Crew  "}
```

The name is trimmed at its printable outer spaces; capitalization and internal
spaces are preserved. It must contain 1–100 characters after trimming. Blank
names, controls or other non-printable characters (including at either edge),
non-string values, and extra fields are rejected with `422`. Equal names are
allowed, including `Member`; role IDs distinguish them.

The caller must be a current member of an active server. The current owner or a
member with the explicit `administrator` grant may create a role. A limited
manager must have `manage_roles` and already hold all five initial grants in
their current explicit grant union. A role name, display position, creator ID,
or platform staff status does not grant this authority.

Success returns `201` and the complete, unwrapped seven-field role object. The
new role is appended after the current maximum hierarchy position, starts at
version 1, and receives the bootstrap baseline in lexicographic order:

```json
{
  "id": "2a7c0df1-5bc3-48d3-94c1-0b771c001002",
  "server_id": "7a4e1543-7718-469d-8a54-28d19950ac71",
  "name": "Support Crew",
  "permissions": [
    "connect_voice",
    "create_invites",
    "send_messages",
    "speak",
    "view_channels"
  ],
  "hierarchy_position": 1,
  "version": 1,
  "is_default": false
}
```

Creation does not select the role as default or assign it to a member; those are
separate operations. It preserves the bootstrap `Member` role and its existing
assignments. The create request is not idempotent: each successful POST creates
a new role ID, even when its name matches an existing role. There is no
request-ID or exactly-once retry contract.

#### List roles

`GET /api/v1/servers/{server_id}/roles` returns `200` with `roles`, the current
decimal-string `access_version`, and `next_cursor`. An empty catalog is
`{"roles": [], "access_version": "1", "next_cursor": null}`.
Every current member of an active server may read the catalog without
role-management grants. Each item uses the same seven-field object shown above.
Responses contain role metadata and explicit grant names, not member
assignments, profiles, or assignment audit data.

`limit` defaults to 50 and accepts 1–100. Results are ordered by ascending
`hierarchy_position`, then role UUID. Pass the last role UUID from a page as
`cursor`; `next_cursor` contains that UUID only when another page exists, and
otherwise is `null`. Pages reflect current state independently rather than one
frozen snapshot. If the anchor is unknown, removed, or belongs to another
server, the API returns `422 {"detail":"Invalid role list cursor"}`; restart
from the first page. Each page repeats the access revision. If that value
changes while accumulating pages, discard the partial catalog and restart;
role reordering or deletion may have moved the UUID anchor.

#### Reorder the role hierarchy

`PUT /api/v1/servers/{server_id}/roles/order` accepts exactly:

```json
{
  "role_id": "2a7c0df1-5bc3-48d3-94c1-0b771c001002",
  "before_role_id": "2a7c0df1-5bc3-48d3-94c1-0b771c001003",
  "access_version": "12"
}
```

The target moves immediately before `before_role_id`; `null` moves it to the
weakest slot. This relative contract remains unambiguous when deletion has left
numeric gaps. Position `0` is the immutable base role and is outside the movable
positive hierarchy. Among positive positions, a smaller number is stronger.

The current owner may reorder any positive role. A non-owner must currently hold
`administrator` or `manage_roles`, have at least one positive assigned role, and
may affect only roles strictly below their strongest assigned role. They cannot
move that ceiling role, a stronger role, or place another role at or above the
ceiling. A manager without `administrator` must also be able to delegate every
crossed role's server grants and channel-rule powers.

The required `access_version` comes from the catalog. A stale value returns
`409 {"detail":"Role order version conflict"}` before target disclosure. A
real move preserves the existing set of numeric slots, increments every crossed
role's `version`, advances the server access revision once, and commits one
`servers.permissions_changed.v1` intent. A checked no-op changes none of them.
Success returns the moved common role object plus the committed decimal-string
`access_version`; clients then reload the catalog to reconcile every shifted
role.

Hierarchy is authoritative in two places. Existing moderation checks continue
to require the actor's strongest positive role to outrank the target. For a
channel permission, the strongest assigned role with an explicit allow or deny
wins; roles without that rule inherit to the next lower explicit decision, and
the server-level grant union is used only when no assigned role decides. The
base role is evaluated after every positive role. Owner/administrator bypass,
channel kind, visibility prerequisites, and mutes remain unchanged.

#### List members assigned to a role

`GET /api/v1/servers/{server_id}/roles/{role_id}/members` returns `200` with one
bounded page of explicit current assignments. Its optional `limit` defaults to
50 and must be between 1 and 100. Its optional `cursor` is a membership UUID
returned as `next_cursor`. Malformed UUIDs or values, and unknown query fields,
receive a safe `422` response.

The actor must first be a current member of the requested active server, then
must be its owner, hold an explicit `administrator` grant, or hold
`manage_roles`. This read does not apply the mutation grant ceiling: a limited
manager may list a role whose grants exceed the manager's own grants. The actor
identity comes from Gateway, not a request field. A role name or platform staff
status does not grant authority. A nonmember or inaccessible or suspended
server receives `404 {"detail":"Server not found"}`; a current member without
role-management authority receives `403 {"detail":"Missing required permission"}`.
The service checks authority before resolving the role or cursor. An authorized
request for a missing or foreign role receives `404 {"detail":"Role not found"}`.

Only explicit assignments joined to current memberships in this server are
returned. Default-role selection alone creates no assignment; a later join
receives the selected default as an explicit assignment. If a member leaves and
rejoins, the new membership UUID does not restore assignments from the old
membership incarnation.

The response contains only membership and user references. Each member object
has exactly `membership_id` and `user_id`:

```json
{
  "members": [
    {
      "membership_id": "00000000-0000-4000-8000-000000000001",
      "user_id": "00000000-0000-4000-8000-000000000002"
    }
  ],
  "next_cursor": null
}
```

Members are ordered by ascending membership UUID. The server fetches at most
`limit + 1` assignments to determine whether another page exists and returns
at most `limit` members. `next_cursor` is the last returned membership UUID
only when another row exists; otherwise it is `null`. An existing role with
no current assignments returns `{"members":[],"next_cursor":null}`.

The cursor must still identify an assigned, current membership in this server
and role. A missing, departed, unassigned, foreign-server, or other-role anchor
returns `422 {"detail":"Invalid role member list cursor"}` after the actor and
role checks. Restart from the first page. Each page rechecks authority and reads
current assignments independently; pages do not form a snapshot or an
authorization lease, so a change can invalidate a later cursor. Results omit
assignment audit fields, profiles, email, account and session state, private
content, and effective permissions.

Successes and expected Servers-owned identity, validation, and domain errors
use `Cache-Control: no-store`, including malformed path UUIDs. Gateway
session and ingress errors keep their existing contract. Listing changes no
assignments, role or default state, access versions, or outbox rows.

Verify this flow through the isolated real-Gateway contract runner. Set
`infra_dir` to the absolute path of your `discordia-infra` checkout:

```bash
infra_dir=/absolute/path/to/discordia-infra
bash scripts/assert-member-role-contract.sh \
  "$infra_dir/.env.test.example" \
  "$infra_dir/compose.test.yaml"
```

#### Select the default role for future members

`PUT /api/v1/servers/{server_id}/default-role` accepts exactly one required
UUID, `role_id`:

```json
{"role_id":"2a7c0df1-5bc3-48d3-94c1-0b771c001002"}
```

The role must belong to the requested server. The current owner or a current
member with the explicit `administrator` grant may select any role, including
one with no grants. A limited manager must have `manage_roles`, and every
explicit grant on the selected role must already be in that member's current
grant union. The service checks current membership and authority before it
looks up the target, then repeats those checks after waiting for the server
mutation lock. Role names, hierarchy position, creator ID, and platform staff
status do not grant authority.

Success returns `200` with the existing unwrapped seven-field role object and
`is_default: true`; it is the same representation used by the catalog. Selecting
the role that is already current is also a `200` after the same fresh checks.

```json
{
  "id": "2a7c0df1-5bc3-48d3-94c1-0b771c001002",
  "server_id": "7a4e1543-7718-469d-8a54-28d19950ac71",
  "name": "Support Crew",
  "permissions": ["send_messages", "view_channels"],
  "hierarchy_position": 4,
  "version": 1,
  "is_default": true
}
```

The operation changes only `Server.default_role_id`. It does not rewrite
existing member assignments, edit role grants, increment role or access
versions, or create an outbox event. A later invitation join uses the shared
server lock to receive one complete default choice: a join ordered before the
selection gets the old role, and one ordered after it gets the selected role.
The join transaction commits the new assignment, one access-version increment,
and the usual `servers.membership_changed.v1` outbox intent together. That event
projects membership presence; it is not a role-permission change event.
Redeeming an invitation as an existing member does not add the new default or
change that member's assignments. See the
[redemption decision](docs/adr/0003-invitation-redemption-en.md).

The existing deferred same-server `fk_servers_default_role` constraint keeps
the selected role from being deleted at commit and remains a final database
guard. To remove the current default, first select a replacement with this
endpoint. Selection changes future joins only; existing assignments remain
until the old role is deleted. The deletion request then removes those
assignments with the old role. This selection API adds no database migration or
environment variable.

Verify selection through the real Gateway and its subsequent invitation join
with the extended [role contract runner](scripts/assert-role-catalog-contract.sh).

#### Replace role permissions

`PUT /api/v1/servers/{server_id}/roles/{role_id}/permissions` replaces the
role's complete explicit grant set. The body has exactly these two fields:

```json
{
  "permissions": ["manage_messages", "view_channels"],
  "version": 7
}
```

`permissions` accepts only the allowlisted names: `add_reactions`, `administrator`,
`ban_members`, `connect_voice`, `create_invites`, `manage_channels`,
`manage_messages`, `manage_roles`, `send_messages`, `speak`, and
`view_channels`. The array is treated as a mathematical set, so input order
and duplicates do not change the result. An empty array removes every grant.
`version` must be the current positive signed-64-bit role version; strings,
booleans, and fractional numbers are not coerced. Unknown names, missing or
extra fields, and malformed values return `422`.

The current owner or a member with the explicit `administrator` grant may
replace any allowlisted set. A manager relying on `manage_roles` must already
hold both every current grant on the target role and every requested grant in
their current explicit grant union. Role names, display hierarchy, and global
staff status do not grant this authority. A member without owner,
administrator, or manage_roles authority, or a limited manager failing either
grant ceiling, receives `403 {"detail":"Missing required permission"}`.

If the target currently grants `administrator`, removing it returns
`409 {"detail":"Cannot remove your own administrator permission"}` when the
actor's current membership is assigned that role. This guard also applies to
the owner and to an actor holding a second administrator role. It does not
apply to an unassigned role or one assigned only to other members. An
authorized replacement returns `200` with the same seven-field role object
used by creation and catalog reads; its permission array is unique and sorted.
The role keeps its ID, name, position, default status, and assignments; the
route does not add channel overrides.
An authorized absent or cross-server target returns
`404 {"detail":"Role not found"}`; the missing, inaccessible, suspended, or
nonmember server result remains
`404 {"detail":"Server not found"}`. A stale version returns
`409 {"detail":"Role version conflict"}`.

After the server mutation lock, Servers rechecks current membership, authority,
the role, and the supplied version before deciding whether the set changed.
A real replacement advances `Role.version` and the server-wide
`Server.access_version` once and stores exactly one
`servers.permissions_changed.v1` outbox row atomically with the new grants.
This conservative invalidation also applies to an unassigned role or a change
whose grants overlap another role. An identical set preserves the role edit
timestamp, both versions, and outbox; a stale version conflicts even when the
requested set is identical.

Every assigned member sees the committed grants on their next authoritative
Servers access query. The existing internal channel-access provider reads those
current grants, so this route does not enumerate assignees or emit one event per
member. The role event payload contains only `server_id`, `access_version`,
`actor_id`, and `changed_at`. The existing outbox publisher delivers it
asynchronously and may retry the same event; broker delivery does not promise
immediate socket eviction, client refresh, or protection for an already-running
access decision. Rolling back the endpoint code does not undo committed grant
changes or delete pending outbox rows.

Role successes and expected body, path, domain, and trusted-identity responses
use `Cache-Control: no-store`. The existing Gateway session and ingress error
contracts remain in force; an invalid trusted user identity returns `401`.
Role permission replacement adds no configuration variables or migrations.
Verify the isolated real Gateway and Servers contract with:

```bash
bash scripts/assert-role-permissions-contract.sh \
  ../../../discordia-infra/.env.test.example ../../../discordia-infra/compose.test.yaml
```

#### Delete a non-default role

`DELETE /api/v1/servers/{server_id}/roles/{role_id}` requires a JSON body with
only the role's last observed positive version:

```json
{"version":4}
```

Use the `version` from the role object returned by the catalog. It must be a
strict JSON integer from 1 through 9,223,372,036,854,775,807; booleans,
strings, missing values, and extra fields are rejected with `422`. The actor
comes from Gateway identity, never from the request body.

The actor must be a current member of the requested active server. The current
owner or a member with the explicit `administrator` grant may delete any
non-default role. A limited manager must also hold `manage_roles`, and every
explicit grant on the target role must be in that member's current grant union.
Under the server mutation lock, Servers reads current membership and authority
before resolving the role. Role names, hierarchy
position, creator ID, and platform staff status do not grant authority.
There is no separate ban on deleting a non-default role assigned to the actor:
the service evaluates current authority before removing any assignments or
grants.

Success is an empty `204` response with `Cache-Control: no-store`, sent only
after the transaction commits. The operation explicitly removes the target
role's membership assignments and permission rows before deleting the role.
Other roles, memberships, and assignments remain. A permission also granted by
another role still applies, and hierarchy positions are not compacted.

After current membership, authority, and any manager grant-ceiling checks, a
target that is still the selected default returns
`409 {"detail":"Default role cannot be deleted"}`. Select a replacement
first. The current-default check takes precedence over a stale role version;
an otherwise eligible stale request returns
`409 {"detail":"Role version conflict"}`. An authorized request for an absent
or cross-server role returns `404 {"detail":"Role not found"}`. A retry that
still passes fresh membership and authority checks returns the absent-role 404
and creates no second version increment or outbox intent.

Each successful deletion advances `Server.access_version` once and stores one
`servers.permissions_changed.v1` outbox intent in the same transaction,
including for an empty or unassigned role. Its payload contains exactly the
four required keys: `server_id`, `access_version`, the authenticated `actor_id`,
and UTC `changed_at`. A fresh
Servers access decision observes the committed role removal, while an
overlapping grant from another role remains effective. The common worker maps
`changed_at` and selects permission-change rows when it starts with RabbitMQ
settings. A committed intent can remain pending while the broker is absent or
unavailable, retry/progress is outstanding, or routing and confirmation have
not completed. Pending status reflects publication progress; the event type is
mapped and selected. Publication does not promise downstream
consumption, proactive socket eviction, or unread refresh, and an in-flight
access decision may finish from its earlier snapshot. The set-based cleanup
keeps affected members out of Python, but
PostgreSQL holds the server mutation lock while it removes the child rows.

The extended [role contract runner](scripts/assert-role-catalog-contract.sh)
covers the real Gateway deletion path alongside role creation, catalog,
default selection, and invitation join behavior.

#### Assign or remove a role

Use the bodyless `PUT /api/v1/servers/{server_id}/members/{membership_id}/roles/{role_id}`
to assign a role, and `DELETE` on the same path to remove it. The target is a
current `membership_id` incarnation in that server, not a user ID; a membership
created after leaving has a new ID. All path IDs are UUIDs. The authenticated
actor comes from Gateway, not from a request field.

Both routes return `200` with the same bounded response shape for a real change
and a checked no-op:

```json
{
  "server_id": "7a4e1543-7718-469d-8a54-28d19950ac71",
  "membership_id": "3f04af9e-073a-4621-a1df-020b70110001",
  "role_id": "2a7c0df1-5bc3-48d3-94c1-0b771c001002",
  "assigned": true,
  "access_version": 13
}
```

For DELETE, `assigned` is `false`. A real change returns the newly committed
`access_version`; an already-present grant or absent assignment returns the
current version without rewriting assignment audit data or adding an event.
The version is a positive signed 64-bit integer.

The actor must be a current member of an active server and must be its owner,
hold `administrator`, or hold `manage_roles`. A limited manager may assign or
remove only a role whose current explicit grants are all in the manager's own
current grant union. Owners and administrators bypass that ceiling. Role names,
display hierarchy, creator identity, and platform staff status do not grant
authority. Servers checks authority before resolving targets, then resolves the
membership before the role. An inaccessible server or nonmember actor receives
`404 {"detail":"Server not found"}`; an authorized actor receives
`404 {"detail":"Member not found"}` or `404 {"detail":"Role not found"}`
for an absent, foreign, or stale target. A failed authority or grant-ceiling
check returns `403 {"detail":"Missing required permission"}`.

Each real pair change commits the assignment, one `Server.access_version`
increment, and one `servers.permissions_changed.v1` outbox intent in the same
transaction. The assignment payload is exactly `server_id`, `access_version`,
`actor_id`, and `changed_at`. A successful response follows that commit. A fresh
authoritative access query then evaluates the member's current role-grant union,
so grants still supplied by another role remain effective. The selected default
is not an implicit current-member assignment; removing its explicit assignment
does not change which role is selected.

The intent is staged as pending at commit. If RabbitMQ is configured and the
integrated baseline's shared outbox worker starts, it may attempt publication
later. This capability is inherited from that baseline: DIS-182 adds no
publisher implementation, dependency, environment setting, or migration. The
HTTP success reports the database commit only; it does not promise broker
confirmation, consumer refresh, or socket eviction. Success and expected
Servers-owned errors use `Cache-Control: no-store`, including malformed nested
UUID paths. Gateway session and ingress failures retain their existing
contracts.

The same [isolated Gateway runner](#list-members-assigned-to-a-role) verifies
assignment, removal, and member listing with real sessions.

#### Read current members and role assignments

These bodyless reads return `200` with current membership IDs or one selected
member's explicit role assignments through the protected Gateway prefix:

- `GET /api/v1/servers/{server_id}/members`
- `GET /api/v1/servers/{server_id}/members/{membership_id}/roles`

Both accept `limit` (default 50, from 1 through 100) and an optional opaque
`cursor` of at most 512 characters. They return at most `limit` entries.
The first endpoint lists current memberships in ascending `(joined_at,
membership_id)` order, including members with no role assignments. Each member
object contains exactly `membership_id` and `user_id`. The selected-member
endpoint returns the current membership and user IDs, one ascending UUID page
of `assigned_role_ids`, a complete permission presentation, and
`next_cursor`. It returns only explicit assignments; selecting a default role
does not manufacture an assignment for an existing member.

The discovery response contains exactly `server_id`, string
`access_version`, `members`, and `next_cursor`. A selected-member response
contains exactly `server_id`, `membership_id`, `user_id`, string
`access_version`, `assigned_role_ids`, `permission_presentation`, and
`next_cursor`. UUIDs are JSON strings; each array page has at most 100
entries, and `next_cursor` is a string of at most 512 characters or `null`.
The presentation contains exactly:

| Field | Meaning |
| --- | --- |
| `scope` | Always `"server"`. |
| `explicit_grants` | The complete sorted, duplicate-free union of grants on all assigned roles, independent of the role-ID page; at most eleven names. |
| `is_owner` | Whether this current membership is `owner_membership_id`. |
| `is_administrator` | Whether the member's explicit grant union contains `administrator`. |
| `eligibility` | Booleans for `add_reactions`, `ban_members`, `connect_voice`, `create_invites`, `manage_channels`, `manage_messages`, `manage_roles`, `send_messages`, `speak`, and `view_channels`. |
| `restricted_permissions` | Sorted current restrictions; a mute returns `["send_messages","speak"]`. |
| `mute_expires_at` | The active mute's UTC expiry, or `null`. |
| `evaluated_at` | The UTC PostgreSQL instant used to evaluate mute expiry. |

A discovery page can look like this:

```json
{
  "server_id": "7a4e1543-7718-469d-8a54-28d19950ac71",
  "access_version": "13",
  "members": [
    {
      "membership_id": "3f04af9e-073a-4621-a1df-020b70110001",
      "user_id": "c7a34336-8c1f-43fa-a42a-020b70110002"
    }
  ],
  "next_cursor": null
}
```

This selected-member example has two assignments. Both roles grant
`view_channels`; the complete union reports that permission once:

```json
{
  "server_id": "7a4e1543-7718-469d-8a54-28d19950ac71",
  "membership_id": "3f04af9e-073a-4621-a1df-020b70110001",
  "user_id": "c7a34336-8c1f-43fa-a42a-020b70110002",
  "access_version": "13",
  "assigned_role_ids": [
    "2a7c0df1-5bc3-48d3-94c1-0b771c001002",
    "2a7c0df1-5bc3-48d3-94c1-0b771c001003"
  ],
  "permission_presentation": {
    "scope": "server",
    "explicit_grants": ["send_messages", "view_channels"],
    "is_owner": false,
    "is_administrator": false,
    "eligibility": {
      "add_reactions": false,
      "ban_members": false,
      "connect_voice": false,
      "create_invites": false,
      "manage_channels": false,
      "manage_messages": false,
      "manage_roles": false,
      "send_messages": true,
      "speak": false,
      "view_channels": true
    },
    "restricted_permissions": [],
    "mute_expires_at": null,
    "evaluated_at": "2026-10-08T12:00:00Z"
  },
  "next_cursor": null
}
```

For a current member with no assignments, `assigned_role_ids` and
`explicit_grants` are empty and `next_cursor` is `null`; no default role is
inferred. If one of two roles that both grant `send_messages` is removed, the
grant remains in the complete union while the other role still supplies it.
Current owners and explicit administrators bypass ordinary grant prerequisites.
A current mute still makes `send_messages` and `speak` ineligible for an owner
or administrator; the presentation exposes those restrictions and the expiry.
For ordinary members, `add_reactions`, `send_messages`, `connect_voice`, `speak`, and
`manage_messages` also require `view_channels`.

Eligibility summarizes server-level grant and mute prerequisites. It does not
decide access to a channel or approve an operation: channel kind, resource
scope, hierarchy, delegation ceilings, optimistic versions, and
operation-specific guards still apply. The response contains no profile, email,
account state, mute reason, or assignment audit fields.

Roster enumeration admits a current owner, explicit administrator, or member
with `manage_roles` or `ban_members`. A ban-only moderator receives only the
existing membership and user references, including unassigned members. It grants
no access to selected-member roles or permission presentation, or to member-by-role
listing: those reads still require owner, administrator, or `manage_roles` authority.
The mutation delegation ceiling does not restrict these reads. Each continuation
rechecks current actor membership and authority before resolving the cursor or
selected target. A missing,
inaccessible, or suspended server and a nonmember actor return
`404 {"detail":"Server not found"}`; a current member without read authority
returns `403 {"detail":"Missing required permission"}`. After those checks,
an absent, foreign, departed, or old-incarnation selected membership returns
`404 {"detail":"Member not found"}`. Leaving and rejoining creates a new
membership ID; an old target ID never names the replacement membership.

The bounded cursor is an unsigned, versioned position scoped to endpoint kind,
server, actor membership incarnation, and observed access version. It also
contains the last membership or role UUID, and selected-member cursors bind the
target membership ID. A cursor is not an authorization credential. A
same-scope cursor with a different access version returns
`409 {"detail":"Member read version conflict"}`; discard collected role IDs
and restart at the first page. A malformed, foreign, reused for another target,
or missing-anchor cursor returns `422 {"detail":"Invalid member read cursor"}`.
Other invalid query or UUID path inputs return a safe `422`.

Membership pages are current enumerations, not one frozen roster across
requests; no roster lock survives between pages. Revision checks detect
versioned changes, and a disappeared anchor requires a restart. For role reads,
`assigned_role_ids` is complete only after every compatible page has been
received through `next_cursor: null`. The terminal page contains only its own
IDs, not earlier pages. The permission presentation is complete on every page
and independent of that ID limit. Use the latest successfully received
presentation; natural mute expiry can change it while `access_version` stays
equal. Completed paging establishes the assignments for that compatible
revision, not permanent authorization.

Read `access_version` is a canonical decimal JSON string from `"1"` through
`"9223372036854775807"`. Reject zero, signs, leading zeros, whitespace,
fractions, and overflow in cursor revisions. Keep these values as strings or
lossless integers; App clients must not pass them through JavaScript
`Number`. Existing role-object versions, event payloads, and assignment
mutation acknowledgements keep their current numeric representation. Parse an
existing acknowledgement losslessly or reject an unsafe integer; never compare
a rounded acknowledgement with a read revision.

A successful role mutation and its subsequent read are separate outcomes. A
refresh reports the state a later request observes; refresh failure or
cancellation does not undo a committed mutation and must not trigger an
automatic retry of that mutation. Reconcile with a fresh read. For the owning
service flow, see the [member read and refresh sequence](docs/architecture-en.md#member-read-and-refresh-flow).

Successes and expected Servers validation, identity, and domain errors use
`Cache-Control: no-store`. Gateway session and ingress failures retain their
existing contract. A malformed trusted `X-Discordia-User-Id` returns
`401 {"detail":"Invalid user identity"}`. The complete role and member-read
contract is in [ADR 0007](docs/adr/0007-role-administration-contract-en.md).

#### Denials and caching

A missing, inaccessible, or suspended server and a nonmember all receive the
same `404 {"detail":"Server not found"}`. A reader without the endpoint's
required authority (roster enumeration also admits `ban_members`), or a mutation
actor who lacks its required authority or fails its grant ceiling, receives
`403 {"detail":"Missing required permission"}`. Read authority does not use
the mutation grant ceiling. An authorized
selection request for a missing or foreign role receives
`404 {"detail":"Role not found"}`. Invalid request, path, query, or cursor
input receives a safe `422` response. Implemented role and member-read successes and
expected body, path, query, domain, and trusted-identity responses set
`Cache-Control: no-store`.
Gateway session and ingress failures retain their existing
`invalid_session`, `session_validation_unavailable`, and `invalid_gateway`
contracts.

Default selection, assignment and removal, permission replacement,
non-default role deletion, member-by-role listing, current-member enumeration,
and selected-member role reads are separate operations. Role creation does not
select the role as default or assign it to a member; use the corresponding route
above.

### Administrative server listing

Staff uses `GET /api/v1/servers/admin` through Gateway. The endpoint lists all
existing servers, including communities the staff user has never joined. Gateway
supplies current `X-Discordia-Is-Staff` from Users session validation; server owners
and community administrators without global staff authority receive `403`.
Clients must not supply these trusted headers themselves. A missing, duplicate,
or noncanonical staff header is rejected with `401`. Direct service access still
requires network isolation or the existing `GATEWAY_SERVICE_CREDENTIAL` protection.

Query parameters:

- `q`: optional literal name prefix, case-insensitive, with surrounding whitespace
  removed; an empty prefix lists all servers. Maximum length is 100 characters.
  For example, `q=dis` matches `Discordia`, while `q=cord` does not. `%`, `_`, and
  backslash are literal characters, not search wildcards.
- `limit`: page size, default 50, minimum 1 and maximum 100.
- `cursor`: the UUID returned as `next_cursor` from the preceding page.

Results are ordered by descending creation time and UUID. Each server summary
contains `id`, `name`, `member_count`, `created_at`, and nullable `suspended_at`.

`member_count` includes the owner and every current membership row, independently
of role assignments and the user's global account state. No private messages,
membership details, or user profiles are returned. Metadata and counts share one
database statement snapshot; separate requests reflect intervening committed changes.
Responses, including expected administrative errors, use `Cache-Control: no-store`.

Restart from the first page when changing `q`. An unknown cursor, or one whose server
was removed or no longer matches the search, returns `422`; restart rather than retrying
that cursor. A last page has `next_cursor: null`, and an empty result has `servers: []`.
Existing indexes support the listing query; its nullable `suspended_at` field requires
migration `0006_server_suspension`, but no new environment variable.

### Staff suspension and reactivation

Staff uses the existing Gateway-protected identity contract to call
`POST /api/v1/servers/{server_id}/suspension` with an optional single-line
`{"reason":"..."}` (up to 500 characters), and
`DELETE /api/v1/servers/{server_id}/suspension` to reactivate it. Both commands
return `server_id`, `suspended`, `access_version`, and `acted_at`; repeating the
current state is idempotent and does not advance the version or create another
event. They return `401` for an invalid staff header, `403` for a non-staff actor,
and non-discoverable `404` for an absent server. All responses and administrative
identity/validation errors are `Cache-Control: no-store`.

Suspension retains all channels, roles, invitations, and memberships but hides the
server from member navigation, channel decisions, and invitation flows. Staff
listing continues to include it and exposes its nullable `suspended_at` timestamp.
Each real transition atomically increments `access_version` and persists a
`servers.access_changed.v1` outbox event:

```json
{
  "server_id": "uuid",
  "access_version": 12,
  "suspended": true,
  "actor_user_id": "uuid",
  "acted_at": "2026-10-04T18:00:00Z"
}
```

Communications consumes this at-least-once event to invalidate session state for the
server when it observes a newer version. Consumers must deduplicate by the event
envelope ID and never treat delivery as a replacement for a fresh Servers access
decision.

Verify real login, paging, forged-header rejection and loss of staff authority with:

```bash
bash scripts/assert-admin-server-list-contract.sh \
  ../discordia-infra/.env.test.example ../discordia-infra/compose.test.yaml
```

The runner builds real Users, Gateway and Servers in its own Compose project, uses
ephemeral databases and dynamically allocated ports, and stops its own containers
afterward. Session credentials stay out of output. The Backoffice screen is delivered
separately by DIS-242; Web and Android do not consume this administrative endpoint.

### Staff investigation dossiers

Staff read the Servers part of an investigation dossier through Gateway:

- `GET /api/v1/servers/admin/{server_id}/investigation` returns the server's `id`,
  `name`, `created_at`, nullable `suspended_at`, current `member_count` (owner
  included) and `owner_user_id`, plus the newest 20 reports of any status and the
  newest 20 moderation audit entries, each with a `more_*` flag.
- `GET /api/v1/servers/admin/users/{user_id}/investigation` returns up to 50 current
  memberships (`server_id`, `server_name`, `joined_at`, `is_owner`, `suspended_at`)
  and, across all servers, the newest 20 reports received and audit entries naming
  the user as target. Reports count as received when the user is the reported user or
  the author of the reported message; audit entries also carry `server_id`.

Both use the administrative listing's staff identity: missing/forged staff headers
return `401`, non-staff `403 {"detail": "Platform staff required"}` before any
lookup, and malformed UUIDs `422 {"detail": "Invalid investigation request"}`.
Suspended servers are included; a deleted or unknown server returns
`404 {"detail": "Server not found"}`. An unknown user returns empty lists because
Users owns account existence. Reports and audit entries reuse the moderator shapes,
including the report reason; there are no message contents, profiles or emails.
Every response is `Cache-Control: no-store`. Each dossier is read in one read-only
repeatable-read snapshot. Lists are bounded summaries, not paginated catalogs.
Requires migration `0019_investigation_indexes`; Gateway's existing
`/api/v1/servers` prefix route covers both paths.

### Owner server deletion and recovery

The [owner API v1](docs/adr/0008-server-deletion-events-en.md#owner-api-v1)
defines owner `POST /api/v1/servers/{server_id}/deletion` and read-only recovery
`GET` on that path. Only current ownership of an active, unsuspended server
authorizes a new owner command,
with name confirmation and ownership rechecked under the server mutation lock.
Administrators and role managers cannot substitute their grants for ownership.
The existing staff DELETE is unchanged.

The new operation responses use a decimal-string `access_version`; the existing
staff response and event fields remain numeric. After membership cleanup, only
the recorded requester or current staff may recover status. Exact owner-command
replay requires the requester and retained-name confirmation. An accepted
operation establishes local terminal deletion; only both correlated consumer
receipts establish completed remote purge. The contract includes actor matrices,
errors, races, lost-response recovery, compatibility and forward-only rollback.
No new configuration variable, dependency or migration is required. DIS-303 owns
the shared App confirmation and cleanup lifecycle; this documentation does not
implement its types, state or UI.

Verify real session enforcement, broker-outage acceptance, consumer-owned purge
and correlated completion in an isolated disposable Compose project:

```bash
bash scripts/assert-owner-server-deletion-contract.sh \
  /absolute/path/to/test.env /absolute/path/to/discordia-infra/compose.test.yaml
```

The runner builds this Servers checkout, records the integration revisions, and
removes only its generated stack and temporary fixtures.

### Administrative server deletion

Global staff permanently deletes a server with
`DELETE /api/v1/servers/{server_id}` through Gateway and this exact JSON body:

```json
{"confirm_server_name":"Current server name"}
```

Confirmation is trimmed and compared case-sensitively with the current name. The
endpoint reuses DIS-241's `X-Discordia-Is-Staff` validation and `StaffRequiredError`;
owners and community administrators without global staff authority receive `403`.
Missing, duplicate, or noncanonical trusted headers receive `401`, an unknown server
receives `404`, and a mismatched confirmation receives `409`. Responses and expected
errors use `Cache-Control: no-store`.

Acceptance returns `202` only after one PostgreSQL transaction makes the server
terminal and removes its channels, categories, roles, permissions, memberships,
assignments, mutes, bans, ownership transfers, and invitations. It also clears the
server icon and banner references, but does not delete immutable provider bytes. Staff listing,
member navigation, internal access decisions, invitation flows, and all supported
community mutations exclude the retained audit root. Suspension reactivation and an
old creation-request replay cannot restore it.

The response exposes the stable operation rather than claiming remote cleanup is
already complete:

```json
{
  "server_id": "uuid",
  "deletion_event_id": "uuid",
  "access_version": 9,
  "status": "pending",
  "requested_at": "2026-10-11T16:00:00Z",
  "completed_at": null
}
```

Repeating the confirmed command returns the same `deletion_event_id`. After both
owner receipts commit, the same retry reports `status: "completed"` and a non-null
`completed_at`; it never emits a second source event. Servers publishes the canonical
`servers.server_deleted.v1` request. Communications replies with
`communications.server_history_deleted.v1` carrying `deletion_event_id`; Notifications
replies with `notifications.server_state_deleted.v1` carrying `source_event_id`.
Both receipts include the same `server_id`, are idempotent, and cannot close an
operation for another source event. See the
[terminal deletion decision](docs/adr/0008-server-deletion-events-en.md) for the full
wire examples, concurrency fence, deployment order, dead-letter behavior, and
forward-only recovery after the first deletion.

`GET /api/v1/servers/{server_id}` returns categories and each channel's current
metadata only when the member's explicit grant union includes `view_channels`,
or the current member is the owner or an administrator. Without visibility it
returns 200 with server identity, unchanged independent management hints, and
empty `categories` and `channels`. No selected default role is inferred.
The credential-protected membership-only watch decision and client WebSocket
refresh lifecycle are defined in the
[shared navigation contract](../discordia-infra/docs/contracts/server-navigation-v1.md).

For authorized navigation, channels retain their
`category_id`, zero-based `position`, `topic`, and `version`, so a client can
regroup navigation after a reload. Its decimal-string `order_version` identifies
that complete ordered snapshot without losing bigint precision in JavaScript. The
response also includes `can_delete_channels`, `can_manage_messages`,
and `can_ban_members` booleans for the authenticated member. Message moderation
is true for the current owner, an administrator, or a member holding both
`view_channels` and `manage_messages`; sending permission is not required, and
the two grants may come from different assigned roles. These are current UI
hints, not mutation authorization. Communications rechecks channel access and
authorship/moderation for every message deletion. Author-owned deletion does not
require the moderation hint. Responses use `Cache-Control: no-store`; role changes
appear on the next navigation read. Clients consuming this additive field should
treat its absence from an older backend as no moderation hint.

Each channel also carries a boolean `can_send_messages`, and the response carries
`mute_expires_at` next to `can_manage_messages`: the UTC instant the member's
current mute ends, or `null` when the member is not muted. They let a client
disable its composer and name the reason before a send. The flag is the internal
`send_messages` decision for that channel, read with the same SQL conditions in
one statement for the whole response: owner and administrator bypass, role
grants, channel role overrides and the text-channel requirement. It is `false`
for voice channels and for every channel while a mute is active, including for
the owner. A muted member keeps `view_channels`, so the channels stay listed.
Both fields are a snapshot, not authorization: Communications still asks Servers
on every message, and a mute that ends naturally changes no revision. Clients
treat an absent `can_send_messages` or `mute_expires_at` from an older backend as
"may write" and "not muted", leaving the refusal to the send itself.

Ban capability is true for the current owner, an explicit administrator, or a
member with `ban_members`, without requiring `view_channels`. It is a presentation
hint, not a lease or a decision about any target: the ban command rechecks current
permission, hierarchy, and target state. Role-management authority alone does not
grant this capability. A fresh read reflects committed grant or membership changes.
Clients treat an absent `can_ban_members` field from an older backend as false.

Verify navigation, caller-specific hints, forged identity rejection, and grant
revocation with real Users sessions through Gateway:

```bash
bash scripts/assert-navigation-contract.sh \
  ../discordia-infra/.env.test.example ../discordia-infra/compose.test.yaml
```

The runner uses a unique Compose project, dynamically allocated loopback ports,
tmpfs databases, disposable signing keys and private session state. It creates and
reorders fixtures through the real Gateway, verifies the same result for another
member after reload, and checks permission and stale-version failures. It cleans up
only its own containers and images and adds no environment variable.

`category_id: null` is the synthetic **General** grouping; General is
not stored as a category row. Categories and channels are returned in their
persisted positions; General channels precede real category groups.
Owners, administrators, and members with `manage_channels` can create a
category with `POST /api/v1/servers/{server_id}/categories`. Names are trimmed,
must be non-empty printable text of at most 100 characters, and are unique per
server. A duplicate name returns `409`; an unauthorized member receives
`403 {"detail":"Missing required permission"}`, and a non-member receives
`404 {"detail":"Server not found"}`.

The same authorized members can send
`PATCH /api/v1/servers/{server_id}/channels/{channel_id}` with `name`, `topic`,
and/or `category_id` plus the last observed `version`. Omitting `category_id`
preserves its placement, a category UUID moves the channel only when that
category belongs to the same server, and `category_id: null` moves it to
General. A placement change appends to the destination group, closes the source
gap, advances both the channel `version` and server `order_version`, and returns
the complete channel. A stale version or duplicate name in the destination returns
`409` without overwriting data. A missing or cross-server category returns
`404`.

Manual movement uses
`PATCH /api/v1/servers/{server_id}/navigation-order`. The strict request moves
exactly one resource and contains `resource_type` (`category` or `channel`),
`resource_id`, zero-based `position`, and the last observed decimal-string
`order_version`. Channel moves also require an explicit destination `category_id`;
null addresses General, while category moves must omit that field. Positions must
exist in the current source group or be a valid insertion slot in a different
group. Owners, administrators, and members with `manage_channels` may move items.
Servers serializes all ordering-aware writes with the server row, rechecks current
authority after acquiring it, and returns `409` to one of two requests using the
same revision. A checked same-position move is a no-op and retains the revision.
Owners and members with `manage_channels` or `administrator` can create text and
voice channels with `POST /api/v1/servers/{server_id}/channels`, which returns
`201` with the created channel. A member without either grant receives
`403 {"detail":"Missing required permission"}` and no channel is created. A
non-member continues to receive `404 {"detail":"Server not found"}`.
Render production also requires the runtime-only `GATEWAY_SERVICE_CREDENTIAL`;
direct public API requests without Kong's matching header are rejected while
health probes stay public.

## Temporary member mutes

Owners, administrators, and members with `ban_members` may temporarily restrict
a lower-ranked membership. Non-owners cannot target themselves, the owner, or a
member of equal or higher rank. The public routes are:

- `POST /api/v1/servers/{server_id}/members/{membership_id}/mutes` creates a mute
  and returns `201`; an exact retry by the same actor and `request_id` returns the
  retained result with `200`. A different command with the same identity, or a
  different command while another mute is effective, returns `409`.
- `GET /api/v1/servers/{server_id}/members/{membership_id}/mutes/current` returns
  the current effective mute or `404`.
- `DELETE /api/v1/servers/{server_id}/members/{membership_id}/mutes/{mute_id}`
  revokes that retained row and is idempotent for the same row.

The create body contains `request_id`, an aware future `expires_at`, and an
optional reason of at most 500 characters. Responses use the
`Cache-Control: no-store` header. A mute belongs to one membership incarnation
and disappears if that
membership is deleted, so leaving and later rejoining cannot inherit it. It never
edits role grants. Current access decisions treat it as effective only while it
is unrevoked and `expires_at` is later than PostgreSQL's current time; no cleanup
job is required at the deadline.

The restriction applies to text `send_messages` and voice `speak` only.
`view_channels`, `connect_voice`, and `add_reactions` remain separate decisions,
which lets a muted member see permitted channels, listen in permitted voice rooms,
and react when their grants allow it. Publication
of `servers.permissions_changed.v1` is implemented, but Communications consumption
and active connection revalidation belong to DIS-217. Web and Mobile controls
belong to DIS-218. See the [temporary mute decision](docs/adr/0014-temporary-member-mutes-en.md).

## Server bans

Current owners, explicit administrators, and members with `ban_members` may use
`POST /api/v1/servers/{server_id}/bans` through Gateway. The strict body contains
`user_id` and `request_id` UUIDs plus an optional `reason` of at most 500 characters.
Reasons are trimmed, blank becomes null, and null bytes are rejected. Gateway
supplies the actor; the body cannot supply authority or trusted identity fields.

The target is the user's current membership and roles when the command executes.
Leaving and rejoining after selection does not protect the new membership. Self
and owner targets are prohibited. Non-owner moderators, including administrators,
must strictly outrank the target: positive lower role positions are stronger,
while position zero and unassigned members rank last. Ownership bypasses only
the ordinary hierarchy comparison, never the self/owner guard.

Creation returns `201` with `id`, `server_id`, `user_id`, `created_by_user_id`,
`request_id`, normalized `reason`, `created_at`, `revoked_at`, and
`revoked_by_user_id`. An exact retry by the same current authorized actor returns
the retained row with `200`, even though the target membership was deleted. A
changed target/reason for that request identity, or another command for an active
ban, returns `409 {"detail":"Server ban command conflict"}`. A retained revoked
row remains the retry result; replay never creates a replacement ban.

`GET /api/v1/servers/{server_id}/bans/{user_id}/current` returns the active ban
with `200` after fresh active-server membership and moderation-capability checks.
It does not require target membership or apply creation hierarchy to deleted
membership data. Missing or suspended servers, nonmember actors, missing targets
and absent current bans use `404 {"detail":"Server ban unavailable"}`; capability
or hierarchy denials use `403 {"detail":"Missing required permission"}`.
Invalid body/path inputs return `422`. Successes and expected Servers errors use
`Cache-Control: no-store`; Gateway keeps its existing session/ingress contract.

`GET /api/v1/servers/{server_id}/bans` returns
`{"server_id": "...", "bans": [...], "next_cursor": null}` with the existing
nine-field ban representation. It includes only active bans, newest first by
`created_at` then `id`. Query `limit` defaults to 50 and accepts 1–100; pass the
returned UUID `next_cursor` unchanged as `cursor` to continue. Extra query
parameters are rejected. An empty catalog has `bans: []` and `next_cursor: null`.

Every page requires current active-server membership and owner, administrator,
or `ban_members` authority, checked before cursor lookup. A missing or foreign-server
cursor returns `422 {"detail":"Invalid server ban list cursor"}`; malformed
queries return `422`, and permission/unavailability responses follow the current-ban
read above. A revoked anchor remains usable because its creation position is retained.
Pages are current observations, not a frozen snapshot: new bans require a first-page
refresh and revocations may remove rows from later pages. The catalog does not use
`access_version` as a revision, lock rows, change audit or membership, or emit events.
Successes and expected errors remain non-cacheable.

`DELETE /api/v1/servers/{server_id}/bans/{ban_id}` is bodyless and returns `200`
with the same nine-field ban representation after commit. A current member of
an active server with owner, explicit `administrator`, or `ban_members` authority
may revoke any retained ban, including one created by another moderator. Actor
authority is checked before resolving the scoped ban. The banned user's removed
membership and role hierarchy are not revocation requirements.

The first revocation writes `revoked_at` and `revoked_by_user_id` together and
retains all creation audit and request identity. An authorized repeat returns
the same audit, even when another moderator retries it. An unknown or foreign
ban uses the same `404` above; missing capability uses `403`, and malformed path
UUIDs use `422`. Identity, validation and domain errors remain non-cacheable.
Revocation selects the ban ID rather than the user's current ban, so repeating an
old request never lifts a later replacement ban.

Revocation locks the active server before the retained ban and changes audit only.
It does not create membership, restore assignments or mutes, consume invitation
uses, advance `access_version`, or write an outbox event. After commit, a valid
invitation may create a new membership with the then-current default role and its
usual join event. Invalid, expired, revoked or exhausted invitations remain denied.
A redemption ordered before revocation still sees the active ban and fails without
consuming a use; one ordered after revocation may join. The original ban-creation
request continues returning the retained revoked row without removing that new
membership. A failed revocation transaction rolls back both audit fields.

The server-first transaction commits the retained ban, membership deletion,
cascading assignment/mute removal, one access-version increment, and one existing
`servers.membership_changed.v1` intent with `present: false`. Invitation redemption
uses the same lock and existing active-ban guard, so redemption ordered after
the ban fails without consuming an invitation use. Reasons stay out of events.
Current Servers decisions deny the removed member immediately after commit;
Communications socket eviction and Notifications projection happen asynchronously.
The existing Communications consumer closes all of that user's local sockets.
Broker confirmation does not prove either consumer has finished.

No new environment variable, dependency or migration is required. Endpoint rollback
does not restore membership, change committed revocations, or delete pending events.
Rolling back the catalog endpoint removes list availability without changing ban
state. The canonical
[ban transaction and delivery flow](docs/architecture-en.md#durable-server-bans)
explains the lifecycle. Verify the full system with an initialized ignored Infra
environment and Docker Desktop running:

```bash
bash scripts/assert-server-ban-contract.sh /absolute/path/to/discordia-infra
```

The runner invokes Infra's `local-up.sh` with a temporary normalized Compose
definition: Servers and its migration service build from this worktree, other
owners from the provided Infra definition. It isolates ports, image tags, networks
and data volumes, uses real login/invitation/ban requests and RabbitMQ consumers,
and removes only its own runtime. Failure diagnostics are retained privately.
The same runner verifies revocation without access effects, invitation rejoin,
fresh WebSocket subscription, and Notifications' new membership projection.

## Moderation audit log

Current owners, explicit administrators, and members with `ban_members` may read
`GET /api/v1/servers/{server_id}/moderation/audit` through Gateway. The response
contains stable actor/target UUIDs, action, timestamp, and nullable channel/message
references. It never contains profile data, moderation reasons, deleted content,
account state, source event IDs, credentials, or broker metadata.

`limit` defaults to 50 and accepts 1–100. Results are newest first by timestamp
and UUID; pass the opaque `next_cursor` unchanged to continue. Every page repeats
current membership and moderation authorization before resolving the server-scoped
cursor. Unknown or foreign cursors return a safe `422`. Pages are current
observations rather than a frozen snapshot, and every response is non-cacheable.

Mute and ban creation/manual revocation entries share the existing moderation
transaction. Natural mute expiry creates no actor action. Moderator deletion of
another user's message arrives through the exact content-free Communications
event and is deduplicated by its stable outbox ID. See the
[canonical contract](docs/contracts/moderation-audit-v1.md) and
[decision record](docs/adr/0012-moderation-audit-en.md) for schemas, privacy, broker
failure behavior, migration backfill, and rollout order.

## Leave a server

Read `GET /api/v1/servers/{server_id}/membership` through Gateway to obtain your
current `server_id`, `membership_id` and `is_owner`. Confirm departure in the client,
then call `DELETE /api/v1/servers/{server_id}/membership/{membership_id}` without
a body. The identity always comes from Gateway. The read is a snapshot, not a
permission or ownership reservation.

Departure returns empty `204` after commit, including unknown, foreign or obsolete
targets. It never removes another user's membership. Retrying the same URL cannot
remove a new membership obtained by rejoining. A current owner receives `409` with
`Transfer ownership or delete the server before leaving`; a pending transfer is
insufficient. The minimal self-read returns `404` if no membership is available.
Both operations permit suspended members to resolve departure, but never modify
a terminal server. All success and expected errors are non-cacheable.

The transaction removes membership, its roles and mutes, cancels its pending
ownership proposal, and commits the versioned membership-removal event. Invitations
and message history are retained. Existing consumers apply socket eviction and read
cleanup asynchronously; `204` does not prove either completed. Communications
currently closes all sockets of that user, including other servers, without closing
their login session. Chat delivery can continue while the event is delayed.

See the [departure ADR](docs/adr/0009-voluntary-membership-departure-en.md). Web/Android
confirmation and navigation cleanup remain client work. This API adds no dependency,
migration or environment variable.

## Tests

```bash
uv run ruff check .
uv run ruff format --check .
uv run pytest --cov=app --cov-report=term-missing
```

Run the PostgreSQL integration test after starting the test environment from
`discordia-infra/compose.test.yaml`:

```bash
RUN_POSTGRES_INTEGRATION_TESTS=1 uv run pytest tests/integration
```

## Server creation and optional icons

`POST /api/v1/servers` keeps its existing JSON request and response contract.
Clients may also send `multipart/form-data` with `name`, `request_id`, and an
optional `icon` file; this form does not accept a client-supplied icon URL.
Creation returns `201`, and a replay for the same authenticated user and
request ID returns `200`. Both responses include the persisted `icon_url`,
which also appears in list and detail results. A request without a file does not
need an image provider.

Server icons accept JPEG, PNG, or WebP, up to 5 MiB and 16 megapixels. The
service checks decoded image format against the submitted MIME type and image
dimensions before storage. The validator calls Pillow container verification
and then decodes the image. The latest focused tests passed the truncated-PNG
rejection case. Invalid requests return 422; an icon upload without a configured
provider returns 503, and provider failures return 502. Provider failures happen
before the server transaction, so they do not leave a partial server.

The image is uploaded before the database transaction creates the server, owner
membership, default role, default channels, and membership outbox event
together. If that later transaction fails, the immutable image may remain
unreferenced. Provider objects use unique names and are never overwritten; this
flow does not delete orphaned objects or retry provider uploads.

Both storage adapters call a shared worker helper that keeps the concurrency
slot until synchronous provider work exits, including when the awaiting request
is cancelled. Cloudinary's input stream remains open until then. The latest
focused tests passed the cancellation/concurrency regressions for both adapters.

## DIS-265 verification status — Verification 13

`TEST_DATABASE_ENV_FILE=... VALIDATION_IMAGE=... bash scripts/validate.sh`
was rerun with an isolated PostgreSQL 17.9 test database and uv 0.12.5 and
exited 0. It completed lock and dependency checks, Ruff, formatting, 366 tests
with zero skipped and 90.39% coverage, Docker build, and container checks.
The runtime image runs as `app` and contains neither pytest nor Ruff.
The isolated Infra Gateway icon-flow runner also exited 0 after releasing its
Android acceptance hold. Create/replay, origin restart/read, provider failure
without database rows, recovery, and rejected sessions passed. Android release
acceptance exercised provider failure with unchanged counts in all seven
snapshot tables and successful creation after recovery. This pass required no
Servers source, API, configuration, or migration repair.

For direct Servers runtimes, Cloudinary is selected by setting
`CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and
`CLOUDINARY_API_SECRET` together; a partial Cloudinary group fails startup.
In non-production environments, the local
origin may be configured with `CDN_UPLOAD_URL`, `CDN_PUBLIC_URL`, and
`CDN_UPLOAD_CREDENTIAL`, also as a complete group. Cloudinary takes priority
when configured. The local origin settings are rejected in production. See the
[creation and icon decision](docs/adr/0005-server-icon-creation-en.md).

## Invitation links

Set `INVITATIONS_LANDING_URL=https://discordia-app.onrender.com/invite` in the Servers
runtime environment. It is a non-secret client URL, including the landing route;
local web development may use `http://localhost:5173/invite`. Existing query strings,
fragments and credentials are invalid. Non-loopback HTTP must match the exact
`INVITATIONS_ALLOWED_LAN_IPV4` local testing opt-in; its blank default retains
loopback-only HTTP. Local icon delivery uses the independent
`CDN_ALLOWED_LAN_IPV4` opt-in. Both settings are forbidden in production, and
Infra refreshes them before LAN startup. The setting is read at
startup, so restart the service after changing it.

Omitting the variable keeps existing deployments compatible: invitation creation
returns 503, while listing/revocation and other APIs remain available. The example
file does not automatically configure Render or Compose; set this variable in the
actual Servers runtime environment before enabling creation there. Rolling back or
removing configuration does not delete or revoke previously issued links.

The API returns a link only once, with its secret in the URL fragment. The `/invite`
client screen is separate work. Servers accepts an authenticated
`POST /api/v1/servers/invitations/redeem` body containing `{"token":"..."}` and
returns `server_id`, `membership_id`, and `joined`; existing members receive 200,
new members 201. Read the [invitation decisions](docs/adr/0001-server-invitations-en.md)
and [redemption decision](docs/adr/0003-invitation-redemption-en.md) for validity,
permissions, locking, and event delivery.

## Own role reads

A current member may read their exact own membership incarnation through the
existing selected-member roles endpoint without manage_roles. Other-member role
reads and roster discovery retain their existing privileged policy; mutations are
unchanged. Paging, access revisions and permission presentation keep the same
contract. This adds no environment variables or migrations.

## Global server creation metrics

Staff reads `GET /api/v1/servers/admin/metrics?start_date=YYYY-MM-DD&end_date=YYYY-MM-DD`
through Gateway. The bounded UTC aggregation reuses the existing creation index and
includes retained suspended/deleted roots. Membership is not a filter and no other
service's database is accessed. Existing timestamps supply complete creation history.
No new migration is required.

Optional backend-only `DATADOG_SITE` / `DATADOG_API_KEY` enable a five-minute export of
daily global creation gauges. Provider failure does not gate requests or readiness.
See the [shared metric contract](../discordia-infra/docs/contracts/global-metrics-v1.md)
and [Datadog setup](../discordia-infra/docs/observability/datadog.md) for the 90-day
period contract, dashboard, configuration and real Gateway verification.

## Server activity metrics

Current owners and explicit administrators read first-time membership counts at
`GET /api/v1/servers/{server_id}/metrics`. First-join facts share membership
transactions and survive departure/rejoin. Navigation exposes `can_view_metrics`;
Communications uses the credential-protected server metrics decision to authorize
its own counters. The [server metrics contract](../discordia-infra/docs/contracts/server-metrics-v1.md)
defines dates, coverage, retained history, errors and coordinated rollout. Apply
one new migration (`0012_server_metrics`); no new environment variable is needed.

## Membership growth

Migration `0013_member_growth` follows `0012_server_metrics` and adds daily total
membership snapshots plus a separate tracking cutover. Drain old Servers writers,
apply the migration, then start this compatible image before enabling clients.
`/readyz` requires the new revision, typed columns, coverage, primary key and
validated nonnegative check. New environment variables and dependencies: None.

The existing server metrics response adds `total_members`: its count is membership
at the selected end date, never a sum. Owners are included. Known unchanged days
carry forward; dates before rollout (or a new server's creation) stay unavailable.
Current-day values are observations so far. Writers count current memberships
inside the existing locked operation transaction; retries do not recount and
rollback removes both effects. Terminal deletion removes server-owned snapshots.

Snapshot history blocks schema downgrade. Roll back client presentation while
retaining compatible Servers and schema; prefer forward repair after collection.
See the [canonical contract](../discordia-infra/docs/contracts/server-metrics-v1.md#daily-total-membership).


## Expel a server member

`DELETE /api/v1/servers/{server_id}/members/{membership_id}` is a bodyless,
Gateway-authenticated moderation command. Current owner, administrator or
`ban_members` capability is required. Servers rechecks current authority and
strict target hierarchy; administrator does not bypass equal/superior protection.
Self and owner targets are protected. The server must be active.

Success is an empty, non-cacheable `204`. An authorized missing, foreign-server or
already removed incarnation is an unchanged `204`; repeating its exact URL cannot
remove a new membership after reentry. Missing/unavailable server or current actor
returns `404 Server member unavailable`; a known unauthorized actor or protected
target returns `403 Missing required permission`; malformed UUIDs return `422`.
Expected errors are non-cacheable too. No body identity claim grants authority.

Expulsion creates no ban. The removed user loses fresh server/channel access and
can return through a valid invitation, with a new membership ID. The removal,
role/mute cascade, pending ownership-transfer cancellation, access version,
existing membership event and daily count share one transaction. HTTP success
confirms commit; existing asynchronous socket eviction can arrive later and does
not revoke login. See the [canonical lifecycle](docs/architecture-en.md#member-expulsion).

New environment variables: None. New migrations: 0. Deploy this additive Servers
endpoint before its App controls. Rolling back the image does not restore removed
memberships; users must explicitly rejoin through invitations.

## Forbidden words

Owners and administrators can manage a versioned per-server list; approved
services can read it using the internal credential. See the [contract and
migration instructions](docs/forbidden-words.md). Applying the filter to messages
and client controls are separate integrations.
