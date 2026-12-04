> Traducción al español de [`architecture.md`](architecture.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# Arquitectura de Android

El cliente Android es una app de React Native sobre Expo con Expo Router, Reanimated,
Gesture Handler y el React Compiler. Se reconstruyó desde cero en DIS-395; no queda
nada de la UI anterior. Las reglas de negocio, la validación, el estado de los
formularios, el estado de la sesión y cada adaptador del Gateway viven en
`packages/shared` (`@discordia/shared`). Esta app es owner de la presentación, la
integración nativa y la conexión entre ambas.

## Estructura de carpetas

```text
apps/mobile/
  app.config.js   Expo config; sets extra.pushNotifications from GOOGLE_SERVICES_JSON
  modules/
    voice-visibility/   local Kotlin module (hidden signal, audio session, speaker lease)
  src/
    app/          Expo Router: _layout.tsx (root providers), index.tsx (session gate)
    platform/     native adapters: services, session, WebRTC, push, files, Google proof
    design/       theme provider, text, icons, primitives, bottom sheet
    shell/        signed-in provider tree, tab frame, pane deck, drawer
    features/
      auth/           login, registration, recovery, PIN
      status/         platform-status banner
      servers/        servers tab, drawer panes, server/channel/membership sheets
      messages/       conversation, message list, composer, sheets, search pane
      directs/        direct-message list and conversation
      profile/        public profile sheet
      notifications/  notification history tab
      settings/       account tab: profile and security sections
      voice/          voice room pane
      calls/          private-call layer and overlay
      admin/          full-screen server administration and its sections
```

Reglas que mantienen esta forma:

- `platform/` es el único lugar que lee la configuración de Expo y los valores del
  entorno, crea adaptadores del Gateway o importa un módulo nativo.
- `design/` y `shell/` no importan funcionalidades, salvo `shell/Workspace.tsx`,
  que compone las pestañas.
- Los archivos llamados `*Model.ts` (y `shell/paneMath.ts`) contienen lógica pura sin
  ningún import de React Native. Son el único código que puede cargar el runner de
  tests.

Hay una sola ruta. `src/app/index.tsx` renderiza las pantallas de acceso o el espacio
de trabajo a partir del store compartido de la sesión; la navegación dentro del
espacio de trabajo es estado de componentes (pestañas, paneles, hojas), no rutas del
router.

## Layout raíz y control de sesión

`app/_layout.tsx` importa primero el polyfill de crypto, después monta
`GestureHandlerRootView → SafeAreaProvider → ThemeProvider → Stack` e inicia el
refresco programado de la sesión.

`app/index.tsx` restaura la sesión guardada antes de elegir una pantalla. Distingue
tres resultados, porque acá el refresh token se puede leer:

- restaurada → espacio de trabajo;
- sin login guardado o credencial rechazada → pantallas de acceso;
- servicio no disponible → una pantalla de "no disponible, reintentar", conservando
  las credenciales guardadas.

También busca la cuenta vinculada al PIN y lee los deep links de restablecimiento y
de invitación mediante `expo-linking`.

## Árbol de providers con sesión iniciada

`shell/Providers.tsx` (`WorkspaceProviders`), en orden de dependencia:

```text
ActionToastProvider
└ ServerMetadataSessionProvider
  └ NotificationSessionProvider (+ NotificationLifecycle)
    └ UserBlocksProvider
      └ PresenceProvider
        └ DirectMessagesProvider
          └ VoiceRoomProvider
            └ PrivateCallsProvider
              └ PresenceActivity → children
ToastHost (above the tab bar)
```

Están por encima de las pestañas para que cambiar de pestaña, panel u hoja nunca
corte una conexión, la sala de voz ni una llamada que está sonando. Los adaptadores y
los objetos de opciones son de nivel de módulo en `platform/services.ts`; los
providers compartidos recrean su owner ante una referencia nueva.

Bindings del ciclo de vida:

- `AppState` suspende y reanuda las notificaciones, la presencia y los mensajes
  directos.
- El audio en vivo sigue la señal nativa de "host oculto" de
  `platform/voiceVisibility.ts`, no `AppState`: el diálogo de permiso de micrófono
  hace que `AppState` informe inactive, y eso no debe cortar una llamada.
- Mientras una sala de voz o una llamada privada propia está activa,
  `platform/audioSession.ts` mantiene la sesión de audio en primer plano de Android
  (el `AudioSessionService` del módulo, con una notificación persistente), solicitada
  cuando empieza la unión o la llamada. Mientras se mantiene, ocultar la app o
  bloquear la pantalla conserva la sala o la llamada; sin ella (sin módulo nativo, o si
  Android rechazó el servicio) se sale de la sala y las llamadas se suspenden, como
  antes. Una activity destruida siempre termina ambas.
- Un wrapper de captura de toques informa la actividad de presencia.

## Marco del espacio de trabajo

`shell/Workspace.tsx` renderiza cuatro pestañas inferiores desde
`shell/navigation.tsx`: Servidores, Mensajes, Notificaciones, Vos. La pestaña de
servidores queda montada y oculta mientras se muestra otra pestaña, así que su
navegación en vivo y su sala de voz sobreviven. `NavigationContext` expone
`openProfile`, `openDirect` y `openChannel` para la navegación entre funcionalidades.
El marco también aloja el banner de estado, la capa de llamadas, la hoja de perfil y
los hooks de registro de push y de navegación.

La pestaña de servidores usa `shell/PaneDeck.tsx`: un drawer izquierdo (riel de
servidores y lista de canales), el centro (conversación de texto o sala de voz) y un
panel derecho (búsqueda). Ver [diseño](design.md).

La administración del servidor es un modal de pantalla completa con su propia pila de
niveles (`features/admin/ServerAdmin.tsx`).

## Piezas nativas

| Módulo                                         | Propósito                                                                                                |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `platform/webrtc.ts`                           | Medios de `react-native-webrtc` para salas y llamadas; niveles a partir de `getStats` (`webrtcModel.ts`) |
| `platform/voiceVisibility.ts`                  | Módulo Kotlin `DiscordiaVoiceVisibility`; se degrada a no-ops cuando el módulo no está                   |
| `platform/push.ts`                             | Registro del dispositivo y toques en notificaciones, solo cuando `extra.pushNotifications` está definido |
| `platform/googleProof.ts`                      | Inicio de sesión nativo con Google para el nonce emitido por el servidor                                 |
| `platform/attachmentFiles.ts`, `adminFiles.ts` | Selectores y lectura de archivos para adjuntos, íconos, banners y emojis                                 |
| `platform/deletionRecovery.ts`                 | Localizador en SecureStore para las eliminaciones de servidores pendientes                               |
| `platform/haptics.ts`                          | Señales de `expo-haptics`; toda falla se descarta en silencio                                            |
| `platform/cryptoPolyfill.ts`                   | Funciones de `crypto` que espera el paquete compartido                                                   |

Expo Go no puede cargar los módulos nativos; usá un development build o un build de
release. `scripts/build-local-android.mjs`, en la raíz del repositorio, compila el APK
autónomo dentro de `Dockerfile.local`, tanto para el stack local como para el workflow
`Android APK` que lo adjunta a los releases de GitHub. Cada APK incluye un origen
HTTPS del Gateway deployado y un origen HTTP `localhost`, y permite tráfico en texto
plano solo hacia `localhost`. Ambos builds llevan la firma de debug del proyecto
generado; ver [APK de Android](../../../README.md#android-apk) para las variables y
los límites.

## Servicios y tests

Los servicios son singletons de nivel de módulo en `platform/services.ts` en lugar de
un contexto: hay un único Gateway y no existe un modo en memoria en Android. Los
componentes no se renderizan en los tests, así que no hace falta reemplazar nada; la
lógica que necesita un test se extrae a un archivo `*Model.ts` que recibe datos
planos. Ver [convenciones de implementación](implementation-conventions.md).
