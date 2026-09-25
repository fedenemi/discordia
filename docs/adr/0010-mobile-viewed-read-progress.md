# ADR 0010: Mobile advances read progress from visible messages

## Decision

Mobile proposes the highest message sequence actually visible in the active conversation viewport, capped by the uninterrupted sequence from the recent history page. It sends that sequence through the shared Gateway adapter. Notifications validates access and stores the effective progress. A failed write stays visible with a manual retry; leaving and returning to server navigation reloads unread indicators. Mark-all uses the server command and reloads indicators even if the request fails.

## Why

Receiving a WebSocket event or loading history does not mean a person viewed it. A later event can arrive before an earlier sequence, so marking the highest received number would clear activity the client has not recovered. Native layout and scroll events give Mobile its own observation boundary; the Web DOM observer cannot be reused. Notifications remains the only authority for read state, including concurrent arrivals and partial mark-all updates.

## Consequences

Read progress may lag until a layout or scroll event and a successful request. Backgrounded Mobile does not propose new progress. The client does not silently retry failed writes or guess that all indicators disappeared after mark-all. Physical Android verification is still needed for viewport behavior and the integrated Gateway flow.
