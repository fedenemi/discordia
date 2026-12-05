> English translation of [`0009-mobile-channel-history-cursor.md`](0009-mobile-channel-history-cursor.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0009: Mobile resumes from contiguous channel history

## Context

Mobile shows authorized channel history read through Gateway HTTP together with
live messages from a native WebSocket subscription. After a disconnect it resumes
with `subscribe.after`, so it needs a sequence that cannot skip a message even when
the received sequences have a gap. History, replay and live events overlap, and
older pages load separately from the recent page. Communications reports socket
readiness (`connected`) before it finishes admitting a channel subscription
(`subscribed`).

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

Communications sends `connected` for socket readiness before it
finishes a channel subscription. Mobile waits for `subscribed`,
which Communications sends after admission and recovery, before reading initial
history. The live subscription therefore covers messages committed after the
HTTP page. Physical Android and live multi-instance verification remain pending.

## Mutation recovery

Message edits retain their original creation sequence. After every new channel
admission, Shared refreshes HTTP history through the oldest represented message,
including pages loaded before disconnection. Results merge by message ID and
highest revision, retaining newer live events. Refresh cancellation and readiness
are tied to the current connection; failure cannot unlock an uncertain edit.
Received deletion tombstones stay in internal cursor tracking without rendering
removed content. See the [message editing guide](../message-editing.md).

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision
above is unchanged._ **Recorded** options are already rejected in this ADR or in a linked
document. **Comparable** options are ruled out by the constraints cited; the repository
does not record that they were evaluated when the decision was made.

- **Recorded — retrying after the highest visible sequence.** The example above shows
  the loss: after seeing 10, 11 and 13, retrying after 13 never delivers 12.
- **Recorded — moving the anchor when older pages load.** Older pages do not move it;
  the contiguous run is measured from the first recent page.
- **Recorded — reading initial history at `connected`.** Mobile waits for `subscribed`,
  sent after admission and recovery, so the live subscription covers messages committed
  after the HTTP page.
- **Recorded — resuming without an anchor when the first load fails.** Mobile retries
  the initial load instead.
- **Comparable — a Mobile-only history state.** Mobile uses the shared history state,
  the same merge by persisted identity and sequence that
  [ADR 0007](0007-web-channel-history-and-reconnect-en.md) records for Web.
