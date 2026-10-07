# ADR 0015: Own microphone control separates capture from announcement

## Decision

Mute/unmute changes the live outgoing tracks through `enabled`, then sends the
absolute `muted` value over the existing voice socket. Keep capture, peer
connections and incoming audio alive; `stop()` is reserved for departure.
Communications validates ownership/access and announces the state, but cannot
verify or control actual microphone audio.

Shared owns one pending command, request/participant/channel correlation and a
ten-second ACK deadline. Web and Android supply their existing track and socket
boundaries. Participant labels use validated server rosters, not another client's
local button. Observer microphone updates reuse resolved or pending profile names.

Show local state separately from pending/failed announcement. A matching
`voice_microphone_set` confirms server acceptance, not receipt by every peer.
After a timeout or write failure, keep the chosen local track state and offer an
explicit absolute retry. Never automatically undo mute. Permission loss, stale
participation and room withdrawal retain the existing terminal cleanup.

Retain the choice only within the current channel screen. Explicit rejoin creates
a fresh participation and applies that choice before adding tracks to peers,
then declares it in `voice_join`. Leaving the screen forgets it; nothing becomes
an account preference. Logout and login-session handling are unchanged.

## Alternatives and consequences

Stopping/reacquiring tracks would add a permission/capture cycle and is unnecessary
for temporary silence. Waiting for an ACK before muting would transmit audio while
the user believes it stopped. Silently rolling back on failure could reactivate
capture against the user's choice. Immediate local changes avoid those risks,
but peers can temporarily see stale state; the UI reports this uncertainty.

One command at a time prevents competing confirmations. Unmute is disabled
while an announcement is pending, but mute stays available during pending unmute:
local silence is immediate, and its announcement follows the earlier ACK, error
or timeout. Confirm the value actually sent before announcing the newer choice;
an older unmute ACK must never enable the track or confirm the queued mute.
A timed-out request may already have
succeeded, so retry repeats a value rather than sending “toggle”. Late ACKs and
late recoverable errors cannot settle a newer request or revive a departed call.

The new client requires DIS-204 on both Communications instances; an old strict
server rejects `muted` in `voice_join`. No dependency, environment value, migration,
media infrastructure or authentication contract is added. Missing `muted` in old
rosters is shown as unavailable instead of inventing a confirmed active state.

See [control and verification](../voice-microphone.md),
[existing Web voice decisions](0011-web-voice-client.md) and
[Android lifecycle](0012-android-voice-client.md).
