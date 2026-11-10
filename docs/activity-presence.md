# Activity preference and effective presence

Users owns the private manual preference; Communications owns effective presence.
The clients use only Gateway. The canonical wire contracts are Infra's
[effective presence v1](../../discordia-infra/docs/contracts/presence-v1.md) and
[activity preference v1](../../discordia-infra/docs/contracts/activity-preference-v1.md).
Their sequence diagrams describe the service boundary; the client does not publish
broker messages or calculate an observer's effective status.

## Shared client interface

`createGatewayPresenceAdapter(base, openSocket)` reuses the platform credential
handshake on a dedicated `/ws` socket. Admission waits for `connected`, not DM
readiness. `PresenceProvider` creates one `PresenceSession` per immutable
`(userId, sessionId)` above navigation. Token renewal keeps that owner; subsequent
connections read the current access token. Logout/session replacement synchronously
retires callbacks, sockets, timers and private in-memory observations.

`usePresence(userIds)` retains the currently represented account UUIDs (not membership
UUIDs) and exposes `connection`, `statuses`, `limited`, and negotiated
`idleTimeoutSeconds`. A missing map entry is **unavailable**, not offline. Confirmed
missing users in a valid snapshot become offline. Consumers must pass a bounded
visible window and render unavailable separately from disconnected. Overlapping
consumers share deduplicated batches of 50, up to ten subscriptions/500 users;
excess IDs remain unknown and set `limited`. Changing the represented set releases
obsolete batches before adding replacements. No complete roster fetch is introduced.

Snapshot/delta sequences use `bigint`. Duplicate and older frames are ignored. A
sequence gap invalidates that subscription and requests a fresh snapshot. Explicit
unavailability discards its baseline until the server supplies another snapshot.
Socket loss discards every baseline; reconnect creates fresh subscription IDs.
Malformed frames and uncorrelated presence errors retire the connection. Handshake
and heartbeat ACK deadlines are ten seconds; reconnect waits 1, 2, 4 seconds up to
30 seconds, resetting after a successful heartbeat ACK.

`useActivityPreference(reader, updater)` reuses the existing own-profile adapter
and exposes confirmed `preference`, `loading`, `saving`, `uncertain`, `error`,
`refresh()` and `save(value)`. It sends only `activity_preference` on the existing
multipart PATCH. Duplicate/unchanged saves are suppressed. An ambiguous save triggers
one authoritative read, never a repeated PATCH. Failed reconciliation blocks further
saves until explicit refresh succeeds. Responses from a retired login are discarded.
The own-profile fetch/PATCH use a ten-second AbortSignal deadline.

The field is optional for older backend compatibility; omission is unavailable,
not an invented automatic preference. Accepted values are `automatic`,
`do_not_disturb`, and `invisible`. Public name summaries are unchanged. No preference,
interaction time, draft, or token is persisted by this module.

## Platform activity

Web's root binding records keyboard, pointer, input and scroll events as a dirty
bit without causing renders. A hidden tab keeps its socket and lease but clears
pending interaction and cannot report new activity. Browser timer throttling can
still expire a lease; there is no background-availability guarantee. Page departure
or offline notification suspends the socket; pageshow/online resumes it.

Android binds `AppState` above routes. Background/inactive closes the presence socket
and timers; foreground starts a fresh lease and observation. `MobilePresenceActivity`
observes touches/movement without claiming responders. Existing feature inputs use
`ActivityTextInput`, which reports only the occurrence of an edit and preserves
callbacks and refs; text contents are never forwarded to presence. New native inputs
should reuse this adapter so prolonged keyboard editing remains activity.

Entry/foreground counts as activity. Interaction between heartbeat ticks sets one
flag; the next tick sends `active: true` and consumes it. Ticks with no interaction
send `false`, renewing a connection without refreshing interaction time. Timing comes
from the server ACK (currently heartbeat 10 s, lease 30 s, idle default 300 s), not a
new client environment variable. Communications aggregates multiple sockets and
protects manual preferences: invisible is always observed offline; DND is unaffected
by automatic inactivity. One client's closure does not close other leases.

## Verification and delivery boundary

Run `npm run validate` from the repository root. Focused coverage lives in Shared's
`src/presence` and profile preference tests, Web's `webPresence.test.ts`, and Android's
`MobilePresence.test.tsx`. They cover ordering, unavailable baselines, batching,
reconnect, login retirement, activity coalescing and uncertain preference saves.

Run `bash scripts/assert-presence-gateway-contract.sh` for real transport verification.
It builds the sibling Users, Communications and Gateway checkouts against Infra's
test Compose stack, generates temporary keys, uses a unique project and dynamic
loopback Gateway port, and removes its disposable resources. It needs Docker and
App's installed Node/TypeScript dependencies. Its two-second test idle threshold is
fixture-only. The probe exercises the production Shared coordinator, profile HTTP
adapter and WebSocket adapter, plus an independent observer, across two Communications
instances. It checks preference persistence, idle/activity, DND, invisible, multiple
leases, reconnection snapshots and logout cleanup. On failure, private diagnostics
remain in the printed temporary directory; do not publish service logs or credentials.

Web and Android provide the preference selector and member status presentation.
Public-profile presentation remains separate work. Hook/unit checks and bundle exports
do not establish installed-Android or browser runtime acceptance. Android still needs
an installed-device check of long keyboard editing, background/foreground, lock and
network recovery.

App environment variables: none added or changed. App migrations: none.
Deploy compatible DIS-374 Users and DIS-375 Communications services before accepting
this capability end to end. DND notification suppression is outside this contract.
