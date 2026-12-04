# ADR 0002: Confirm channel readiness after recovery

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
  signal.** [ADR 0004](0004-authorized-voice-observers.md) rejects polling for
  voice presence because it adds repeated requests without repairing ordering;
  the same gap between two reads would remain here.
