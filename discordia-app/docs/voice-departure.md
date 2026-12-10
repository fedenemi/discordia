# Explicit voice departure

Web and Android provide **Salir de voz** while joined and **Cancelar unión** while
permission or admission is pending. Both actions stay on the channel screen,
confirm that local audio is off and permit a fresh explicit join. Login is unchanged.
Web channel/server navigation retains the workspace-owned call and playback.
Both sidebars show its channel and provide return/hang-up actions. Explicitly
joining another voice channel stops the previous attempt before starting its
replacement. Web workspace/session departure and Android route/background cleanup
still end their media.

Each platform owns its media lifecycle in `src/features/voice`. Shared's existing
voice parser and the backend protocol are unchanged. Controllers stop microphone
and peer audio before sending `voice_leave` and closing their voice-only socket.
If no participant has been admitted, cancellation just releases the pending attempt.
A microphone result received after cancellation is stopped rather than installed.
Late roster, SDP and media work cannot revive a departed attempt.

Departure does not wait for a server reply. The UI confirms local shutdown only;
Communications distributes removal through its existing room announcements, with
disconnection and lease expiry as fallbacks. A last departure yields an empty
participant roster; observers can still keep the room's broker bindings alive.
See [ADR 0014](adr/0014-explicit-voice-departure.md).

## Verification

Focused tests cover Web and Android leave controls, pending cancellation, repeated
cleanup, preserved login, rejoin, late capture/refresh/negotiation and cleared
playback. The repository gate is `npm run validate`; CI additionally audits dependency
backports and builds the Web runtime image.

Runtime acceptance requires two authorized participants through Gateway and
Communications: verify bidirectional audio, leave each client explicitly, observe
remote removal, leave the last participant, then rejoin the empty channel.
Automated browser microphones prove packets and lifecycle, not audible hardware
playback. Android bundle exports do not prove device behavior. Physical Android
and audible Web/Android acceptance remain pending.

## Local evidence — 2026-10-06

`npm run validate` exited 0 with Node 22.22.3/npm 10.9.8: 521 Shared,
121 Web and 146 Mobile tests, formatting, lint, typechecks, Web build and
Android/iOS exports. Metro reported the existing `NO_COLOR`/`FORCE_COLOR`
warning; exports completed. `node scripts/audit-npm-vulnerabilities.mjs`
exited 0. The Web Docker build with `VITE_API_BASE_URL=http://127.0.0.1:18006`
exited 0, and its runtime user is `101`.

The temporary `/tmp/dis203-stack.sh` probe reused the observer assertion's isolated
Compose setup and ran `/tmp/dis203-runtime.mjs` against Gateway, Users, Servers,
RabbitMQ and two Communications instances. Exit 0: two Chrome 152.0.7977.82
processes rendered the actual Web voice component and exchanged bidirectional
WebRTC packets using synthetic microphones. Explicit departure stopped local
tracks and peers, preserved login and removed the participant from the remaining
client and observer. Last departure produced an empty roster; fresh rejoin succeeded.
Both Communications processes held the room binding. The App input was the
`feature/DIS-203` working tree based on `dev` revision `313b24c`.
The temporary component harness and isolated stack were removed afterwards.

No Android SDK, JDK or attached Android device is available in this environment.
APK compilation, audible physical playback and Android/Web interoperability remain
unverified; no acceptance or Linear completion is claimed for those cases.
