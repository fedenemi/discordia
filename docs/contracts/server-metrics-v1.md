# Server administration metrics v1

Web and Android expose **Administración → Métricas** for a current owner or a
member explicitly granted `administrator`. Global staff status, `manage_roles`,
and other limited management grants do not confer this authority. A presentation
hint never authorizes a read.

```mermaid
flowchart LR
  App[Web / Android] --> Gateway[Existing Gateway routes]
  Gateway --> Servers[Servers: first joins, membership history and administrator authority]
  Gateway --> Communications[Communications: activity and sent messages]
  Communications -->|Fresh metric-access decision| Servers
```

## Public interfaces

| Route | Owner and result |
| --- | --- |
| `GET /api/v1/servers/{server_id}/metrics` | Servers: `new_members`, `total_members` |
| `GET /api/v1/messages/servers/{server_id}/metrics` | Communications: `active_members`, `messages_sent` |
| `POST /api/v1/messages/servers/{server_id}/activity` | Communications: bodyless foreground observation, empty 204 |

Reads accept inclusive ISO `start_date` and `end_date` UTC calendar dates. Omitted
end means today; omitted start means six dates before end. Reject reversed, future,
or more than 90 inclusive dates. Today means activity observed so far. Clients
offer Today, Last 7 days, Last 30 days, and custom dates; Last 7 days is the default.

Each read returns `server_id`, `start_date`, `end_date`, aware UTC `as_of`, and its
named indicators. Each indicator contains nonnegative integer-or-null `count`,
aware UTC `coverage_started_at`, boolean `complete`, and `daily`. The daily array
contains exactly one ascending entry per requested date, each with `date`,
integer-or-null `count`, and boolean `complete`.

Tracking begins at each owner's stored migration cutover. Entirely earlier
intervals have null counts; overlapping intervals count only recorded facts and
remain incomplete. Dates before cutover remain null, and the cutover day is
partial unless tracking began at midnight. Known empty dates return zero. The
two owners do not promise a cross-database snapshot. Clients display coverage,
observation time, partial failures, and contextual empty-state text.

Gateway supplies the current actor. Servers authorizes its own read inside one
read-only repeatable-read transaction. Communications uses the existing private
service credential to call `POST /internal/v1/server-metrics-access-decisions`
with `{user_id, server_id}` before every metric read. Success is
`{allowed: true, server_id}`; a foreign or malformed grant fails closed. No grant
is cached or treated as a lease. Missing/inaccessible servers and nonmembers
receive 404; current members lacking administration receive 403. Invalid sessions
receive 401, invalid periods 422, and expected storage/provider outages a generic
503. Metric responses, including expected failures, use `Cache-Control: no-store`.

Navigation adds boolean `can_view_metrics` from the same owner/administrator
snapshot, independent of channel visibility and mutes. Older responses without
the hint mean false. Confirmed denial, session replacement, server retirement,
or loss of that capability clears protected client values. Each client cancels
superseded requests and independently retries failed owner reads.

## Measurement and retention

Servers retains one `(server_id, user_id)` first-join fact. Bootstrap and invitation
redemption stage it in their existing membership transaction. A rejoin cannot
rewrite it. Migration seeds current memberships and retained membership outbox
events, including departed users, solely to suppress known repeat joins. An old
removal event can prove prior membership without its original join date; that
legacy date remains null. Seeds never manufacture pre-rollout totals. Departure
and bans preserve first-join history.

Communications stores one user/server/UTC-day activity fact. Foreground App reads
and deliberate reading interactions submit the bodyless observation; current
membership, including a zero-role member, is required. Actor and day come from
Gateway identity and the server clock. Observation failure never blocks reading;
the next foreground interaction can retry. Coverage describes recorded observations;
a failed client observation may therefore omit a read. Navigation reconnects do
not reset an observation attempt; only another foreground visit or deliberate
interaction can retry it. Sends and accepted text mutations
record the actor inside their existing transaction. Explicit voice joins record
the current actor before admission completes. Idle connections, background
watches, automatic reconnect maintenance, incoming delivery, and provider polling
do not constitute activity. Period totals count distinct users across the whole
interval, independently of daily unique counts.

Each newly committed message increments its server/day counter alongside the
existing global send counter, message, outbox intent, and author activity.
Transaction rollback removes all those effects. Duplicate client IDs and broker
redelivery do not inflate sends. Edits, redactions, departures, and channel purges
do not decrement historical sent-message totals.

