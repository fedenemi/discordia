# ADR 0011: Browser voice connection lifecycle

## Decision

Web uses the existing in-memory access token to open Gateway `/ws` with the two
subprotocols specified by Gateway ADR 0004. It refreshes an expired or nearly
expired token through the existing HTTP session flow before a new handshake.
The socket's `connected` event means transport readiness; Web sends `voice_join`
and waits for `voice_joined` before treating the room as joined. Servers remains
the authority for `connect_voice`.

A person explicitly starts voice. Web requests microphone access, joins one room,
and creates one WebRTC connection per remote participant. The smaller temporary
participant ID sends the offer; the other answers. ICE received before the remote
description waits in that peer's queue, and repeated signal request IDs are ignored
for the current participation. A roster replaces the prior roster, including when
cross-instance discovery is still catching up.

The signed-in Web workspace owns one voice attempt and its playback independently
of the selected channel screen. Browsing channels or servers and opening Profile
preserve the call. Explicitly joining another voice channel retires the current
attempt and stops its media before requesting capture/admission for the new one.
Both sidebars show the current call with return and hang-up actions.

Workspace/session teardown, explicit hang-up, socket closure, denied admission,
lost room admission, or a failed peer connection closes every peer connection
and stops local microphone tracks. Retry opens a new socket and negotiates again; old SDP and ICE are not
replayed. Remote audio remains available through visible browser audio controls
if autoplay is blocked.
An ICE signal rejected because its target just left does not close the remaining
participant's room; the roster removes that peer.

## Reason and consequences

The browser cannot attach an `Authorization` header to `WebSocket`, and a valid
login session alone grants no channel access. Temporary participant IDs keep
voice negotiation separate from private login-session IDs. Deterministic offer
ownership avoids simultaneous offers without adding another signaling command.
Closing only `/ws` would leave already connected peer audio running.

The initial peer configuration has no STUN/TURN servers. Two local Chrome
processes with synthetic microphones exchanged audio packets in both directions,
and leaving stopped the track and peer connection. Audible playback on physical
devices remains unverified. This setup avoids choosing a provider or exposing a
credential in the client build. Connectivity across restrictive networks remains unproven; add
an approved STUN/TURN configuration only when a real test demonstrates the need.
The backend neither carries nor directly stops audio. See the Communications
[room contract](../../../discordia-communications/docs/voice-protocol.md) and
[transient-room decision](../../../discordia-communications/docs/adr/0003-transient-voice-rooms.md).

This room contract checks `connect_voice`, not the separate `speak` permission.
Enforcing microphone mute for roles without `speak` needs a future contract;
Web must not present the current join check as permission to speak.

Explicit leave and pending-join cancellation use the lifecycle in
[ADR 0014](0014-explicit-voice-departure.md), including immediate local shutdown
and the distinction between local confirmation and remote roster convergence.
