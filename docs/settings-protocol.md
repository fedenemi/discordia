# Live server settings

Communications delivers settings revision hints on the existing authenticated
Gateway `/ws`. Servers owns metadata, membership and its transactional outbox;
clients refresh authoritative HTTP detail after a newer hint. This is independent
of navigation access revisions and the unread publication gate.

The [Servers settings v1 ADR](https://github.com/discordia-is2/discordia-servers/blob/69e54925231b339e8b7938fe107244703cf1df08/docs/adr/0010-server-settings-contract.md#settings-event-and-socket-controls)
owns exact wire shapes and the canonical save-to-refresh sequence. Browser clients
use `discordia.auth.v1` plus `discordia.jwt.<access-token>` subprotocols; native
clients use bearer authorization. Credentials never belong in control bodies.

## Controls and authority

Subscribe and unsubscribe use `server.settings.subscribe.v1` and
`server.settings.unsubscribe.v1` with exactly `server_ids`: 1–100 unique canonical
UUID strings. Subscribe adds scopes; the limit is 500 active or pending scopes per
socket. Invalid fields, duplicates, malformed IDs and over-cap batches fail with
`error` / `validation_error` before any scope changes. Valid batches have independent
per-scope outcomes. Unsubscribe acknowledges every requested ID, including absent
ones; repeated subscribe replaces its admission generation and rechecks membership.

`server.settings.ready.v1` and `server.settings.invalidated.v1` carry exactly
`server_id` and `settings_version`. Revisions are canonical positive decimal
strings through `9223372036854775807`; no JavaScript number conversion is safe.
`server.settings.unsubscribed.v1` and `server.settings.unavailable.v1` carry only
`server_id`. Unavailable deliberately does not distinguish absent, inaccessible,
suspended or deleted scopes. Other authorized scopes remain usable.

Current active membership is enough, including ordinary and zero-role membership.
Channel visibility and settings-management grants are irrelevant. The existing
internal navigation admission endpoint supplies membership incarnation, independent
settings revision and access revision. Missing settings revision support is a
temporary `delivery_unavailable`, not a denial; existing navigation remains compatible
with older Servers responses. Settings revision never changes an access fence.

## Ordering, delivery and recovery

The process reserves every scope before admission awaits. Per-scope locks serialize
ready before pending invalidations, and the highest revision coalesces duplicate or
out-of-order events. Each notice rechecks current membership and exact incarnation,
identity and lifecycle fences. A retired generation cannot be restored by a late
provider result. Eight process-wide slots bound settings admission requests.

Every instance binds `servers.settings_changed.v1` on `discordia.events` to its
existing, uniquely named durable revocation queue. The strict envelope contains
only event ID/type/time plus `server_id` and `settings_version` payload fields.
Names, URLs, grants and image bytes never enter a notice. Do not share an instance
queue name: competing consumers would split enforcement and metadata delivery.

Temporary provider failures suppress the notice, preserve its pending revision,
report `error` / `delivery_unavailable` with the affected server ID, and requeue the
durable event. Malformed settings messages enter the existing domain-event
`<RABBITMQ_EVENTS_QUEUE_NAME>.failed` queue as safe ID/type/failure-code metadata;
the untrusted body is never copied. Failure-record publication must succeed before
the original message is acknowledged. No exactly-once delivery is promised.

All writes share the socket writer lock and a four-second deadline. Failed writes
close and clean the whole socket. Unsubscribe, disconnect and shutdown retire owned
tasks; existing session/membership revocation and server suspension/deletion cleanup
also include pending settings scopes. Server deletion removes only that scope;
existing global-socket suspension/revocation behavior remains in force.

A passive probe and process-owned monitor verify the revocation queue and consumer.
Detected loss fences new settings admission, closes old settings sockets and rebuilds
the same durable bindings with bounded retry. Reconnect requires fresh authorization
and ready. A bound consumer or connected socket does not prove publisher catch-up;
HTTP/focus/reconnect remain recovery paths during outages.

## Verification and rollout

Unit tests exercise strict controls, limits, revisions, races, current membership,
timeouts and cleanup. `tests/integration/test_settings_fanout.py` runs with
`RUN_RABBITMQ_INTEGRATION_TESTS=1` and the isolated test environment; CI includes it
in the RabbitMQ integration gate.

From this repository, run the real-stack proof with WSL:

```bash
bash scripts/assert-settings-live.sh /absolute/path/to/discordia-infra /absolute/path/to/DIS-305/discordia-servers
```

The runner reuses DIS-305's isolation support and unchanged Infra `local-up.sh` in
a private fixture. It builds two copies of this Communications source, verifies one
established Gateway socket on each backend, then checks real committed name saves,
an unopened subscribed server, denied delivery, authoritative HTTP readback, fresh
reconnect ready and real membership-ban eviction. It preserves the developer stack,
removes its own containers/volumes and retains safe raw protocol evidence separately
under `/tmp/discordia-settings-evidence.*`. This is provider evidence; it does not
claim Web or installed-Android editor acceptance.

Deploy compatible consumers on every instance before coordinating producer/client
rollout. Rollback removes proactive refresh; preserve committed Servers/outbox data
and use HTTP recovery. No publication catch-up or bounded outage delivery guarantee
is added. New environment variables: **None**. New migrations: **0**. New runtime
dependencies: **None**. Existing `SERVERS_*`, `RABBITMQ_*` and unique per-instance
`RABBITMQ_REVOCATION_QUEUE_NAME` configuration is reused.