Standalone observations write the existing terminal server fence in the same
MongoDB transaction. Terminal server deletion removes Servers' first-join rows
and Communications' scoped activity/counters through their existing owned-data
purges; late observations cannot recreate them. Global identifier-free counters
remain retained. No service reads another service's database, and Gateway does
not aggregate responses.

## Graphs and compatibility

Both clients render daily bars and accessible daily values using existing platform
primitives. Daily active-user bars must never be summed into a period total. Zero
and unknown history have distinct explanations. CSV export remains a separate
capability. Total membership uses a line chart with accessible daily values.

### Daily total membership

`total_members` uses the existing indicator shape. Its `count` is the membership
on the selected end date, **never the sum of daily counts**. Each known day shows
its closing count; today shows committed membership observed so far. The owner is
included. Joins and rejoins increase membership; departures and bans decrease it.
First-ever joins remain a distinct indicator with unchanged semantics.

Migration `0013_member_growth` seeds actual memberships under a write fence and
records a separate migration-owned `membership_started_at`. Existing servers
track from that instant; new servers track from creation. Earlier dates are null,
the cutover day is partial, and unchanged known dates carry the preceding count.
The snapshot table's `(server_id, day)` primary key supports one preceding lookup
and a bounded requested-date read. Missing covered baselines fail as unavailable.

Membership writers count actual current rows through the existing membership
index and upsert today's snapshot inside their existing server-locked transaction.
Bootstrap records its owner baseline on the root's UTC creation date, so creation
spanning midnight cannot leave a covered date without a baseline. Later writes
sample database time after acquiring the lock. Failed transactions roll back
both effects; replay paths do not record another transition. No scheduled job or
broker delivery decides totals. Terminal deletion removes scoped snapshots with
the other Servers-owned operational rows.

Shared validates the additive field when present. Older Servers responses without
it show feature-unavailable feedback while existing metrics remain usable. Chart
lines never bridge unknown days. Single points, zero counts, and unchanged counts
remain visible; membership is independent of the activity indicators.

Drain old Servers writers before migration, then start compatible Servers before
new clients. Readiness requires revision `0013_member_growth`, compatible columns,
coverage, the primary key, and a validated nonnegative count check. Runtime can
maintain snapshots but cannot rewrite coverage. Downgrade refuses retained
snapshots; rollback presentation while keeping compatible Servers/schema and
prefer forward repair. This feature adds one Servers migration, no App/Infra
migration, environment variable, runtime dependency, route, or event contract.

DIS-88's date/coverage rules and transaction-owned counting are reused. Its global
facts have no server attribution. Its optional Datadog dashboard remains a staff
surface: tenant-specific exports, embed credentials, provider sessions, and native
embedding are unnecessary for this contract. No account/user identifiers or new
server metrics are exported to Datadog. Datadog secure embeds require separate
tenant dashboards and provider sessions do not support per-session revocation;
see [Datadog secure embedded dashboards](https://docs.datadoghq.com/dashboards/sharing/secure_embedded_dashboards/).

## Schema rollout

Add one Servers migration, `0012_server_metrics`, and one Communications migration,
`0006_server_metrics`. App and Infra add no migrations. New environment variables
and runtime dependencies: **None**. Existing internal credentials remain scoped to
approved backend runtimes.

Drain older Servers and Communications writers before migrating, reconcile the
scoped MongoDB runtime role through Infra bootstrap, migrate once per owner, then
start compatible images. Readiness requires the new revision, stored coverage,
tables/collections, and metric indexes. Enable clients only after both owners are
ready. Runtime may read but cannot rewrite cutover state. Scoped MongoDB facts
permit removal for terminal purge; global aggregate removal remains denied.

Servers allows rollback only before any first join recorded after cutover; it
refuses loss of tracked history. Unused legacy seeds can be reconstructed from
their retained sources. Communications retains its forward-only migration runner.
An older binary does not recognize the new schema head; prefer forward repair
after enabling writers. Disabling a client screen must not delete metric history.

## Implementation prerequisites

The DIS-87 worktrees preserve these base revisions. Servers, Communications and
Infra depend on DIS-88 changes that were on `dev` but absent from inspected `main`;
integrate those prerequisite histories before the dependent feature.

| Repository | Preserved base |
| --- | --- |
| App (`main`) | `b41f6a1b9bbd060be45513ef421f3f0fffa43160` |
| Servers (`feature/DIS-88`) | `1c5560f359b1725e3bcbf0dc4bbe89ae4d9ae927` |
| Communications (`feature/DIS-88`) | `cfd7c0834a56245fb9aec83168ecfff7ec6b9792` |
| Infra (`feature/DIS-88`) | `0e255e8a01a882fdbdd35899a96c850acf060dd2` |
