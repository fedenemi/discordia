# ADR 0008: Mobile resumes from contiguous channel history

## Decision

Mobile reads authorized channel history through Gateway HTTP and uses the shared
history state. The first recent page establishes the recovery anchor. On a
retry, Mobile sends the last sequence it has without a gap from that anchor in
the native WebSocket `subscribe.after` command. Older pages do not move the
anchor. History, replay, and live events merge by persisted identity and appear
in sequence order.

For example, seeing 10, 11, and 13 means retrying after 11 so that 12 can still
arrive. Retrying after the highest visible sequence, 13, would lose it. If the
first history load fails, Mobile has no anchor and retries the initial load.

## Consequences

Replay may repeat messages already on screen; Mobile deduplicates them. The
native adapter uses the current in-memory access token for both HTTP and the
WebSocket handshake, and tests cover the client contracts.

Communications currently sends `connected` for socket readiness before it
finishes a channel subscription and sends no subscription acknowledgement.
Mobile may therefore read initial history before the subscription is active,
leaving a possible gap. A server acknowledgement after admission and recovery
is needed before the first history read can establish a gap-free boundary.
Physical Android and live multi-instance verification are still pending.
