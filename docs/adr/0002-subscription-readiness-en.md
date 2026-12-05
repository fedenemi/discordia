> English translation of [`0002-subscription-readiness.md`](0002-subscription-readiness.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0002: Confirm channel readiness after recovery

## Context

A client that opens or reconnects to a channel combines two sources: an HTTP
history page and live events on the WebSocket connection. A `subscribe` command
can carry an `after` sequence cursor to recover messages missed while the client
was away (`SubscribeCommand` in `app/modules/realtime/schemas.py`). The
`connected` event only confirms the WebSocket handshake, so the client has no
signal telling it when channel delivery and recovery are actually in place.

## Decision

`connected` confirms only the WebSocket handshake. After a successful `subscribe`,
Communications authorizes the channel, binds live delivery, replays any requested
MongoDB gap, and releases buffered events. It then sends `subscribed` with the
channel ID. Rejected subscriptions send an error and never send `subscribed`.

## Why

Clients need a clear boundary before reading their first HTTP history page.
Without it, a message could be saved after the page was read but before the
channel subscription became active. Waiting for `subscribed` closes that gap;
replayed and live messages may still overlap the page, so clients deduplicate.

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision above is unchanged._

**Recorded** marks an option this record or a linked document already rejects;
the reason is lifted from there. **Comparable** marks a technically comparable
option ruled out by the cited constraint; the repository does not record that it
was evaluated when the decision was made.

- **Recorded — treating `connected` as channel readiness.** `connected` confirms
  only the WebSocket handshake. A message saved after the client read its
  history page but before the subscription became active would be missed
  ("Why").
- **Comparable — an exactly-once boundary with no overlap between the history
  page, the replay and live delivery.** The record accepts overlap and has
  clients deduplicate. The
  [engineering standards](../../../discordia-infra/docs/engineering-standards.md#contracts-and-reliability)
  tell consumers never to assume exactly-once delivery from a queue, network or
  client.
- **Comparable — client polling of HTTP history instead of a readiness
  signal.** [ADR 0004](0004-authorized-voice-observers-en.md) rejects polling for
  voice presence because it adds repeated requests without repairing ordering;
  the same gap between two reads would remain here.

## Consequences

- Clients wait for `subscribed` with the channel ID, not for `connected`, before
  reading their first HTTP history page.
- A rejected subscription returns an error and never `subscribed`, so a client
  never treats an unauthorized channel as ready.
- `subscribed` is sent only after the requested MongoDB gap has been replayed
  and buffered events released, so readiness waits for that recovery.
- Replayed and live messages may overlap the history page; delivery is not
  exactly-once and clients must deduplicate.
