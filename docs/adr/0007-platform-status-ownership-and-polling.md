# Platform status ownership and updates

Status: accepted; the polling choice is superseded by
[ADR 0008](0008-payload-dispatch-live-updates.md) and was removed from Web and
Android in DIS-391, which also added the `platform.status.changed` live event.
Users ownership stands. The Backoffice status page is unchanged until DIS-392.

## Decision

Keep staff-declared incidents in a separate Users module and its PostgreSQL database.
Reuse current sessions and staff authorization. Backoffice writes; Web and Android
read through Gateway. Do not add another service for this small capability.

Clients poll on login, foreground return and every 30 seconds after a completed read.
No RabbitMQ event is added: rare announcements tolerate this delay. Live chat still
needs broker fan-out because connected sockets belong to different processes.

## Consequences

Users deliberately owns a small operational capability beyond identity. Its failure,
or Gateway failure, also prevents status reads; this is not an independent outage page.
“Operational” means no declared incident, not passing health probes. Failed reads
show unavailable/stale data. Degradation takes precedence over maintenance.

Publication UUIDs make explicit retries safe. Keep original content and author;
resolution retains the first resolver/time. No editing, deletion or automatic probe
suggestions are included. See the [contract](../contracts/platform-status-v1.md).
