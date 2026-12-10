# Speaking activity in Android voice

> **Superseded UI (DIS-395).** This document describes the Web and Android
> interface that DIS-395 replaced. The components, files, control placement and
> validation records it names no longer exist. Shared behavior and backend
> contracts it cites still apply. For the current clients see the
> [Web](../apps/web/docs/architecture.md) and
> [Android](../apps/mobile/docs/architecture.md) documents.

`MobileVoiceRoom` binds the call's current sender and receivers to
`MobileVoiceActivity`. The native meter reads audio statistics; Shared's
`sampleVoiceActivity` applies the threshold/release rule. `VoiceChannel` presents
the returned participant IDs as a green border and “Hablando” text/accessibility
label. A microphone enabled during silence never lights the indicator by itself.

Analysis uses existing authorized audio endpoints. It neither captures another
microphone nor records, logs, stores or broadcasts audio/statistics. Existing
Gateway authentication, channel admission and RabbitMQ signaling are unchanged.
The [short ADR](adr/0021-android-voice-activity.md) records the alternatives,
sampling cost and deliberate limits.

Source replacement, mute, withdrawn speaking capability and participant removal
retire their readings. Route blur, background, room replacement, socket failure
and authenticated-workspace unmount use the existing call shutdown, which now
also removes the meter timer. Late native results cannot update a retired source.
Returning to the foreground still requires explicit join.

## Verification

Focused suites cover threshold/release timing, independent local/remote activity,
same-account participant identity, silence, malformed/unrelated/missing reports,
energy differences, counter resets, cached/stalled/failed reads, bounded polling,
track replacement, mute, permission loss, departure, teardown and readable UI.
These use native-interface fixtures; they do not establish which statistics a
particular Android runtime produces or prove audible media delivery.

Local checks passed on 2026-10-25 (exit 0):

- `npm run test --workspace=discordia-mobile -- src/features/voice/MobileVoiceActivity.test.ts src/features/voice/mobileVoiceRoom.test.ts src/features/voice/VoiceChannel.test.tsx`: 58 tests.
- `npm run test --workspace=@discordia/shared -- src/voice/voiceActivity.test.ts`: 6 tests.
- `VITE_API_BASE_URL=http://127.0.0.1:18006 EXPO_PUBLIC_API_BASE_URL=http://127.0.0.1:18006 npm run validate`:
  formatting, lint, types, 2,106 Shared + 471 Web + 441 Mobile tests, coverage,
  Web build and Android/iOS exports.
- `node scripts/audit-npm-vulnerabilities.mjs`: installed backport regressions
  and vulnerability audit.
- `docker build -f apps/web/Dockerfile --build-arg VITE_API_BASE_URL=http://127.0.0.1:18006 --tag discordia-web:dis341 .`:
  image build; runtime-user inspection returned `101` and its assertion passed.

Existing warnings remain: `RegistrationEnergy.tsx` ref cleanup, Vite chunk size,
and Expo's `NO_COLOR`/`FORCE_COLOR` conflict.

Native acceptance remains required: rebuild/install Android, join the same room
as Web, and verify local and remote silence → sound → silence, own/local mute,
speaking-permission loss/restoration, room replacement, background and logout.
Confirm the RTP reports contain the matching audio track and usable level or
energy counters. Inspect only numeric levels and field availability; never log
tokens, audio, signaling payloads or complete reports. Observe sampling cost
with several participants. Android/iOS bundle exports are separate evidence.

No dependencies, environment variables, backend events or migrations were added.
