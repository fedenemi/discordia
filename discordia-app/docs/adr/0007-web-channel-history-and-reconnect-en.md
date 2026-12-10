> English translation of [`0007-web-channel-history-and-reconnect.md`](0007-web-channel-history-and-reconnect.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0007: Web channel history and reconnect

## Context

A Web channel view combines persisted history, read over HTTP, with new messages
delivered over a live connection. The two sources can overlap or leave a gap
between them, events can arrive out of order, and the connection can drop and
reconnect. Paging older history and catching up after a reconnect read in opposite
directions from the messages already shown. Messages can also be edited or deleted
while the view is disconnected.

## Decision

Web loads persisted history through the read adapter and receives new messages
through the live connection. It opens the subscription before requesting the
first page, so messages arriving during that read merge with history without
leaving a gap.

Pagination requests sequences **before** the oldest one on the page. On
reconnect, Web requests sequences **after** the last known contiguous sequence.
It merges history, replay, and live events by message identity and channel
sequence. If the first page fails, it does not establish a recovery cursor and
offers to retry the read.

## Reason and consequences

Using only the last received event could skip a message when events arrive out
of order. Loading history before subscribing would also leave a gap between the
HTTP response and the live connection. Separate cursors make both reading
directions explicit.

Web defaults to the real browser adapter. Tests can explicitly inject a fixture.
The Gateway browser handshake carries the short-lived access token in the
approved subprotocol list. The shared socket adapter distinguishes `connected`
(socket readiness) from `subscribed` (channel admission and replay complete),
and resolves the connection only after the latter. The history hook therefore
cannot start its first HTTP read during pending channel admission. Authorization,
persistence, and delivery still require integrated runtime verification.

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
above is unchanged._ The options below are taken from this ADR or a linked document; this
section only gathers them.

- **Recorded — using the last received event as the reconnect cursor.** It could skip a
  message when events arrive out of order; Web requests sequences after the last
  contiguous one.
- **Recorded — loading history before subscribing.** It would leave a gap between the
  HTTP response and the live connection.
- **Recorded — one cursor for both directions.** Separate "before the oldest" and
  "after the last contiguous" cursors make both reading directions explicit.
- **Recorded — starting the first history read at `connected`.** That event reports
  socket readiness only. The shared adapter resolves after `subscribed`, so the read
  cannot start while channel admission is pending.
- **Recorded — establishing a recovery cursor when the first page fails.** Without that
  page there is nothing contiguous to resume from; Web offers to retry the read.
