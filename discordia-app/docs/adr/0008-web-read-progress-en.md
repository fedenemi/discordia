> English translation of [`0008-web-read-progress.md`](0008-web-read-progress.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0008: Web read progress

## Context

Notifications stores how far each person has read in each channel, and that
progress decides which unread badges remain. Web must choose when messages count
as read: opening a channel or receiving a background message does not prove the
person saw it, and received sequences can contain gaps. "Mark all as read" spans
many channels at once and can partially fail. Browser visibility is the practical
signal Web has, and it is not human confirmation of reading.

## Decision

Web proposes the last **contiguous** sequence visible within the channel view
while the tab and window are active. It waits for the first history page; one
isolated live event is not proof that earlier messages were seen. Notifications
validates access and the sequence, stores progress that never moves backward,
and returns the effective progress.

“Mark all as read” does not send a sequence chosen by Web: Notifications captures
the accessible activity in each channel. After the request, the shared unread
session owner reconciles snapshots for every represented server whether the
command succeeds or partially fails. A failed request is shown and can be retried;
the client does not clear badges optimistically or erase the command error.

## Reason and limit

Opening a channel or receiving a background message does not prove the person
saw it. Marking the highest received sequence could hide an unseen gap. Browser
visibility is a practical signal, not human confirmation of reading.

After a successful visibility-based progress write, Web invalidates the affected
server in the shared unread session owner, which fetches a fresh authoritative
snapshot. The live notification feed does not alter the visible contiguous-sequence
rule above. The DIS-272 feed contract and App client are implemented, but
automated client tests do not prove integrated delivery. DIS-273 owns the real-stack
Web and Android acceptance and the parent badge-latency measurement.

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision
above is unchanged._ **Recorded** options are already rejected in this ADR or in a linked
document. **Comparable** options are ruled out by the constraints cited; the repository
does not record that they were evaluated when the decision was made.

- **Recorded — marking a channel read when it is opened or when a background message
  arrives.** Neither proves that the person saw the message.
- **Recorded — marking the highest received sequence.** It could hide an unseen gap; Web
  proposes the last contiguous visible sequence, after the first history page.
- **Recorded — a sequence chosen by Web for "mark all as read".** Notifications captures
  the accessible activity in each channel itself.
- **Recorded — clearing badges optimistically.** The client does not; the shared unread
  owner reconciles snapshots whether the command succeeds or partially fails, and a
  failed request stays visible and retryable.
- **Comparable — advancing read progress from the live notification feed.** The feed
  does not alter the visible contiguous-sequence rule;
  [ADR 0006](0006-web-unread-indicators-en.md) limits it to invalidation and recovery
  controls.

## Consequences

- Progress only advances to the last contiguous sequence visible while the tab and
  window are active, and only after the first history page, so it can lag behind
  what has arrived.
- Web proposes progress; Notifications validates it, never moves it backward and
  returns the effective value.
- Badges never clear optimistically. A failed "mark all as read" stays visible and
  retryable, and the shared unread owner reconciles every represented server.
- Automated client tests do not prove integrated delivery; DIS-273 owns the
  real-stack Web and Android acceptance and the badge-latency measurement.
