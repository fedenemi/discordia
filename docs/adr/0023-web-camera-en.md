> English translation of [`0023-web-camera.md`](0023-web-camera.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0023: Web camera belongs to the call

> **Status note (DIS-395).** The client implementation this decision describes
> was replaced when both UIs were rebuilt; files and components named here no
> longer exist. The decision is kept as history. Current behavior is in the
> [Web](../../apps/web/docs/architecture-en.md) and
> [Android](../../apps/mobile/docs/architecture-en.md) documents.

## Context

Web call participants need to share their camera through the reserved camera lane
of [ADR 0022](0022-independent-video-sources-en.md). The workspace call survives
browsing, so camera capture cannot depend on which screen is mounted, and video must
not interfere with the existing call-wide audio playback, volume and mute controls.
`ontrack` may fire before the answerer adopts its lane, and stream order cannot
tell the camera from the independently reserved screen lane. A camera failure
should not end an otherwise working call.

## Decision

Reuse [ADR 0022](0022-independent-video-sources-en.md) and its reserved camera lane.
The browser requests `{video: true, audio: false}` only after an admitted user's
explicit action. Camera does not depend on microphone mute or `speak` permission;
channel admission remains the existing Servers decision. There is no new backend
permission, signaling command or recording.

`VoiceVideo` owns camera capture, peer display state and received camera tracks
for one `WebVoiceRoom`. The existing workspace call retains it while browsing.
Leaving, replacing the call, logout or failure closes that owner. Platform video
views only attach/detach streams; unmounting a view does not stop the call.

Every video element is muted, including remote video. Existing call-wide audio
elements alone own playback, volume and silence controls. Local preview is mirrored.
Off, invalid state, a muted/ended track or lost state channel removes the video
view entirely, releasing its displayed frame. Names and audio controls remain.

Read the camera receiver from the negotiated MID layout after SDP completes:
`ontrack` may arrive before the answerer adopts it. Serialize publication per peer
as well as per source so newcomer attachment cannot overtake a later stop. Publish
the current camera only when that peer's lane and reliable state channel are ready.
A current-peer publication failure stops the camera; an already departed peer's
late failure cannot stop the remaining call. Lost/overloaded state channels stop
camera and require rejoin for video, preserving audio.

## Why and consequences

Screen-owned capture was rejected because navigation would interrupt the camera.
Playing a combined audio/video stream was rejected because it would duplicate
audio and bypass the existing local volume/mute controls. Guessing video from
stream order would confuse camera with the independently reserved screen lane.

This adds browser media ownership, not another session. The login identifies the
account; the temporary participant identifies its call connection. Camera errors
stay beside camera controls and do not become whole-call failures.

No dependency, environment variable or migration is added. Existing no-STUN/TURN
connectivity remains unchanged. Rollback uses the previous audio-only Web UI;
compatible clients must start a fresh call to negotiate video lanes.

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision
above is unchanged._ The options below are taken from this ADR or a linked document; this
section only gathers them.

- **Recorded — capture owned by the screen.** Navigation would interrupt the camera.
- **Recorded — playing a combined audio/video stream.** It would duplicate audio and
  bypass the existing local volume and mute controls.
- **Recorded — guessing the video from stream order.** It would confuse the camera with
  the independently reserved screen lane.
- **Recorded — taking the camera receiver from `ontrack`.** That event may arrive before
  the answerer adopts the track; the receiver is read from the negotiated MID layout
  after SDP completes.
- **Recorded — a new backend permission, signaling command or recording.** None is
  added; channel admission remains the existing Servers decision.
- **Recorded — turning camera errors into whole-call failures.** They stay beside the
  camera controls and audio continues.
