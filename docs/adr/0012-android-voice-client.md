# ADR 0012: Android voice uses a foreground native WebRTC attempt

## Decision

Use `react-native-webrtc` with its Expo config plugin and a development build.
Expo Go does not include this native module. Request Android microphone permission
only after explicit join and speech-capable admission, and capture audio only; block the plugin's camera permission.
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
a video view; no provider or credential is added to public build configuration.

## Reason and consequences

Browser media APIs are unavailable in React Native. Keeping device integration in
Mobile avoids importing native dependencies into Shared or Web. The native module
adds a compilation requirement; Expo bundle export cannot establish APK compatibility.

Voice lasts only while its route has focus and the app is active. Background calls
would require an explicit service, lifecycle and notification design. For this scope,
backgrounding, navigation, socket closure, withdrawn admission and failed peers close
WebRTC connections and stop/release microphone capture. Returning requires explicit
join. A socket alone cannot terminate established peer media.

Each retry replaces the attempt. Pending permission, capture, refresh or SDP work
checks whether the old attempt still owns its resources before continuing. A late
capture is released, and old signaling is never sent on the new socket.

The shared/backend protocol is unchanged. Returning to an older client removes
Android voice without a data migration. No background service, new environment
variable or backend change is required. Android APK compilation and audible
Android–Android / Web–Android acceptance remain pending; the current environment
lacks a configured Java/Android SDK. Empty ICE markers are ignored as in the native
module; restrictive networks may require a later approved STUN/TURN configuration.

See the [room protocol](../../../discordia-communications/docs/voice-protocol.md),
[Web decision](0011-web-voice-client.md) and
[native setup and acceptance](../../apps/mobile/docs/voice.md).

Explicit leave and pending-join cancellation use the lifecycle in
[ADR 0014](0014-explicit-voice-departure.md), including immediate local shutdown
and the distinction between local confirmation and remote roster convergence.

Listen-only admission opens no recording permission or capture. The [canonical contract](../../../discordia-infra/docs/contracts/voice-listening-v1.md) defines capability updates, late-capture fencing and restoration.
