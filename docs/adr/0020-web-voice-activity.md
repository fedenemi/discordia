# ADR 0020: Measure Web voice activity in the browser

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

Existing [admission and session decisions](0011-web-voice-client.md) and
[cross-instance room signaling](../../../discordia-communications/docs/adr/0003-transient-voice-rooms.md)
remain the surrounding contracts. See [behavior and verification](../web-voice-activity.md).
