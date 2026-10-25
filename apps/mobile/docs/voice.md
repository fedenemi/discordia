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
Los directorios nativos generados quedan fuera de Git. La cámara está bloqueada;
solo se captura audio, con permiso de micrófono.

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

Las pruebas automáticas cubren permisos, estado, refresh, handshake, SDP/ICE y
limpieza. `npm run validate` terminó con código 0: 319 pruebas Shared, 91 Web y
105 Mobile, formato, lint, TypeScript, build Web y exports Android/iOS.
`npm audit --audit-level=high` terminó con código 0. Metro avisó del conflicto
entre `NO_COLOR` y `FORCE_COLOR`, sin afectar los exports. La imagen Web de CI
no se pudo comprobar porque Docker Desktop no está disponible.
La generación aislada con `expo prebuild --platform android --no-install`
pasó. `./gradlew assembleDebug` no pudo arrancar porque falta Java; tampoco hay
SDK Android configurado ni dispositivos físicos disponibles en este entorno.
No se ha comprobado un APK ni audio audible.

[ADR de las decisiones](../../../docs/adr/0012-android-voice-client.md).
