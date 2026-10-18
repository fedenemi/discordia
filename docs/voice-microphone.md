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

## Protocol and rollout

Use DIS-204's `voice_join.muted`, `voice_set_microphone` and
`voice_microphone_set`. The ACK must match the request, channel, participant,
user and requested value. Only `invalid_voice_command` for our announcement is
recoverable; access loss and room failures still end the attempt.

Both Communications instances must run the DIS-204 contract before this client.
The initial protocol verification used local `feature/DIS-204` source at
`4fb61a3`; its integration into the main service checkout was still pending.
No new App dependencies, configuration or migrations are required. Reverting the
client removes its controls without changing persistent data.

## Verification

Automated checks cover protocol booleans, ACK correlation, deadlines, retries,
absent/ended tracks, retained choice, stale responses, outgoing track changes,
incoming audio preservation, participant labels and both platform controls.
Run `npm run validate` for formatting, lint, types, coverage, Web build and
Android/iOS bundle exports. Exports and mocked native tracks do not prove
microphone behavior on an Android device.

Local checks on 2026-10-06 passed with Node 22.22.3/npm 10.9.8:
`npm run validate` (536 Shared, 127 Web and 152 Mobile tests), dependency audit
and Web container build; runtime user is `101`. Metro warned about conflicting
`NO_COLOR`/`FORCE_COLOR` settings; exports still completed.

A temporary Chrome DevTools driver exercised the actual Web voice screen and
controller from `feature/DIS-205` (base `19a5455`, uncommitted changes). Two separate
Google Chrome 152.0.7977.82 processes used distinct WAV microphone tones through
Gateway, Users, Servers and two Communications instances. Both running instances'
Python source matched DIS-204 `4fb61a3`; two RabbitMQ channel bindings confirmed
distributed recipients. Receiver audio changed from tone to sustained silence and
back, incoming audio remained available, roster labels followed the change,
participation stayed unchanged during mute, and explicit retry after socket loss
created a fresh muted participation. Explicit leave completed on both clients.
This measures synthetic browser audio; it is not listening evidence from a phone.

Real Web↔Android acceptance still requires a native Android build and microphone
permission, Gateway, Users, Servers and two compatible Communications instances:

1. Join the same voice channel and hear both directions.
2. Mute Web: Android hears silence and sees the muted label; Web still hears Android.
3. Unmute Web: Android hears audio and sees the active label. Repeat from Android.
4. Drop/rejoin while muted, verify fresh participation remains silent; leave,
   navigate away and background Android to verify media cleanup.

See [ADR 0015](adr/0015-own-microphone-control.md) for the reasons.
