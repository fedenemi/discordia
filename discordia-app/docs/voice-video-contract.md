# Camera and screen contract for Web and Android

> **DIS-395 note.** The Shared rules and contracts here are current. The
> platform UI passages predate the DIS-395 rebuild. The rebuilt Web and Android
> clients capture and render camera and screen video in private calls
> (`PrivateCallVideo`) and in voice channels (`VoiceRoomVideo`); both use one
> `VoiceVideoLink` per peer connection for lanes, state and remote tracks. See the
> [Web](../apps/web/docs/product-coverage.md) and
> [Android](../apps/mobile/docs/product-coverage.md) coverage.

Shared exports the rules from `packages/shared/src/voice/voiceVideo.ts`. Both
room adapters prepare the video lanes and peer state channel. Camera controls,
capture adapters and video rendering belong to the platform features. Web
implements camera and screen through its call-owned `VoiceVideo` adapter and
muted views; see [camera](adr/0023-web-camera.md) and
[screen sharing](adr/0026-web-screen-sharing.md). Android implements both sources and native screen reception; see
[the Android screen decision](adr/0027-android-screen-sharing.md). Cross-platform
physical-device acceptance remains separate. Reserving these resources alone never requests capture. Private calls reuse these sources after their own selected-endpoint admission;
see [private calls](private-calls.md). Their caller/answerer ordering remains
independent of server participant ordering.

## Initial negotiation

| Lane   | Owner                               | Lifetime                              |
| ------ | ----------------------------------- | ------------------------------------- |
| Audio  | Existing microphone/listening rules | Existing voice call                   |
| Camera | One `VoiceVideoSource`              | Until stopped, ended or call teardown |
| Screen | Another `VoiceVideoSource`          | Independent of camera/audio           |

1. Reuse Gateway authentication, Servers admission and temporary participant IDs.
2. The smaller participant ID creates the initial offer. After audio, call
   `reserveVoiceVideoSlots(peer)` exactly once, before creating that offer.
3. Only that offerer creates an ordered, reliable data channel labelled
   `discordia.video-state.v1`. Do not set retransmission/lifetime limits.
   Bind the remote channel's handlers and send current state immediately if it
   is already open; native delivery can occur after its open transition.
4. The answerer creates no video transceivers of its own. After remote SDP and
   before `createAnswer`, `prepareVoiceVideoAnswer(peer)` adopts the layout and
   sets video directions to `sendrecv`. Otherwise implicit receivers may stay
   receive-only. `negotiatedVoiceVideoSlots(peer)` reads the established layout
   on either side, ignoring unassociated local transceivers and ambiguous layouts.
5. `voiceVideoKindForMid(slots, event.transceiver.mid)` distinguishes camera and
   screen. The peer closure supplies the participant. Neither stream order nor
   an account ID provides that association. Unknown MIDs have no video role.

`ontrack` can run during `setRemoteDescription`, before its promise resolves.
Video views must wait for the adopted layout or retain those events until it is
available. Check that the attempt and peer still belong to the current call.
Web's audio handler ignores video, including initially empty reserved receivers.
No camera or screen permission is requested during this preparation.

An audio-only peer can continue the existing audio call. Missing video slots or
a non-sending negotiated direction disables video for that peer; do not restart
audio to recover it. A fresh compatible call is required to adopt this layout.

## Local sources

Create one `VoiceVideoSource` per source per admitted call. Its `publish` callback
replaces **only that source's sender** on every current, negotiated peer using
`replaceVoiceVideoTrack`. Its `onChange` callback updates local presentation and
advertises current source state. Capture adapters must expose every acquired
track through `getTracks`; Shared accepts exactly one live video track. Its
`onEnded(listener)` adapter subscribes to that track and returns an unsubscribe
callback. Native's published track type omits EventTarget methods, so the narrow
event binding remains in Mobile rather than in Shared's track requirement.

| Action/result                   | Required behavior                                                         |
| ------------------------------- | ------------------------------------------------------------------------- |
| Explicit enable                 | `start(capture)`; request only that source, with audio disabled           |
| Denied/cancelled permission     | Source error; no automatic retry or audio teardown                        |
| Successful capture/publication  | Source on; microphone and other source unchanged                          |
| Explicit disable                | `stop()` stops capture immediately, then detaches video                   |
| Browser/OS ends capture         | Same source stop, including removing its ended listener                   |
| New participant                 | After negotiation, attach current `snapshot.track` to its matching sender |
| Room replacement/logout/lock    | `close()` both sources, then existing peer teardown                       |
| Android background              | Active screen keeps audio/screen and stops camera; other calls close      |
| Late capture/replace completion | Retired source cannot become on or revive another call                    |

