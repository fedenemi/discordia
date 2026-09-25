# Web unread indicators

## Decision

Web reads the Notifications per-server snapshot through Gateway. Notifications
decides which text channels are visible and unread; Web only renders the returned
channel IDs and server flag. Requests use the current access token, and results
from a replaced login session are discarded.

The list and detail load a fresh snapshot when opened. A person can also refresh
the indicators without leaving the screen. We do not poll or infer read state from
chat messages: the current Web chat has no authenticated realtime contract, and
the snapshot is the owned source of truth.

## Consequences

Indicators can become old while a screen stays open until refreshed. A failed
server read removes that server's previous indicator, keeps successful snapshots
for other servers, and leaves server navigation available with a retry control.
The local unread endpoint is disabled until its providers are ready, so automated
adapter and UI checks do not prove the live Gateway flow.
