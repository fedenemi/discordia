# Ejecutar y comprobar voz en Android

From a voice channel, Join opens the authenticated Gateway socket and waits for
room admission. Only speaking-capable admission requests microphone permission
and capture; listen-only participation needs neither. WebRTC connects audio
between clients. Leaving, opening another Discordia screen, locking or losing the
connection ends the call. Backgrounding keeps audio/screen only while presenting
and stops camera; other calls end. Returning requires explicit join.

Speaking tiles use a local native statistics meter. See the
[activity guide](../../../docs/android-voice-activity.md) for its timing,
cleanup and pending Android audio acceptance.

## Compilar la app

Con Node 22.22.3 y npm 11.19.0, desde la raíz del repositorio:

```sh
npx --yes npm@11.19.0 ci
```

Con Android Studio, su SDK y un JDK compatible configurados, desde `apps/mobile`:

```sh
# Dirección pública de desarrollo accesible desde el teléfono; nunca secretos.
export EXPO_PUBLIC_API_BASE_URL=http://<IP-LAN-de-tu-computadora>:18006
npx expo run:android --device
```

La app incorpora `expo-dev-client`, `react-native-webrtc` y su plugin de Expo.
Hay que recompilar al cambiar dependencias nativas o permisos. Expo Go no puede
usar voz. `npm run build:mobile` genera bundles JavaScript, no un APK.
Generated native directories stay outside Git. The native build declares camera
permission; only the explicit camera action requests it. Capture uses video only
and the existing camera lane, preserving microphone audio and local mute.

El stack local necesita Users, Servers con `connect_voice`, Gateway,
Communications y RabbitMQ, siguiendo las instrucciones de Infra. El teléfono
necesita acceder a Gateway por LAN: su `127.0.0.1` apunta al propio teléfono.
Fuera del desarrollo local, usar HTTPS/WSS. Como Web, empezamos sin STUN/TURN;
probar primero en una red local accesible. Redes distintas siguen pendientes.

## La prueba que falta (audio sin compartir pantalla)

Con dos Android físicos y cuentas autorizadas:

1. Entrar al mismo canal y escuchar voz en ambas direcciones. La etiqueta de sala
   y el contador de conexiones no prueban que se oye audio.
2. Denegar micrófono, habilitarlo en Ajustes y reintentar. Un canal sin permiso
   debe rechazar la unión y apagar el micrófono.
3. Volver al servidor y entrar a otro canal: el anterior deja de recibir audio.
   Abrir Perfil o pasar a segundo plano también corta la llamada; volver no la
   reanuda automáticamente.
4. Cortar la red, observar el estado de error, restablecerla y volver a entrar.
   La nueva participación negocia desde cero.
5. Repetir audio en ambas direcciones entre Web y Android y salir desde cada lado.

Automated checks cover permissions, state, refresh, handshake, SDP/ICE and
cleanup. Current source and APK evidence is listed below; audible calls on real
Android devices and across Web remain unverified.

[ADR de las decisiones](../../../docs/adr/0012-android-voice-client.md).

## Camera flow and acceptance

After admission, **Activar cámara** requests Android camera permission and starts
a front-camera video-only stream. **Cancelar cámara** cancels pending capture;
**Apagar cámara** stops it immediately. A denied permission leaves audio usable
and directs the person to Android Settings. A listener may enable camera without
microphone permission; `speak` continues to govern microphone capture only.

`MobileVoiceVideo` adapts Shared's `VoiceVideoSource` to native permission,
stream containers, sender publication and received camera MIDs. `NativeVoiceVideo`
loads one renderer lazily for the tiles. Preview has no audio track. Remote
video requires advertised camera-on plus a live, unmuted matching track; an
off signal removes the native view. Camera stops on background; route departure, logout and
call replacement retire all capture; returning requires explicit join and camera.
A local Expo visibility module preserves the call while Android shows a camera
permission dialog, which can pause a still-visible activity. A native activity
stop/destruction still closes voice, including a pending dialog. Older native
binaries retain conservative AppState shutdown until rebuilt.
There is no recording, new backend event, dependency, environment variable or
migration. Screen sharing adds the native service declarations below. Existing empty ICE-server configuration still limits connectivity.

Runtime acceptance must use the rebuilt APK with two Android devices and a
compatible Web camera client. Verify both directions of visible video and audible
audio, camera-off without audio interruption, microphone/local mute while video
continues, permission denial and explicit retry, track ending, new participants,
background/return, departure and logout. Capture pending at teardown must never
restart a camera. Private-call acceptance awaits the private-call implementation.
Automated tests and JavaScript exports do not prove these device behaviors.

## Screen sharing

After joining, **Compartir pantalla** opens Android's whole-display consent dialog.
**Cancelar pantalla** retires a pending request; a late grant is released.
**Detener pantalla**, Android's system Stop and ended capture remove the screen
tile. Camera, screen and microphone have independent senders. New participants
receive active sources. Listener-only members can share without microphone access.

An active presentation continues with audio when showing another app; camera stops
and never restarts automatically. Locking or leaving the Discordia voice route
ends the call. A pending dialog does not authorize background capture. Stopping
sharing while Discordia is visible preserves audio; while hidden it ends the call.
No app-only capture or system audio is included.

Rebuild and reinstall the APK. The local Expo module enables WebRTC's existing
MediaProjection service and adds the capture notification icon. Its own audio
service declares `mediaPlayback` and conditionally `microphone`. The manifest
adds `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_MEDIA_PROJECTION`,
`FOREGROUND_SERVICE_MICROPHONE` and `FOREGROUND_SERVICE_MEDIA_PLAYBACK`.
These declarations do not grant recording permission or bypass screen consent.
Old native binaries can receive screens but cannot initiate capture.

See [the short decision](../../../docs/adr/0027-android-screen-sharing.md).

## Verification

Automated checks must cover independent sources, cancelled/late consent, screen
ended, newcomers, native background/lock/destruction and silent unmirrored views.
Build an APK as well as exporting JavaScript; exports cannot validate services.

Local validation passed with 3,748 tests, the Web build and both bundle exports:
`VITE_API_BASE_URL=http://127.0.0.1:18006 EXPO_PUBLIC_API_BASE_URL=http://127.0.0.1:18006 npm run validate`.
The dependency audit and Web image build passed; its runtime user is `101`.
An arm64 APK assembled successfully. Inspection confirmed bundled JavaScript,
both native services, their four foreground permissions and the notification icon.
The build image matched all changed runtime/configuration sources. This testing
APK uses a loopback Gateway; rebuild with a phone-accessible LAN URL before use.

Warnings remain for the existing auth-ref lint, Web chunk size and native
toolchain deprecations, including the notification fallback for Android below 26.

Physical acceptance requires Android↔Android and Android↔Web: visible screen with
audible conversation, simultaneous camera, stop/cancel, app switching, lock,
permission denial, listener-only capture, rotation, new participants, network loss,
route exit and logout. Verify that Android's capture indicators disappear after
teardown. A compiled APK or mocked native events do not satisfy this device gate.
