> English translation of [`0006-web-unread-indicators.md`](0006-web-unread-indicators.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0006: Session-wide unread indicators

## Context

Web and Mobile show unread badges for servers and text channels, but unread state
and scope access belong to Notifications. Live changes reach the clients over a
Gateway `/ws` feed whose deliveries can have gaps, arrive as duplicates, or stop
during reconnects, token renewal, backgrounding and source outages, so badge values
must always be recoverable from an authoritative snapshot. The feed has to outlive
route changes within a session and be fully retired on logout or session
replacement. The number of servers, reads and frames a session handles must also
stay bounded.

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
uses the current access token in its bearer header. Logout and session
replacement close connections, cancel reads, clear cached snapshots, and reject
late results. Same-session token renewal admits a replacement connection and
promotes it only after its own readiness, snapshots, and required recovery
barriers are satisfied.

The feed carries versioned invalidation and recovery controls, not unread counts.
The owner waits for matching `notification.ready.v1` before starting a baseline.
Each new scoped invalidation dirties its server and triggers an authoritative
HTTP read. A change that arrives during a read remains dirty and receives one
serialized follow-up. Successful visibility-based mark-read writes dirty their
server; mark-all reads all represented scopes after success or failure. The
visibility and contiguous-sequence rules in ADRs 0008 and 0010 remain unchanged.

A state-control ACK confirms receipt of the highest control sequence actually
received; it does not confirm that snapshot reads have completed. A
`notification.recovery_required.v1` control instructs the client to reconcile
its selected `server_ids` or `all` scopes. The control's reason or new sequence
does not by itself request another resync. The client requests resync when its
delivery or checkpoint counters reveal a missing interval. Heartbeat silence
starts bounded snapshot recovery without a resync. If a recovery control itself
arrives across a genuine missing delivery sequence, that observed gap still
requests resync. Duplicate or lower-sequence controls are receipt-ACKed without
scheduling fresh reconciliation. Recovery snapshots use the existing bounded
read scheduler, and a fresh healthy checkpoint must cover the recovery target
before ordinary recovery returns to healthy state. A scoped control stays
scoped; `source_gap` alone does not broaden it to unrelated servers.

For an ordinary recovery without an observed unhealthy-source interval, the
sequence is:

```mermaid
flowchart LR
  gap[Client observes a delivery or checkpoint gap] --> request[Client requests resync]
  request --> response[Server sends recovery control at a newer delivery sequence]
  response --> ack[Client ACKs receipt]
  ack --> reads[Client reads the control's selected snapshot scopes]
  reads --> covered[Snapshots cover the recovery target]
  checkpoint[Fresh healthy checkpoint covers target] --> complete[Both recovery conditions are satisfied]
  covered --> complete
  complete --> settled[Healthy idle; no unread GETs]
```

The wire does not identify the cause of a `source_gap` control. A source
incident is opened by observed unhealthy-checkpoint evidence, not by that reason
alone. Repeated unhealthy checkpoints at the same target do not restart its
initial pass. Once the source reports caught up, the later all-scope recovery
control establishes the final snapshot barrier. A healthy heartbeat cannot erase
that pending barrier or a failed snapshot pass; the session remains degraded
until current snapshots cover the final target. If the all-scope control arrived
before the unhealthy checkpoint, its receipt and snapshot coverage can satisfy
the initial pass when they already cover that checkpoint's target.

## Consequences

Each server has at most one active unread GET, with at most eight reads in flight
for the session. Snapshot GETs time out after four seconds and accept at most
10,000 channel IDs and 512 KiB. The feed supports 500 represented servers;
command pages contain at most 100 IDs and control frames are capped at 8 KiB.
Ordinary baseline and invalidation reads have up to three retries at 250 ms,
1 s, and 4 s; recovery passes make one attempt per scope. Command responses use
a four-second deadline with three retries at those delays. Reconnect backs off
at 250 ms, 1 s, 4 s, then no more often than once every 30 s.

Healthy idle heartbeats do not cause unread GETs. A four-second heartbeat gap,
delivery gap, missing checkpoint, or later publisher epoch starts or joins
bounded recovery based on the observed gap. A recovery control reconciles its
selected scopes without causing a resync echo. During a real unhealthy-source
interval, the initial and final snapshot barriers remain separate from receipt
ACKs. Failed recovery snapshots stay stale until a new readiness/recovery
signal, foreground, navigation, or explicit retry; recovery does not add a
timer-driven GET loop. Confirmed denial or uncertain provider authorization
hides the affected badge.

Mobile suspends the feed while backgrounded and establishes a new subscription
and snapshot baseline on foreground. Candidate token connections keep their
receipt counters, snapshots, and recovery coverage isolated until promotion;
late reads are rejected by the current session, scope incarnation, and owning
attempt fences.

The HTTP snapshot path and fields remain unchanged. The implementation adds no
App environment variables or migrations. The cross-service protocol decision
remains in the canonical
[DIS-272 unread contract](../../../discordia-infra/docs/contracts/unread-notifications-v1.md).
Automated App tests cover client parsing, scheduling, session and platform
lifecycle behavior; they do not prove integrated service delivery. DIS-274's
targeted Web and Android runtime report should identify the tested browser or
device and App build/source input. That gate does not complete DIS-273's remaining
integrated platform, voice, or parent latency acceptance.

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision
above is unchanged._ **Recorded** options are already rejected in this ADR or in a linked
document. **Comparable** options are ruled out by the constraints cited; the repository
does not record that they were evaluated when the decision was made.

- **Recorded — inferring unread state from message activity or transport counters.**
  Notifications is authoritative for unread state and scope access; only a validated
  snapshot determines badge values.
- **Recorded — carrying unread counts on the feed.** The feed carries versioned
  invalidation and recovery controls; values come from the existing HTTP snapshot,
  whose path and fields stay unchanged.
- **Recorded — a timer-driven unread GET loop.** Recovery does not add one, and healthy
  idle heartbeats cause no unread GETs; reads follow invalidations, readiness and
  recovery signals, foreground, navigation or an explicit retry.
- **Recorded — one feed per screen.** The provider is mounted above route navigation so
  that list, detail and conversation changes do not replace the feed or discard the
  represented server scopes.
- **Recorded — treating a state-control ACK as completed reconciliation.** The ACK
  confirms receipt only; snapshot coverage and a fresh healthy checkpoint are separate
  conditions.
- **Comparable — multiplexing unread controls into the chat socket.** The decision uses
  a separate notification feed.
  [ADR 0013](0013-voice-presence-navigation-en.md) records that multiplexing all features
  into one socket would require changing the existing chat, call and unread lifetimes.
