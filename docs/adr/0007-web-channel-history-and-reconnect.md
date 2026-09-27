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

The UI and its tests use a fixture. The real browser connection still depends on
the credential transport approved in DIS-199. The current protocol confirms that
the WebSocket opened, but does not confirm that channel subscription finished;
the real adapter will need that signal to preserve the ordering decided here.
These tests do not demonstrate authorization, persistence, or delivery between
instances.
