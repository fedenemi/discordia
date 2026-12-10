> English translation of [`0026-web-screen-sharing.md`](0026-web-screen-sharing.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0026: Web screen sharing is an independent call source

> **Status note (DIS-395).** The client implementation this decision describes
> was replaced when both UIs were rebuilt; files and components named here no
> longer exist. The decision is kept as history. Current behavior is in the
> [Web](../../apps/web/docs/architecture-en.md) and
> [Android](../../apps/mobile/docs/architecture-en.md) documents.

## Context

Web call participants need to show their screen, possibly while their camera is
on. [ADR 0022](0022-independent-video-sources-en.md) already reserves a screen lane
beside the camera lane. The browser picker opens only on the user's action, can be
cancelled or denied, and has its own "Stop sharing" control that the app must
follow. Shared screens often contain text, which the camera's cropping and
mirroring would cut off or reverse.

## Decision

Reuse the screen lane and source lifecycle from [ADR 0022](0022-independent-video-sources-en.md).
An admitted participant explicitly opens the browser picker with
`getDisplayMedia({ video: true, audio: false })`. Microphone mute and camera
state do not control sharing. Change the source by stopping and sharing again;
there is no automatic capture, system audio, recording or persistence.

`VoiceVideo` owns camera and screen independently for the workspace call.
Each source replaces only its negotiated sender and publishes its own on/off
state. New peers receive both active sources after negotiation and state-channel
readiness. A source failure stops only that source; losing their shared state
channel stops both video sources because receivers can no longer track on/off.
Audio remains connected. No new offer or backend command is introduced.

The call footer and both sidebars expose share/stop. Navigation retains capture;
leaving, switching calls, logout or connection failure releases it. Browser
“Stop sharing” uses the same source cleanup. A cancelled or denied picker leaves
audio/camera running; a result arriving after cancellation or teardown is released.
The app cannot dismiss an already-open browser picker on the user's behalf.

Screen has a separate, silent tile alongside camera. Show the whole image without
cropping or mirroring; those camera presentation choices would cut off or reverse
shared text. Removing the tile clears its displayed frame without owning capture.

## Why and consequences

Replacing the camera with screen was rejected: participants may use both.
Adding renegotiation was rejected: the existing reserved lane already supports
start/stop without offer collisions. An in-place source-switch workflow adds
capture replacement states without a requirement; explicit stop/share keeps the
privacy boundary visible.

This creates no login session. Users still owns login, Servers authorizes room
participation, and the temporary participant ID identifies the media peer.
RabbitMQ relays existing connection instructions across Communications instances;
screen pixels and display hints travel over WebRTC.

No dependency, environment variable or migration is added. Existing STUN/TURN
limitations remain. Android screen reception belongs to its platform implementation;
reserving a lane alone does not display it. Rolling back removes Web controls and
screen views; compatible clients need a fresh call to negotiate the shared layout.

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision
above is unchanged._ The options below are taken from this ADR or a linked document; this
section only gathers them.

- **Recorded — replacing the camera with the screen.** Participants may use both.
- **Recorded — renegotiation to start or stop sharing.** The reserved lane already
  supports both without offer collisions.
- **Recorded — an in-place source switch.** It adds capture replacement states without a
  requirement; explicit stop and share keeps the privacy boundary visible.
- **Recorded — cropping or mirroring the screen tile like the camera.** It would cut off
  or reverse shared text.
- **Recorded as excluded — system audio, automatic capture, recording or persistence.**
  The picker is opened with `audio: false` and only on an explicit action.
- **Recorded — a new offer or backend command.** None is introduced.
