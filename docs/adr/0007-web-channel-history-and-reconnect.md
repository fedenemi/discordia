# ADR 0007: Web channel history and reconnect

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
