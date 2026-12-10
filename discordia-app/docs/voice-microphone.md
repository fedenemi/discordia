# Own microphone control

Web and Android expose **Silenciar micrófono** / **Reactivar micrófono** while
joined. The outgoing track changes immediately; incoming audio, login and room
participation remain active. A separate status shows pending announcement or a
safe error with **Reintentar aviso**. Unmute is disabled during the ten-second
ACK wait. Local mute remains available during pending unmute; it silences the
track immediately, then announces that choice after the earlier request settles. Participant and navigation labels come from Communications rosters.

A missing/ended track requires leaving and joining again; no state is published
as if capture succeeded. Denied permission never opens a voice socket. Network
loss, withdrawn access, Web workspace/session departure and Android backgrounding
retain media cleanup. Rejoining retains the local mute choice and declares it
with the new participant. Web keeps its call and microphone/silence-everyone
choices across channel/server navigation; workspace/session departure forgets
them. Android screen departure still ends the call and forgets its choice.

## Silence everyone and rollout

Web's headset control now declares `deafened` together with `muted` through the
existing join, microphone command and acknowledgement. Enabling it silences
playback and capture immediately. Disabling it restores playback while preserving
mute; a permitted microphone unmute clears it. Joined/pre-join cards and sidebar
rows show headset first, otherwise mic, otherwise neither. Observers reuse their
existing rosters and profile summaries without media permission or another watch.

Shared serializes complete pairs and checks request, channel, participant, user
and both values. Late replies cannot undo the newest local choice. After ten
seconds, uncertainty keeps local silence and offers retry; an already queued newer
pair is sent first. Listen-only participants can deafen without capture and can
retry announcements while speech remains forbidden. A late capture cannot unmute
after a newer silence choice.

Browsing preserves the call. Explicit leave/replacement resets deafening and
retires callbacks. Retrying the same failed call retains the local pair and
announces it on a new participant. Logout ends its owner. Android keeps its
existing mute-only UI; Shared accepts older rosters without inventing deafening.

Replace both strict Communications instances before enabling this Web version.
Existing mute-only commands omit `deafened` and assign false. For rollback,
withdraw the new client declarations, including open tabs, before draining and
replacing both backends together. No dependency, environment variable or migration
is added. The [backend protocol](../../discordia-communications/docs/voice-protocol.md)
owns wire details; [ADR 0015](adr/0015-own-microphone-control.md) explains the choices.

## Verification

Use both public URL variables from CI when running `npm run validate`:
`VITE_API_BASE_URL=http://127.0.0.1:18006` and
`EXPO_PUBLIC_API_BASE_URL=http://127.0.0.1:18006`.
They are existing configuration, not new feature settings.

Local verification on 2026-11-11:

- Formatting, lint and all workspace typechecks passed. Shared coverage tests
  passed (2,756), Web coverage tests passed (631), and Mobile tests passed (585).
  The aggregate command first stopped on missing Mobile configuration; the Mobile
  suite and remaining builds then passed with both CI variables supplied.
- `npm run build` passed: Web production build and Android/iOS bundle exports.
  The Web Docker build passed and runs as user `101`.
- `node scripts/audit-npm-vulnerabilities.mjs` passed, including the repository's
  verified security backports. Bare npm audit still reports upstream advisories.
- The real-session protocol probe passed through Gateway, Users, Servers and two
  Communications processes. It checked complete pairs, late observers, legacy
  commands and foreign/stale participant rejection.
- **Full browser acceptance is incomplete.** Chrome established a real peer
  connection, but the broker then closed a channel with
  `CHANNEL_ERROR - expected 'channel.open'`; participants were removed as
  `unavailable`. A wider broker suite also failed intermittently during reconnect.
  The unchanged `dev` voice broker tests passed in a separate run, so the cause
  has not been isolated. Do not count this as successful browser/media acceptance.

Automated controller tests cover immediate local mute/playback, rapid changes,
ACK/error/timeout ordering, listen-only operation, delayed capture, navigation,
retry/replacement and remote card/sidebar badges. Exports and mocked native tracks
cannot prove microphone behavior on an Android device.

Real Web↔Android acceptance still requires a native Android build and microphone
permission, Gateway, Users, Servers and two compatible Communications instances:

1. Join the same voice channel and hear both directions.
2. Mute Web: Android hears silence and sees the muted label; Web still hears Android.
3. Unmute Web: Android hears audio and sees the active label. Repeat from Android.
4. Drop/rejoin while muted, verify fresh participation remains silent; leave,
   navigate away and background Android to verify media cleanup.

See [ADR 0015](adr/0015-own-microphone-control.md) for the reasons.
