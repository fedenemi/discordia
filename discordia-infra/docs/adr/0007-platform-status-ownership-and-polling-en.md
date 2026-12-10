> English translation of [`0007-platform-status-ownership-and-polling.md`](0007-platform-status-ownership-and-polling.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# Platform status ownership and updates

Status: accepted; the polling choice is superseded by
[ADR 0008](0008-payload-dispatch-live-updates-en.md) and was removed from Web and
Android in DIS-391, which also added the `platform.status.changed` live event.
Users ownership stands. The Backoffice status page is unchanged until DIS-392.

## Context

Platform staff need to declare incidents, each a title, description, kind and list of
affected services, and Web and Android need to show them. The
[contract](../contracts/platform-status-v1.md) defines the status as declared state,
not as the result of health probes. The capability needs an owning service and a way
for clients to learn about changes. [ADR 0001](0001-consolidate-service-boundaries-en.md)
avoids new services without a scaling or ownership need, and staff authorization
already lives in Users.

## Decision

Keep staff-declared incidents in a separate Users module and its PostgreSQL database.
Reuse current sessions and staff authorization. Backoffice writes; Web and Android
read through Gateway. Do not add another service for this small capability.

Clients poll on login, foreground return and every 30 seconds after a completed read.
No RabbitMQ event is added: rare announcements tolerate this delay. Live chat still
needs broker fan-out because connected sockets belong to different processes.

## Alternatives discarded

This section was added on 2026-12-04, after the decision. It lists the technically
comparable options and why the decision above is preferred under constraints the
repository documents. It is not a record of a discussion held when the decision was
made, except where it quotes the Decision text.

- **A dedicated status service with its own database.** It would add a deployment, a
  database and a Gateway upstream for one small capability, which
  [ADR 0001](0001-consolidate-service-boundaries-en.md) rejects when there is no scaling
  or ownership need. It would keep incidents readable while Users is down, but not
  while Gateway is down, so it would still not be an independent outage page.
- **Servers or Notifications as the owner.** Incidents are platform-wide and are
  written by platform staff. Users owns global staff state
  ([system architecture](../system-architecture-en.md)); Servers owns community-scoped
  data, and Notifications owns notification state and delivery. Either would hold a
  fact outside its ownership, with the same Gateway dependency.
- **Status computed from health probes.** A probe reports whether an endpoint answered
  from where the probe ran. An incident is a staff-written title, description, kind
  and list of affected services, and the [contract](../contracts/platform-status-v1.md)
  defines the status as declared state. Probe-driven suggestions are not included.
- **Pushing changes over RabbitMQ and the existing WebSocket instead of polling.** The
  Decision records the reason it was not chosen then: rare announcements tolerate a
  30-second delay. [ADR 0008](0008-payload-dispatch-live-updates-en.md) later adopted
  this option for all live updates, as the status line above states.

## Consequences

Users deliberately owns a small operational capability beyond identity. Its failure,
or Gateway failure, also prevents status reads; this is not an independent outage page.
“Operational” means no declared incident, not passing health probes. Failed reads
show unavailable/stale data. Degradation takes precedence over maintenance.

Publication UUIDs make explicit retries safe. Keep original content and author;
resolution retains the first resolver/time. No editing, deletion or automatic probe
suggestions are included. See the [contract](../contracts/platform-status-v1.md).
