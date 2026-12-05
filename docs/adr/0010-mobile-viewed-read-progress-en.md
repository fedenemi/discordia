> English translation of [`0010-mobile-viewed-read-progress.md`](0010-mobile-viewed-read-progress.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0010: Mobile advances read progress from visible messages

## Context

Notifications stores per-channel read progress, and Mobile must decide which sequence to propose for the active conversation. Receiving a WebSocket event or loading history does not mean a person viewed a message, and a later event can arrive before an earlier sequence. Web detects visibility with a DOM observer that native screens cannot reuse. Progress writes and mark-all can fail, and the client must not guess the resulting unread state.

## Decision

Mobile proposes the highest message sequence actually visible in the active conversation viewport, capped by the uninterrupted sequence from the recent history page. It sends that sequence through the shared Gateway adapter. Notifications validates access and stores the effective progress. A failed write stays visible with a manual retry; a successful write invalidates that server in the shared unread session owner, which obtains a fresh authoritative snapshot. Mark-all uses the server command and reconciles every represented server even if the request fails.

## Why

Receiving a WebSocket event or loading history does not mean a person viewed it. A later event can arrive before an earlier sequence, so marking the highest received number would clear activity the client has not recovered. Native layout and scroll events give Mobile its own observation boundary; the Web DOM observer cannot be reused. Notifications remains the only authority for read state, including concurrent arrivals and partial mark-all updates.

## Consequences

Read progress may lag until a layout or scroll event and a successful request. Backgrounded Mobile does not propose new progress; its separate unread feed suspends while backgrounded and resubscribes with a fresh baseline on foreground. The client does not silently retry failed writes or guess that all indicators disappeared after mark-all. Physical Android verification remains necessary for viewport behavior and DIS-273's integrated unread delivery acceptance.

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision
above is unchanged._ The options below are taken from this ADR or a linked document; this
section only gathers them.

- **Recorded — marking messages read when a WebSocket event arrives or history loads.**
  Neither means a person viewed them.
- **Recorded — marking the highest received number.** A later event can arrive before an
  earlier sequence, so it would clear activity the client has not recovered.
- **Recorded — reusing the Web DOM observer.** It cannot be reused; native layout and
  scroll events give Mobile its own observation boundary.
- **Recorded — silently retrying failed writes, or assuming every indicator disappeared
  after mark-all.** Notifications remains the only authority for read state; a failed
  write stays visible with a manual retry and mark-all reconciles every represented
  server.
- **Recorded — proposing progress while backgrounded.** Backgrounded Mobile proposes
  none; its unread feed suspends and resubscribes with a fresh baseline on foreground.