Only one capture request/publication may be pending per source. A cancelled OS
dialog cannot be dismissed by Shared; release its eventual result and require a
fresh explicit action. Publication is serialized, so a delayed detach cannot
overtake a newer track. Shared stops tracks before freeing the native container;
the adapter's `release` frees that container, and is a no-op for a browser stream.

The publisher must surface any current-peer replacement failure. Shared then
stops that capture, including copies already attached to other peers. Native
124.0.8's replacement can resolve without updating its sender; the helper checks
`sender.track`. A codec-envelope rejection is a video error, not a reason to
renegotiate or close working audio. Capture controls own user-facing feedback.

## Remote display state

The data channel carries UTF-8 JSON, at most 64 characters, exactly:

```json
{ "camera": false, "screen": true }
```

The label versions the contract. `parseVoiceVideoState` rejects missing/extra
fields, non-booleans and non-string messages. The state grants no permission and
contains no user, participant or login identifier. Identity remains the channel's
current admitted peer. Ordered/reliable delivery plus complete absolute values
make repeated snapshots harmless; there are no toggle commands or replay log.

Native Android 124.0.8 reports unlimited limits as `-1`; browser uses null and
native declarations also allow undefined. Shared accepts these unset forms,
rejecting reported finite limits, including zero. Android fills incoming order
and reliability metadata with defaults: it cannot prove a peer's actual settings.
Both first-party offerers therefore create the ordered/reliable channel explicitly;
these display hints never authorize an operation or attest remote capture cleanup.

Start hidden. Send the current complete state when the channel opens and when a
source changes; publish off immediately on local stop, without awaiting detach.
Before the channel opens, keep only the latest state. Permit no unbounded state
queue: when `bufferedAmount` exceeds 1,024 bytes, close the state channel and stop
local video sources while preserving audio. Local video must not transmit without
an open usable state channel. Display requires advertised on AND the associated
live, unmuted track. Off, malformed state, channel loss or participant departure
hides the view and discards any frozen frame. These are display/cleanup rules,
not evidence that a remote client released its camera.

Web opens the display picker only from an explicit admitted action, with audio
excluded. It keeps screen in a separate unmirrored, uncropped tile while camera
remains visible. Footer/sidebar stop, the browser's capture-ended event and call
teardown release that source; changing the window uses stop/share again. Picker
cancellation/denial leaves the other sources running. No automatic retry occurs.

Android shares the whole display with system consent and no system audio. Native
foreground services keep audio and screen alive while showing another app; camera
stops. Ending the presentation while hidden ends the call. Route departure, lock,
logout and destruction always close the attempt. Receivers use separate silent,
unmirrored screen views and release view containers without destroying peer tracks.

## Verification and delivery boundary

Shared tests cover layout/MID association, strict state validation, replacement,
capture denial, stopping, track ending, source independence and retired results.
Room tests cover slot preparation and audio playback isolation. Local synthetic
browser WebRTC exchanged all three RTP sources and the state channel with one
offer. Camera-off preserved audio/screen delivery; offer/answer remained below
Communications' 16,384-character SDP limit. No SDP or media is stored in tests.

Web's platform check also exercised the actual call controller and React views
with three Chrome clients, synthetic camera/microphone devices and controlled
signaling/admission. Both cameras rendered, a newcomer received active cameras,
mic mute left camera running, camera-off preserved increasing received audio,
and provider teardown ended all captured tracks. Toggling did not add offers.
This is client/WebRTC evidence, not live-Gateway or physical-device acceptance.

Web screen verification used three Chrome 152.0.7977.82 clients, actual browser-tab
`getDisplayMedia` capture and synthetic microphone/camera tracks. Screen and camera
rendered together, including for a newcomer. Microphone mute and navigation kept
sharing; sidebar stop removed screen while camera and received audio bytes continued.
An injected track-ended event exercised browser-stop cleanup, and workspace logout
ended all acquired tracks. Toggling sent no extra offers; maximum SDP was 10,664
characters. Admission/signaling were controlled fixtures, not the live Gateway.
The native browser stop button, physical devices and Web↔Android screen delivery
still need acceptance; automated tests cover picker cancellation and late results.

This does not prove native camera/display capture, Android SDP compatibility,
rendering, accessibility or audible Web/Android delivery. Platform implementation
must exercise those cases with real media, including simultaneous source changes,
new peers, local mute, background and logout. Android declares camera permission for its camera controls; joining alone
requests no camera access. Its native capture and views require a rebuilt APK
and the Android/Web runtime acceptance described above.

There are no new dependencies, environment variables, migrations or backend wire
fields. Rollback restores audio-only clients; existing calls must rejoin to use
the new negotiated layout. See [ADR 0022](adr/0022-independent-video-sources.md)
for the alternatives and [the room protocol](../../discordia-communications/docs/voice-protocol.md)
for authentication, admission and existing SDP/ICE limits.
