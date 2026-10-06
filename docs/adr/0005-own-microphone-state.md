# ADR 0005: Own microphone state

- Status: Accepted
- Date: 2026-10-06

## Decision

Keep a strict boolean `muted` on each temporary voice participant. A new
`voice_join` can declare its initial state; omission means `false` for existing
clients. Repeating a join preserves the current participant and state. After
reconnecting, the client joins with its actual current state and a new participant
ID; no account preference or microphone history is stored.

Use `voice_set_microphone` to assign an absolute state. The registered socket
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
would undo a change when retried. Separate delta events would require another
ordering/recovery rule; the existing roster already handles late discovery.

The state is the client's declaration, not proof that audio stopped. Web/Android
own their tracks; Communications never reads or transports audio. An ACK does
not prove peer delivery. Queued signals check immutable participant/user identity, so changing `muted`
does not invalidate negotiation. Ordinary changes preserve admission and signaling;
broker failure follows the existing room withdrawal policy. A failed sender ACK
removes only that participant and announces their departure; healthy peers and
observers keep their admission. The socket route then cleans up the failed sender.

No migration, dependency, environment variable or session-lifecycle change is
needed. Replace both Communications instances together: older strict broker
schemas reject the added participant field. Roll back both instances together;
also revert client command usage: old servers return `unknown_command` for
`voice_set_microphone` and reject `voice_join.muted` as `invalid_voice_command`. Existing clients tolerate added roster fields,
but microphone controls and acknowledgement handling require DIS-205.

See the [voice contract](../voice-protocol.md#own-microphone-state).
