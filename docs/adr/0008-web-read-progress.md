# ADR 0008: Web read progress

## Decision

Web proposes the last **contiguous** sequence visible within the channel view
while the tab and window are active. It waits for the first history page; one
isolated live event is not proof that earlier messages were seen. Notifications
validates access and the sequence, stores progress that never moves backward,
and returns the effective progress.

“Mark all as read” does not send a sequence chosen by Web: Notifications captures
the accessible activity in each channel. After that request, Web fetches read
markers again even if some channels failed. A failed request is shown and can be
retried; the client does not clear markers on its own.

## Reason and limit

Opening a channel or receiving a background message does not prove the person
saw it. Marking the highest received sequence could hide an unseen gap. Browser
visibility is a practical signal, not human confirmation of reading.

The message UI still uses a fixture: live integration awaits the WebSocket
credentials from DIS-199 and the subscription acknowledgement described in ADR
0007. Notifications routes are disabled by default, and their access and
sequence providers remain pending. Tests for this decision verify client
behavior, not integrated delivery between services.
