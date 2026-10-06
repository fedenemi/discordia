# Local participant audio

While joined, Web and Android offer **Silenciar para mí** beside each remote
participant and **Volver a oír** after selection. Own microphone controls and
server-declared microphone labels retain their separate meanings.

`WebVoiceRoom.setParticipantMuted` and `MobileVoiceRoom.setParticipantMuted`
change received tracks only. Their snapshots expose local choices and the current
participant ID; screens delegate to the current attempt. Track arrival applies
the choice before playback, and peer removal or call cleanup forgets it.

See [ADR 0016](adr/0016-local-participant-audio.md) for the lifetime and alternatives.

## Verification

Controller tests exercise three participants: one receiver is disabled while the
other receiver and outgoing microphone stay enabled, with no signaling write or
peer close. They also cover unmute, late tracks, stale callbacks, participant
removal/reappearance, and cleanup without logout. Screen tests exercise both
buttons and exclude self. Run `npm run validate` from the repository root.

For audible acceptance, join Ana, Bruno and Carla on supported clients. Ana mutes
Bruno: Ana must still hear Carla and Carla must still hear Bruno. Ana unmutes:
Bruno is audible again without rejoining. Repeat with Android as the muting client,
then leave/rejoin and verify the preference is cleared. Automated native mocks
and Expo exports do not prove audible device behavior. Device acceptance remains
pending.

`npm run validate` exited 0: formatting, lint, TypeScript, 568 Shared tests,
131 Web tests, 156 Mobile tests, Web build and Android/iOS exports. Expo reported
only the environment warning that `FORCE_COLOR` overrides `NO_COLOR`.

A headless Chrome probe using three production Web voice controllers established
all peer connections and exchanged RTP through an in-process signaling fixture.
Its baseline had zero audio energy before muting, with both generated tones and
a file-backed test microphone. This probe is inconclusive for audible isolation
and is not an acceptance pass; it also does not exercise Gateway or Android.
