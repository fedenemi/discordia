# Speaking activity in Web voice

> **Superseded UI (DIS-395).** This document describes the Web and Android
> interface that DIS-395 replaced. The components, files, control placement and
> validation records it names no longer exist. Shared behavior and backend
> contracts it cites still apply. For the current clients see the
> [Web](../apps/web/docs/architecture.md) and
> [Android](../apps/mobile/docs/architecture.md) documents.

The call-owned `VoiceActivity` measures the microphone and received WebRTC audio.
`WebVoiceRoom` attaches every accepted capture and each remote stream, removes
departed participants, and stops analysis with the call. A participant's card and
sidebar row consume `speakingParticipants`; mute announcements suppress their ring.
The observer sidebar receives its mute announcements independently of the call
roster. A preview without a joined media connection cannot measure speaking.

Permission restoration does not turn on the microphone automatically. Explicit
unmute captures a new stream and attaches it to the same participant's meter.
Screen navigation preserves the call; replacement, failure, logout and hang-up
retain the existing cleanup boundary. No audio is recorded or persisted.

The [short decision record](adr/0020-web-voice-activity.md) explains local measurement,
participant identity, thresholds and limitations. Authentication and broker
signaling follow [the existing Web voice decision](adr/0011-web-voice-client.md).

## Verification

Focused tests cover silence/audio/silence, independent participant IDs, release
timing, disabled/muted/ended tracks, replacement streams, unsupported/suspended Web
Audio, timer/listener/node cleanup, permission restoration, accessible feedback,
call replacement and ignored callbacks from retired calls.

On 2026-10-25, two Chrome 152.0.7977.82 processes rendered the actual Web call
controller, provider, cards and sidebar in a temporary React harness. Synthetic
WAV microphones supplied silence/audio/silence. Both browsers observed local and
received activity, matching accessible labels, visible ring styling and inbound
RTP packets. Both Communications instances held the room binding. Mute cleared
activity; browsing retained the call; explicit replacement closed the old context
and tracks and removed its participant. Logout and hang-up closed all contexts,
microphone tracks and peers. The driver exited 0; temporary harness and stack
were removed. This establishes browser component/media behavior, not a complete
login-screen walkthrough, audible hardware quality or Android acceptance.

App input: `feature/DIS-340` based on `b41f6a1b9bbd060be45513ef421f3f0fffa43160`.
The three changed production files (`voiceRoom.ts`, `VoiceParticipantCard.tsx`,
`VoicePresenceList.tsx`) have a combined
`git diff b41f6a1b9bbd060be45513ef421f3f0fffa43160 HEAD -- <those paths> | sha256sum`
fingerprint of `6b7869f5906e1be3ad6ced0b82f0e4ad0479efcea402f90d2b0c6898ece1c3d2`.
The compatible disposable backend inputs were unmodified `main` snapshots:
Infra `af1ff346`, Communications `d72a6624`, Users `480ce5d6`,
Servers `23d10f15` and Gateway `89819330`. The checked-out older Communications
branch rejects Web's existing `supports_listen_only` field; the fixture used the
already implemented contract from `main`, without changing any backend checkout.

No dependencies, environment variables, migrations or backend events were added.

Final checks exited 0 with Node 22.22.3/npm 10.9.8:

- `VITE_API_BASE_URL=http://127.0.0.1:18006 EXPO_PUBLIC_API_BASE_URL=http://127.0.0.1:18006 npm run validate`:
  formatting, lint, types, 2,100 Shared + 483 Web + 420 Mobile tests, coverage,
  Web build and Android/iOS bundle exports passed. The first run without the CI
  URLs stopped at Mobile configuration; the configured rerun passed.
- `node scripts/audit-npm-vulnerabilities.mjs`: regression checks and audit passed.
- `docker build -f apps/web/Dockerfile --build-arg VITE_API_BASE_URL=http://127.0.0.1:18006 --tag discordia-web:dis340 .`:
  image built; `docker image inspect --format '{{.Config.User}}' discordia-web:dis340`
  returned `101` and the identity assertion passed.

Existing warnings remain: Mobile `RegistrationEnergy.tsx` ref-cleanup lint,
dependency deprecation/install-script notices, Vite's large-chunk warning, and
Expo's `NO_COLOR`/`FORCE_COLOR` warning. No unrelated source was changed.
