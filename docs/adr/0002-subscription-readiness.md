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
