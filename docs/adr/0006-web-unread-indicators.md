# ADR 0006: Session-wide unread indicators

## Decision

Notifications remains authoritative for unread state and scope access. Web and
Mobile consume its per-server HTTP snapshot through Gateway; only `hasUnread` and
the visible text-channel IDs in a validated snapshot determine badge values. The
client never infers unread state from message activity or transport counters.

One shared `NotificationSessionProvider` owns unread snapshots and a separate
Gateway `/ws` notification feed for each authenticated session. It is mounted
above Web and Mobile route navigation, so list/detail/conversation changes do not
replace the feed or discard represented server scopes. The browser uses the
approved `discordia.auth.v1` plus `discordia.jwt.<access-token>` handshake; native
uses the current access token in its bearer header. Logout and session replacement
close connections, cancel reads, clear cached snapshots, and reject late results.
Same-session token renewal admits a replacement connection, waits for readiness,
and reconciles current snapshots before retiring the old connection.

The feed carries versioned invalidation and recovery controls, not unread counts.
The owner waits for matching `notification.ready.v1` before starting a baseline.
Each new scoped invalidation dirties its server and triggers an authoritative
HTTP read. A change received during a read is coalesced into one serialized follow-up.
Successful visibility-based mark-read writes dirty their server; mark-all reads
all represented scopes after success or failure. The visibility and contiguous
sequence rules in ADRs 0008 and 0010 remain unchanged.

## Consequences

Each server has at most one active unread GET, with at most eight reads in flight
for the session. Snapshot GETs time out after four seconds and accept at most
10,000 channel IDs and 512 KiB. The feed supports 500 represented servers; command
pages contain at most 100 IDs and control frames are capped at 8 KiB. Ordinary
baseline and invalidation reads have up to three retries at 250 ms, 1 s, and 4 s;
recovery passes make one attempt per scope. Command responses use a four-second
deadline with three retries at those delays. Reconnect backs off at 250 ms, 1 s,
4 s, then no more often than once every 30 s. Recovery controls are acknowledged
on receipt, while the feed remains degraded until current snapshots reconcile.

Healthy idle heartbeats do not cause unread GETs. A four-second heartbeat gap,
delivery gap, publisher change, or recovery control starts a bounded reconciliation.
If live readiness is unavailable, the client performs at most one initial fallback
snapshot read per represented scope; reconnect timers do not repeat fallback reads.
Transient failures keep the last snapshot explicitly stale. Confirmed denial or
uncertain provider authorization hides the affected badge. Retry and focus actions
can recover degraded state but do not replace healthy live delivery. Mobile suspends
the feed while backgrounded and establishes a new subscription and snapshot baseline
on foreground.

The HTTP snapshot path and fields remain unchanged. Older services can continue to
serve snapshots while the live state is visibly degraded. DIS-271 adds no App
environment variables or migrations and introduces no new ADR because the
cross-service protocol decision is recorded in the canonical
[DIS-272 unread contract](../../../discordia-infra/docs/contracts/unread-notifications-v1.md).
Automated App tests cover client parsing, scheduling, session and platform lifecycle
behavior; they do not prove integrated service delivery. DIS-273 owns real-stack Web
and Android acceptance, including measuring the parent target of at most five seconds
from committed Notifications state to badge update.
