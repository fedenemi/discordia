> English translation of [`0022-independent-video-sources.md`](0022-independent-video-sources.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0022: Reserve independent camera and screen lanes

## Context

Calls began as audio-only WebRTC connections, and participants now need camera and
screen video that can be switched on and off independently and used at the same
time. Changing sources mid-call would ordinarily mean renegotiating, which risks
colliding offers between peers. Receivers also need to know whether a camera or
screen is intentionally on, which a reserved receiver, RTP mute or a frozen frame
cannot express. Web and native Android must follow the same peer contract, and an
offer or answer must stay within the existing 16,384-character limit.

## Decision

Keep microphone audio, camera and screen as separate WebRTC sources. The smaller
participant ID remains the initial offerer. It reserves audio, camera and screen
transceivers in that order; the answerer adopts the negotiated transceivers and
sets their direction to `sendrecv` before answering, without requesting capture.
`negotiatedVoiceVideoSlots` finds their assigned MIDs. Peer ownership supplies the
temporary participant identity; account and login-session IDs never identify a track.

Use `replaceTrack(videoTrack)` and `replaceTrack(null)` on an established video
sender. Do not change the microphone or stop a transceiver to toggle video.
Camera and screen may coexist. No ongoing renegotiation is supported: a codec
envelope failure stops that source and leaves the audio call intact.

Reserve one ordered, reliable `discordia.video-state.v1` data channel in the
initial offer. It carries absolute `{camera, screen}` booleans, initially false.
Send current state on open/change; hide remote video on off, malformed state or
channel loss. A reserved receiver or a frozen frame does not prove camera-on.
This peer contract adds no Gateway or Communications command.

Shared's `VoiceVideoSource` owns one explicit video-only capture and serializes
publication. Stop releases capture immediately; close fences late device results.
Platforms own permissions, native containers, current-peer publication and views.
Verify `sender.track` after replacement: native WebRTC 124.0.8 can resolve after
an internal failure without changing its track.

## Reason and consequences

Keeping the existing initial offer owner and reserving lanes avoids a collision
protocol for ordinary camera/screen switches. Reserving on both sides was rejected:
a real browser check left the answerer's video slots unassociated. Using only RTP
mute to signal off was rejected because it cannot express the user's intent.
An ordered peer channel supplies that display state without a backend event.

The cost is two initially empty video lanes and a small SCTP channel per peer.
This contract does not add system audio, recording, an SFU or STUN/TURN settings.
An audio-only legacy negotiation remains usable for audio and has no video slots;
mixed deployments must rejoin with compatible clients before enabling video.

The browser check exchanged synthetic audio and video in both directions with
one offer, received explicit camera-off state, and preserved audio/screen delivery.
Its offer/answer were about 10.6k/10.2k characters, within the existing 16,384 limit.
Native interfaces are typechecked and fixture-tested; Android SDP, capture and
audible cross-client acceptance remain separate requirements.

See the [shared contract](../voice-video-contract.md),
[initial Web call](0011-web-voice-client-en.md) and
[Android call ownership](0012-android-voice-client-en.md).

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision
above is unchanged._ The options below are taken from this ADR or a linked document; this
section only gathers them.

- **Recorded — reserving the lanes on both sides.** A real browser check left the
  answerer's video slots unassociated.
- **Recorded — RTP mute alone to signal "off".** It cannot express the user's intent.
- **Recorded — a backend event for display state.** An ordered peer data channel
  supplies it; no Gateway or Communications command is added.
- **Recorded — ongoing renegotiation for camera and screen switches.** Reserved lanes
  avoid a collision protocol; no ongoing renegotiation is supported.
- **Recorded — toggling video by changing the microphone or stopping a transceiver.**
  `replaceTrack` on the established video sender is used instead.
- **Recorded — one video lane shared by camera and screen.** Camera and screen may
  coexist, so each has its own lane.
- **Recorded as out of scope — an SFU, system audio, recording or STUN/TURN settings.**
  This contract adds none of them.
