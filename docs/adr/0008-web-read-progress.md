# ADR 0008: Web read progress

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
