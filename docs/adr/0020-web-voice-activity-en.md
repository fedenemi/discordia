> English translation of [`0020-web-voice-activity.md`](0020-web-voice-activity.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0020: Measure Web voice activity in the browser

## Context

Call participants should see who is speaking, shown by a green ring on cards and
sidebar rows. The Web call already holds the authorized microphone stream and every
received WebRTC stream, and the browser can analyze them with Web Audio. Activity
must follow capture changes such as muting, revoked speaking permission and ended
tracks, and its analysis must be released when the call ends but not merely on
navigation. Raw sound levels flicker between words.

## Decision

Reuse the call's authorized microphone and received WebRTC streams to measure
audio energy locally, keyed by temporary participant ID. One call owns one Web
Audio context. Every accepted microphone capture attaches to the meter, including
capture after speaking permission returns; revoked capture detaches its analysis.

Keep the existing 80 ms sampling, RMS thresholds of 0.02 to start and 0.01 to
remain active, and 250 ms release. Disabled, muted or ended tracks bypass that
release and become inactive at the next sample. Call teardown disconnects nodes,
closes the context and removes sampling and gesture listeners. Navigation alone
does not end the call.

Cards and sidebar rows expose speaking activity in their accessible names as well
as the existing green ring. Observer previews have no received media to measure.

## Reason and consequences

Measuring existing streams avoids extra capture, audio recording/storage, and a
new backend speaking-event contract. Broadcasting every meter change would add
network traffic for information each receiving browser can already derive.
Participant identity keeps separate tabs of the same account independent.

Thresholds and a short release reduce flicker between words. This detects sound,
including noise, rather than recognizing speech; it is not a moderation or
authorization decision. Unsupported or suspended Web Audio can leave the ring
off while the voice connection remains usable. Browsers need not show identical
timing. The room still owns stopping tracks, independently of analysis cleanup.

Existing [admission and session decisions](0011-web-voice-client-en.md) and
[cross-instance room signaling](../../../discordia-communications/docs/adr/0003-transient-voice-rooms-en.md)
remain the surrounding contracts. See [behavior and verification](../web-voice-activity.md).

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision
above is unchanged._ **Recorded** options are already rejected in this ADR or in a linked
document. **Comparable** options are ruled out by the constraints cited; the repository
does not record that they were evaluated when the decision was made.

- **Recorded — a backend speaking-event contract, or broadcasting every meter change.**
  It would add network traffic for information each receiving browser can already
  derive.
- **Recorded — an extra capture, or recording and storing audio.** Measuring the call's
  existing streams avoids both.
- **Recorded — keying activity by account.** Participant identity keeps separate tabs of
  the same account independent.
- **Recorded — treating the indicator as speech recognition, moderation or
  authorization.** It detects sound, including noise.
- **Comparable — a single threshold without a release time.** Two thresholds and a
  250 ms release reduce flicker between words.
- **Comparable — polling WebRTC statistics, as Android does.**
  [ADR 0021](0021-android-voice-activity-en.md) uses statistics because React Native has no
  Web Audio context, and records that its 200 ms poll may miss very short sounds. The
  browser has Web Audio, which this decision samples every 80 ms.
