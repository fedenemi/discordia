> English translation of [`0005-own-microphone-state.md`](0005-own-microphone-state.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0005: Own microphone and silence-everyone state

- Status: Accepted
- Date: 2026-10-06

## Context

Voice participants need to show others whether their microphone is off and
whether they have silenced everyone (deafened). Each tab or device is an
independent participant under [ADR 0003](0003-transient-voice-rooms-en.md), so the
state belongs to one participant rather than to the account. Audio stays in the
Web and Android clients; Communications can only relay what a client declares,
through the sequenced rosters that already repair lost announcements. Commands
may be retried or race with logout, and the existing `voice_set_microphone`
command, clients and broker schemas only knew a mute flag.

## Decision

Keep strict booleans `muted` and `deafened` on each temporary voice participant.
`deafened=true` requires `muted=true`; reject contradictory commands and broker
snapshots. A new `voice_join` can declare its initial pair; omission means `false` for existing
clients. Repeating a join preserves the current participant and state. After
reconnecting, the client joins with its actual current state and a new participant
ID; no account preference or microphone history is stored.

Extend `voice_set_microphone` to assign both absolute values together. Omitting
`deafened` means false, so existing mute-only clients keep their behavior. The
registered socket
must own the supplied participant ID and retain current `connect_voice` access.
Never accept a client user/session identity. Recheck identity after permission
and broker awaits so logout wins concurrent operations.

Publish the existing full, sequenced process roster, then acknowledge local
acceptance with `voice_microphone_set` and deliver updated client rosters.
Authorized observers receive the same state through existing `voice_presence`.
Repeating a command republishes the assigned state. Existing snapshots repair
lost announcements; old process sequences cannot restore a previous state.

## Alternatives and consequences

An account-wide flag would incorrectly couple independent tabs/devices. A toggle
would undo a change when retried. Two separate commands could announce a deafened
participant with an active microphone. Extending the existing command also keeps one ACK/retry path.
Separate delta events would require another ordering/recovery rule; the existing roster already handles late discovery.

The state is the client's declaration, not proof that audio stopped. Web/Android
own their tracks; Communications never reads or transports audio. An ACK does
not prove peer delivery. Queued signals check immutable participant/user identity, so changing `muted`
does not invalidate negotiation. Ordinary changes preserve admission and signaling;
broker failure follows the existing room withdrawal policy. A failed sender ACK
removes only that participant and announces their departure; healthy peers and
observers keep their admission. The socket route then cleans up the failed sender.

No migration, dependency, environment variable or session-lifecycle change is
needed. Listen-only participants can declare silence while `can_speak=false`;
unmute remains forbidden.

Replace both Communications instances together: older strict broker
schemas reject `deafened` in participants and routed signal senders. Drain both old
instances, replace both with the compatible image, verify readiness, then enable
the new Web client. Clients rejoin with fresh participant IDs. Old mute-only
Web/Android clients remain usable and ignore added roster fields.

Rollback first withdraws the new Web client, including already-open tabs, so it
stops sending `deafened` in joins and commands. Then drain and replace both backend
instances together. A mixed backend fleet is unsupported; reverting just a server
while new clients remain active is not a compatible rollback.

See the [voice contract](../voice-protocol.md#own-microphone-state).
