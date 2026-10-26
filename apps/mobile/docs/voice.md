# Ejecutar y comprobar voz en Android

From a voice channel, Join opens the authenticated Gateway socket and waits for
room admission. Only speaking-capable admission requests microphone permission
and capture; listen-only participation needs neither. WebRTC connects audio
between clients. Leaving, opening another screen, backgrounding or losing the
connection ends the call. Returning requires explicit join.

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

## La prueba que falta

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
off signal removes the native view. Background, route departure, logout and
call replacement retire capture; returning requires explicit join and camera.
A local Expo visibility module preserves the call while Android shows a camera
permission dialog, which can pause a still-visible activity. A native activity
stop/destruction still closes voice, including a pending dialog. Older native
binaries retain conservative AppState shutdown until rebuilt.
There is no recording, new backend event, dependency, environment variable or
migration. Existing empty ICE-server configuration still limits connectivity.

Runtime acceptance must use the rebuilt APK with two Android devices and a
compatible Web camera client. Verify both directions of visible video and audible
audio, camera-off without audio interruption, microphone/local mute while video
continues, permission denial and explicit retry, track ending, new participants,
background/return, departure and logout. Capture pending at teardown must never
restart a camera. Private-call acceptance awaits the private-call implementation.
Automated tests and JavaScript exports do not prove these device behaviors.

### Source verification

With Node 22.22.3 and npm 11.19.0, the complete check exited 0: formatting,
lint, types, 2,263 Shared tests, 505 Web tests, 484 Mobile tests, the Web build
and Android/iOS exports. The 82 focused voice tests include permission-dialog
visibility, native-stop cleanup, capture races, camera publication and rendering.

```sh
VITE_API_BASE_URL=http://127.0.0.1:18006 \
EXPO_PUBLIC_API_BASE_URL=http://127.0.0.1:18006 \
VITEST_MAX_WORKERS=1 npm run validate
node scripts/audit-npm-vulnerabilities.mjs
docker build -f apps/web/Dockerfile --build-arg VITE_API_BASE_URL=http://127.0.0.1:18006 -t discordia-web:dis-344 .
docker image inspect --format '{{.Config.User}}' discordia-web:dis-344
```

The audit and image build exited 0; the image user is `101`. Existing auth-ref
lint, chunk-size and color-environment warnings remain. Expo autolinking finds
`discordia-voice-visibility`; a Docker-context copy check confirms its native
source survives the generated-Android exclusion. An arm64 local-testing APK assembled successfully using the maintained builder
with `ORG_GRADLE_PROJECT_reactNativeArchitectures=arm64-v8a`. The debug signature,
bundled JavaScript and Gateway-address checks passed, and its DEX contains the
native visibility module. APK inspection confirms camera and microphone
`uses-permission` entries. This validates compilation and packaging; installed
Android camera/audio behavior and cross-client acceptance remain unverified.
No new environment variables or database migrations are required.
