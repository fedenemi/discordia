> English translation of [`0012-android-voice-client.md`](0012-android-voice-client.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0012: Android voice uses a foreground native WebRTC attempt

> **Status note (DIS-395).** The client implementation this decision describes
> was replaced when both UIs were rebuilt; files and components named here no
> longer exist. The decision is kept as history. Current behavior is in the
> [Web](../../apps/web/docs/architecture-en.md) and
> [Android](../../apps/mobile/docs/architecture-en.md) documents.

The screen-sharing exception in [ADR 0027](0027-android-screen-sharing-en.md)
supersedes the foreground-only policy below while a presentation is active.

## Context

Android needs the voice calls that Web already offers
([ADR 0011](0011-web-voice-client-en.md)), but browser media APIs are unavailable in
React Native and Expo Go does not include a native WebRTC module. The native
client shares Shared's voice event parser and session boundary, which serialize
session operations to protect the single-use refresh token. Android can pause a
still-visible activity for a permission dialog, so React Native AppState alone
cannot tell that dialog from leaving the app. Calls that continue in the
background would require an explicit service, lifecycle and notification design.

## Decision

Use `react-native-webrtc` with its Expo config plugin and a development build.
Expo Go does not include this native module. Request Android microphone permission
only after explicit join and speech-capable admission. Declare camera permission
in the native build, but request it only after an admitted participant explicitly
enables camera; joining and listening never request it.
Import the native module at join time so unavailable voice does not prevent other
screens from loading.

Reuse Shared's voice event parser and Mobile session boundary. Native `/ws` sends
the in-memory access token in the bearer header, refreshing before a new handshake
when needed. Shared already serializes session operations to protect the single-use
refresh token. `connected` is transport readiness; `voice_joined` is room admission.
Servers remains authoritative for `connect_voice` and `speak`. Listen-only
admission requests no microphone permission or capture; capability withdrawal
stops capture and restoration requires explicit unmute.

Match Web's participant-based offer ownership, early ICE queue, signal
deduplication and `iceServers: []`. Native WebRTC plays received audio without
an audio element; video-only `RTCView` containers display camera tracks; no provider or credential is added to public build configuration.

## Reason and consequences

Browser media APIs are unavailable in React Native. Keeping device integration in
Mobile avoids importing native dependencies into Shared or Web. The native module
adds a compilation requirement; Expo bundle export cannot establish APK compatibility.

Voice lasts only while its route has focus and its Android activity is visible. Background calls
would require an explicit service, lifecycle and notification design. For this scope,
backgrounding, navigation, socket closure, withdrawn admission and failed peers close
WebRTC connections and stop/release microphone and camera capture. Returning requires explicit
join. A socket alone cannot terminate established peer media.

Android [permission requests](https://developer.android.com/reference/android/app/Activity)
can pause a still-visible activity. [React Native AppState](https://reactnative.dev/docs/appstate)
alone therefore cannot distinguish that dialog from leaving the app.
A small local Expo module checks native window visibility and emits on
`onStop`/destruction. A camera permission dialog preserves audio; Home, locking
or a real app switch still closes the call, including a pending capture.
Old APKs without the module retain conservative AppState shutdown. Rebuild the
APK to deliver this native hook; no background service or auto-resume is added.

Each retry replaces the attempt. Pending permission, capture, refresh or SDP work
checks whether the old attempt still owns its resources before continuing. A late
capture is released, and old signaling is never sent on the new socket.

Camera follows [ADR 0022](0022-independent-video-sources-en.md): replace only its
negotiated sender, and keep microphone mute and `speak` independent. An admitted
listener may explicitly share camera without requesting microphone permission.
Permission denial, ended capture, failed replacement or loss of the video-state
channel stops video while preserving audio. Native channel closure is asynchronous,
so retire its usability immediately rather than waiting for a close event.

Use video-only native containers for preview and remote tiles. Remove views on off,
muted/ended tracks or departure to discard frozen frames. Release remote view
containers with `release(false)` because receivers own those tracks; the default
release would destroy a track needed when video resumes. Stop and release local
capture instead. Camera and peer writes reuse Shared's lifecycle, with serialized
native sender writes for newly negotiated peers. Adopt incoming video lanes before
creating an answer, but attach an active camera only after that answer is applied;
native senders have no negotiated sending direction until then. Screen controls
remain separate.

The shared/backend protocol is unchanged. Rolling camera support back restores
audio-only calls without a data migration. No background service, new environment
variable or backend change is required. An arm64 local-testing APK build passed
inside the disposable Android container; audible Android–Android / Web–Android
acceptance remains pending. Empty ICE markers are ignored as in the native
module; restrictive networks may require a later approved STUN/TURN configuration.

See the [room protocol](../../../discordia-communications/docs/voice-protocol.md),
[Web decision](0011-web-voice-client-en.md) and
[Android backend integration](../../apps/mobile/docs/backend-integration.md#voice-and-calls).

Explicit leave and pending-join cancellation use the lifecycle in
[ADR 0014](0014-explicit-voice-departure-en.md), including immediate local shutdown
and the distinction between local confirmation and remote roster convergence.

Listen-only admission opens no recording permission or capture. The [canonical contract](../../../discordia-infra/docs/contracts/voice-listening-v1.md) defines capability updates, late-capture fencing and restoration.

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision
above is unchanged._ The options below are taken from this ADR or a linked document; this
section only gathers them.

- **Recorded — running voice in Expo Go.** Expo Go does not include the native WebRTC
  module; a development build is required.
- **Recorded — the browser media APIs used by Web.** They are unavailable in React
  Native.
- **Recorded — device integration in Shared.** It would import native dependencies into
  Shared or Web; Mobile owns it and reuses Shared's event parser and session boundary.
- **Recorded — calls that continue in the background.** They would require an explicit
  service, lifecycle and notification design, outside this scope.
  [ADR 0027](0027-android-screen-sharing-en.md) later adds the screen-sharing exception.
- **Recorded — React Native AppState alone to detect leaving the app.** A permission
  dialog pauses a still-visible activity, which AppState cannot tell apart; a small
  local Expo module checks native window visibility.
- **Recorded — importing the native module at start-up.** It is imported at join time so
  that unavailable voice does not prevent other screens from loading.
- **Recorded — the default release of remote view containers.** It would destroy a track
  needed when video resumes; receivers own those tracks, hence `release(false)`.
- **Recorded — a STUN/TURN provider or credential in the public build configuration.**
  None is added by this record. Current source has since changed this point:
  `apps/mobile/src/platform/webrtcModel.ts` uses the shared public STUN default unless
  the build sets `EXPO_PUBLIC_ICE_SERVERS`.
