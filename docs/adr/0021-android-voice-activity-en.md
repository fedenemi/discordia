> English translation of [`0021-android-voice-activity.md`](0021-android-voice-activity.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0021: Measure Android voice activity from native RTP statistics

## Context

Android call tiles should show the same speaking indicator as Web
([ADR 0020](0020-web-voice-activity-en.md)), but React Native has no browser Web Audio
context. `react-native-webrtc` exposes sender and receiver `getStats()` reports,
which include the standard WebRTC audio measurements. Every reading crosses the
native bridge, so polling frequency has a cost. Each temporary participant needs
its own meter, and readings must stop when tracks are muted, replaced or released.

## Decision

Use `react-native-webrtc` 124.0.8's existing sender/receiver `getStats()` APIs.
Mobile selects the local audio `media-source` or remote audio `inbound-rtp`
report matching the current track ID. Each temporary participant has a separate
meter; one sender measures our microphone even when several peers receive it.

Prefer interval RMS from energy/duration counter differences when available;
otherwise use `audioLevel`. These are the [standard WebRTC audio measurements](https://www.w3.org/TR/webrtc-stats/#dom-rtcinboundrtpstreamstats-totalaudioenergy).
Packet counts, presence and microphone permission do not measure sound.

Shared owns the small activity timing rule: 0.02 to start, 0.01 to remain active,
and 250 ms release, matching Web's current thresholds. Mobile polls every 200 ms
with at most one pending read per endpoint. Unusable, cached or failed readings
clear activity; a stalled read clears the previous indication after 600 ms.
Tiles have a green border, visible “Hablando” text and an accessible name.

## Reason and consequences

React Native has no browser Web Audio context. Reading existing RTP statistics
avoids another native dependency, extra microphone capture, PCM transfer across
the bridge, audio recording/storage and a backend speaking-event contract.
The slower poll reduces native bridge traffic; it may miss very short sounds.
The release ends on the first poll after 250 ms, so timing differs from Web.
This is sound energy, including noise, rather than speech recognition.

Unavailable statistics leave the ring off while audio remains usable. A local
microphone without a peer sender has no RTP source to measure. Local mute hides
the received activity only on this device. Observers have no audio to measure.
Devices are not expected to show identical timing, and the thresholds still need
native audio acceptance.

The foreground call owns the timer and source bindings. Mute, permission loss,
track replacement and departure retire the relevant reading; late results cannot
revive it. Existing call teardown stops analysis before releasing native media.
No session, Gateway, broker, environment or schema contract changes.

See [Android voice ownership](0012-android-voice-client-en.md),
[cross-instance signaling](../../../discordia-communications/docs/adr/0003-transient-voice-rooms-en.md)
and [behavior and verification](../android-voice-activity.md).

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision
above is unchanged._ **Recorded** options are already rejected in this ADR or in a linked
document. **Comparable** options are ruled out by the constraints cited; the repository
does not record that they were evaluated when the decision was made.

- **Recorded — Web Audio analysis, as on Web.** React Native has no browser Web Audio
  context.
- **Recorded — another native dependency, an extra microphone capture, PCM transfer
  across the bridge, recording, or a backend speaking-event contract.** Reading existing
  RTP statistics avoids all of them.
- **Recorded — packet counts, presence or microphone permission as the indicator.** They
  do not measure sound.
- **Recorded — polling as often as Web samples.** The 200 ms poll reduces native bridge
  traffic, at the recorded cost of missing very short sounds
  ([ADR 0020](0020-web-voice-activity-en.md) samples every 80 ms).
- **Comparable — thresholds owned by Mobile.** Shared owns the timing rule so that the
  start, hold and release values match Web's.
