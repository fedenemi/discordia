# ADR 0009: Mobile resumes from contiguous channel history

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
