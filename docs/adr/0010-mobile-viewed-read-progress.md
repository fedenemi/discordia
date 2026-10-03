# ADR 0010: Mobile advances read progress from visible messages

## Decision

Mobile proposes the highest message sequence actually visible in the active conversation viewport, capped by the uninterrupted sequence from the recent history page. It sends that sequence through the shared Gateway adapter. Notifications validates access and stores the effective progress. A failed write stays visible with a manual retry; a successful write invalidates that server in the shared unread session owner, which obtains a fresh authoritative snapshot. Mark-all uses the server command and reconciles every represented server even if the request fails.

## Why

Receiving a WebSocket event or loading history does not mean a person viewed it. A later event can arrive before an earlier sequence, so marking the highest received number would clear activity the client has not recovered. Native layout and scroll events give Mobile its own observation boundary; the Web DOM observer cannot be reused. Notifications remains the only authority for read state, including concurrent arrivals and partial mark-all updates.

## Consequences

Read progress may lag until a layout or scroll event and a successful request. Backgrounded Mobile does not propose new progress; its separate unread feed suspends while backgrounded and resubscribes with a fresh baseline on foreground. The client does not silently retry failed writes or guess that all indicators disappeared after mark-all. Physical Android verification remains necessary for viewport behavior and DIS-273's integrated unread delivery acceptance.
