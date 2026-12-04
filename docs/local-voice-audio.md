# Local participant audio

> **Status note (2026-12-04).** The controls, controller methods and verification
> described below belong to the interface that DIS-395 replaced. The current Web
> and Android clients have no local participant mute and no per-participant
> volume control; see the status note in
> [ADR 0016](adr/0016-local-participant-audio.md). This page is kept as history.

While joined, Web and Android offer **Silenciar para mí** beside each remote
participant and **Volver a oír** after selection. Own microphone controls and
server-declared microphone labels retain their separate meanings.

`WebVoiceRoom.setParticipantMuted` and `MobileVoiceRoom.setParticipantMuted`
change received tracks only. Their snapshots expose local choices and the current
participant ID; screens delegate to the current attempt. Track arrival applies
the choice before playback, and peer removal or call cleanup forgets it.

See [ADR 0016](adr/0016-local-participant-audio.md) for the lifetime and alternatives.

Web large participant cards expose their icon-only speaker control and 0–100%
received-volume slider in a right-click menu. Focused cards support Menu/Shift+F10;
an overflow button also opens it for keyboard and touch users. The native dialog
contains focus without closing on volume changes and restores its trigger when
dismissed. The workspace keeps levels by temporary remote
participant ID and applies them to the corresponding playback element before
new streams play, without reconnecting peers or publishing a command. Navigating
away from the call screen retains the level; roster removal, call replacement,
failure or departure clears it. The slider changes neither outgoing capture nor
other participants. Local participant mute and silence-everyone continue to
override playback. At 0%, the speaker control shows muted; unmuting at that level
restores 100%. No backend contract, storage, dependency or configuration changes.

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

A headless Chrome probe with three production Web voice controllers, playback
sinks, a synthetic microphone and in-process signaling passed audio isolation.
Before mute, Ana received Bruno and Carla and Carla received Bruno (RMS around
0.035). Muting Bruno at Ana reduced only that receiver to zero while the other
two remained above 0.013. Unmute restored Ana's Bruno receiver above 0.013;
no signaling write or renegotiation occurred. Cleanup preserved login.

The initial probe omitted playback sinks and reported zero baseline receiver
energy despite active capture. Adding the sinks used by the production screen
resolved that fixture problem. This verifies browser media behavior with synthetic
audio; it does not exercise Gateway or native Android. Real Android listening
and the Web–Android three-person case remain pending.
