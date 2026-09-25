# ADR 0008: Mobile resumes from contiguous channel history

## Decision

The first recent history page establishes Mobile's sequence anchor. On a retry,
Mobile sends the last sequence it has without a gap from that anchor, even if a
newer live message is already visible. Older pages precede the anchor and do not
change it. Messages from history, replay, and live delivery are merged by
persisted identity and shown in sequence order.

For example, seeing 10, 11, and 13 means retrying after 11 so that 12 can still
arrive. Retrying after the highest visible sequence, 13, would lose it. If the
first history load fails, Mobile has no anchor and retries the initial load.

## Consequences

Replay may repeat messages already on screen; Mobile deduplicates them. This is
currently exercised through the shared fixture, not a production Mobile socket.
The native credential handshake and real Gateway/Communications verification
remain necessary before claiming recovery across a network disconnect.
