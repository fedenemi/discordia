> English translation of [`0014-explicit-voice-departure.md`](0014-explicit-voice-departure.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0014: Explicit voice departure stops local media immediately

## Context

People need to leave a voice call, or cancel a pending join, without navigating
away. Leaving involves local media (peer connections, microphone capture and
playback) as well as the room roster that Communications keeps, and the network
can fail between the two. Established WebRTC media does not stop when its socket
closes. Pending capture, refresh, roster or SDP work from the departed attempt can
still complete afterwards.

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

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision
above is unchanged._ The options below are taken from this ADR or a linked document; this
section only gathers them.

- **Recorded — waiting for `voice_left` before stopping media.** It would keep the
  microphone live during a network failure.
- **Recorded — closing only the socket.** Established WebRTC media would keep running.
- **Recorded — keeping the voice socket open after an explicit leave.** It is
  unnecessary for these clients: messaging, voice observation and unread feeds own
  separate sockets.
- **Recorded — a new acknowledgement protocol or retry queue for leaving.** None is
  introduced; disconnect cleanup is the fallback, and the visible confirmation describes
  local audio shutdown only.
- **Recorded — reusing a departed attempt to rejoin.** A departed attempt is terminal;
  retry negotiates fresh participation and never replays old SDP or ICE, so late
  callbacks cannot restore media.
