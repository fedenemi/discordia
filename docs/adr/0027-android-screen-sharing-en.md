> English translation of [`0027-android-screen-sharing.md`](0027-android-screen-sharing.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0027: Android sharing temporarily keeps call audio alive

> **Status note (DIS-395).** The client implementation this decision describes
> was replaced when both UIs were rebuilt; files and components named here no
> longer exist. The decision is kept as history. Current behavior is in the
> [Web](../../apps/web/docs/architecture-en.md) and
> [Android](../../apps/mobile/docs/architecture-en.md) documents.

## Context

Android participants need to share their screen, but
[ADR 0012](0012-android-voice-client-en.md) ends a call whenever the app is hidden, and
opening the app someone wants to show hides Discordia. Android requires consent and
a foreground service for screen capture, and new native permission and service
declarations require rebuilding the APK. Keeping the camera running while
Discordia is hidden would mean unseen camera capture. Android's app-only capture
uses a separate app-selection task that can change the call's visibility while
consent is pending.

## Decision

Reuse the camera/screen lanes from [ADR 0022](0022-independent-video-sources-en.md).
Android explicitly captures the whole display through the installed WebRTC
`getDisplayMedia` API. Android asks for consent every time. There is no system
audio, recording, automatic restart, or saved consent. Stop and share again to
start a new presentation. Camera and screen have separate senders and tiles.

While a screen is actively shared, switching apps keeps screen and call audio
alive and stops the camera. The camera needs an explicit action to restart.
A pending picker does not grant this exception. Ordinary calls still end when
hidden. Locking, activity destruction, route departure, logout, lost admission
or disconnection close the whole attempt. Stopping screen while visible keeps
audio; stopping it while hidden ends the call because the exception has ended.

Android requires a foreground service for capture. Enable the installed
WebRTC MediaProjection service and its notification. A small native service
keeps playback and, only when already permitted, microphone access available
while presenting. Separate ownership avoids patching WebRTC's capture service.
Start it while Discordia is visible, release it on cancellation
or teardown, and never restart it automatically. Each capture has an owner ID,
so late cleanup cannot stop another call's audio service.

## Why and consequences

Keeping the old background policy would disconnect as soon as someone opens
what they want to show. Keeping every call in the background would broaden this
feature unnecessarily. Camera stops when hidden to avoid unseen camera capture.

Whole-display capture avoids Android's separate app-selection task changing the
call's visibility while consent is pending. App-only capture is not supported
in this version; Android's consent makes the whole-screen scope explicit.
Native permission and service declarations require rebuilding and reinstalling
the APK. Old binaries can receive screen tracks but cannot start sharing.

No new package, backend command, environment variable or migration is added.
Login sessions and voice admission are unchanged; media remains peer-to-peer.
This is a screen-sharing exception to [ADR 0012](0012-android-voice-client-en.md).
See Android's [MediaProjection](https://developer.android.com/media/grow/media-projection)
and [foreground service requirements](https://developer.android.com/develop/background-work/services/fgs/service-types).

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision
above is unchanged._ The options below are taken from this ADR or a linked document; this
section only gathers them.

- **Recorded — keeping the foreground-only policy while presenting.** The call would
  disconnect as soon as someone opens what they want to show.
- **Recorded — keeping every call alive in the background.** It would broaden this
  feature unnecessarily; ordinary calls still end when hidden.
- **Recorded — leaving the camera capturing while hidden.** It stops to avoid unseen
  camera capture and needs an explicit action to restart.
- **Recorded — app-only capture.** It is not supported in this version; whole-display
  capture avoids Android's separate app-selection task changing the call's visibility
  while consent is pending.
- **Recorded — patching WebRTC's capture service to keep audio.** A small native
  service with separate ownership avoids it.
- **Recorded — saved consent or automatic restart.** Android asks for consent every
  time, and the service is never restarted automatically.
