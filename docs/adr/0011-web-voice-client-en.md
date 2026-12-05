> English translation of [`0011-web-voice-client.md`](0011-web-voice-client.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0011: Browser voice connection lifecycle

## Context

Web needs to take part in voice channels from the browser: authenticate a Gateway
`/ws` socket, be admitted to the room under Servers' `connect_voice` decision, and
exchange WebRTC offers and ICE with every other participant. The browser cannot
attach an `Authorization` header to a `WebSocket`, and a valid login session alone
grants no channel access. Two peers could send offers at the same time, signals
can arrive early or repeated, and media must keep running while the person browses
yet stop completely when the call ends. The backend relays signaling but neither
carries nor directly stops audio.

## Decision

Web uses the existing in-memory access token to open Gateway `/ws` with the two
subprotocols specified by Gateway ADR 0004. It refreshes an expired or nearly
expired token through the existing HTTP session flow before a new handshake.
The socket's `connected` event means transport readiness; Web sends `voice_join`
and waits for `voice_joined` before treating the room as joined. Servers remains
the authority for `connect_voice`.

A person explicitly starts voice. Web joins one room before requesting microphone access when speech is allowed,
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
[transient-room decision](../../../discordia-communications/docs/adr/0003-transient-voice-rooms-en.md).

The [listening contract](../../../discordia-infra/docs/contracts/voice-listening-v1.md)
now separates participation from speech. Role-denied speech joins without capture;
capability loss stops outgoing tracks while preserving playback. Restoration stays
muted until explicit action. Native and production audio remain separate evidence.

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision
above is unchanged._ The options below are taken from this ADR or a linked document; this
section only gathers them.

- **Recorded — an `Authorization` header on the browser socket.** The browser
  `WebSocket` cannot attach one.
- **Recorded in [Gateway ADR 0004](../../../discordia-gateway/docs/adr/0004-browser-websocket-authentication-en.md)
  — a token in the URL, ambient refresh cookies or a one-use ticket.** That record
  rejects them: a URL token leaks to request logs, cookies raise CSRF and origin
  questions, and a ticket needs a new issuance route and a shared store.
- **Recorded — treating a valid login session, or `connected`, as room admission.** A
  session alone grants no channel access; Web waits for `voice_joined` and Servers stays
  the authority for `connect_voice`.
- **Recorded — identifying peers by login-session ID.** Temporary participant IDs keep
  voice negotiation separate from private login-session IDs.
- **Recorded — another signaling command to resolve simultaneous offers.** Deterministic
  offer ownership (the smaller participant ID offers) avoids it.
- **Recorded — closing only `/ws` on departure.** Already connected peer audio would
  keep running.
- **Recorded — configuring a STUN/TURN provider in this decision.** The record avoids
  choosing a provider or exposing a credential in the client build until a real test
  shows the need. Current source has since changed this point:
  `packages/shared/src/voice/iceServers.ts` defaults to one public STUN server and
  accepts a build-time list (`VITE_ICE_SERVERS`); no TURN relay is configured by default.
- **Recorded in [Communications ADR 0001](../../../discordia-communications/docs/adr/0001-peer-to-peer-webrtc-en.md)
  — a media server (LiveKit or a self-hosted SFU).** That record rejects it for its
  infrastructure and operational cost; here the backend neither carries nor stops audio.
