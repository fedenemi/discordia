# ADR 0014: Explicit voice departure stops local media immediately

## Decision

Web and Android offer explicit leave without navigating away, plus cancellation
while joining. A departed attempt is terminal; joining again creates a new one.
Close peer connections and stop microphone capture before notifying the backend.
Web also stops received tracks and detaches playback; Android releases native capture.

Send the existing `voice_leave` when the participant and open socket are available,
then close that attempt's dedicated voice socket. Disconnect cleanup is the fallback
if the command does not arrive. The visible confirmation describes local audio
shutdown, not acknowledged removal at every remote observer.

## Reason and consequences

Waiting for `voice_left` would keep the microphone live during a network failure.
Closing only the socket would leave established WebRTC media running. Keeping the
voice socket open after explicit leave is unnecessary for these clients: messaging,
voice observation and unread feeds own separate sockets.

Login remains active: a temporary voice participant is not the login session.
Remote rosters converge through Communications' existing announcements and leases;
leaving the last participant makes the roster empty, without deleting the channel.
Observers may keep broker room resources alive even while no participant remains.

Pending capture, refresh, roster and SDP work must check attempt/peer ownership
before continuing; late callbacks cannot restore media or overwrite a newer UI.
No new acknowledgement protocol, retry queue, endpoint, dependency, configuration
or migration is introduced. Retry negotiates fresh participation and never replays
old SDP/ICE. See the [room protocol](../../../discordia-communications/docs/voice-protocol.md)
and [verification](../voice-departure.md).
