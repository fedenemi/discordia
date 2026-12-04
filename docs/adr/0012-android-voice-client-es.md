> Traducción al español de [`0012-android-voice-client.md`](0012-android-voice-client.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0012: La voz en Android usa un intento WebRTC nativo en primer plano

> **Nota de estado (DIS-395).** La implementación del cliente que describe esta decisión
> se reemplazó cuando se reconstruyeron ambas UIs; los archivos y componentes nombrados acá ya
> no existen. La decisión se conserva como historia. El comportamiento actual está en los documentos de
> [Web](../../apps/web/docs/architecture-es.md) y de
> [Android](../../apps/mobile/docs/architecture-es.md).

La excepción de compartir pantalla del [ADR 0027](0027-android-screen-sharing-es.md)
reemplaza la política de solo primer plano de abajo mientras haya una presentación activa.

## Contexto

Android necesita las llamadas de voz que Web ya ofrece
([ADR 0011](0011-web-voice-client-es.md)), pero las APIs de medios del navegador no están disponibles en
React Native y Expo Go no incluye un módulo WebRTC nativo. El cliente nativo
comparte el parser de eventos de voz y el límite de sesión de Shared, que serializan las
operaciones de sesión para proteger el refresh token de un solo uso. Android puede pausar una
activity todavía visible por un diálogo de permisos, así que AppState de React Native por sí solo
no puede distinguir ese diálogo de salir de la app. Las llamadas que siguen en
segundo plano requerirían un diseño explícito de servicio, ciclo de vida y notificación.

## Decisión

Usar `react-native-webrtc` con su plugin de configuración de Expo y un build de desarrollo.
Expo Go no incluye este módulo nativo. Pedir el permiso de micrófono de Android
solo después de una unión explícita y de una admisión con capacidad de hablar. Declarar el permiso de cámara
en el build nativo, pero pedirlo solo después de que un participante admitido habilite explícitamente
la cámara; unirse y escuchar nunca lo piden.
Importar el módulo nativo al momento de unirse, para que la voz no disponible no impida que se carguen otras
pantallas.

Reutilizar el parser de eventos de voz de Shared y el límite de sesión de Mobile. El `/ws` nativo envía
el access token en memoria en el header bearer, refrescándolo antes de un nuevo handshake
cuando hace falta. Shared ya serializa las operaciones de sesión para proteger el refresh
token de un solo uso. `connected` es readiness del transporte; `voice_joined` es admisión a la sala.
Servers sigue siendo autoritativo para `connect_voice` y `speak`. La admisión de solo escucha
no pide permiso de micrófono ni captura; el retiro de la capacidad
detiene la captura y la restauración requiere reactivar el micrófono explícitamente.

Igualar la asignación de quién hace la oferta basada en participantes de Web, la cola de ICE temprano, la
deduplicación de señales e `iceServers: []`. WebRTC nativo reproduce el audio recibido sin
un elemento de audio; los contenedores `RTCView` de solo video muestran las pistas de cámara; no se agrega ningún proveedor ni credencial a la configuración pública del build.

## Motivo y consecuencias

Las APIs de medios del navegador no están disponibles en React Native. Mantener la integración con el dispositivo en
Mobile evita importar dependencias nativas en Shared o Web. El módulo nativo
agrega un requisito de compilación; el export del bundle de Expo no puede establecer compatibilidad con el APK.

La voz dura solo mientras su ruta tiene el foco y su activity de Android está visible. Las llamadas en segundo plano
requerirían un diseño explícito de servicio, ciclo de vida y notificación. Para este alcance,
pasar a segundo plano, la navegación, el cierre del socket, la admisión retirada y los pares fallidos cierran
las conexiones WebRTC y detienen/liberan la captura de micrófono y cámara. Volver requiere una
unión explícita. Un socket por sí solo no puede terminar el audio ya establecido entre pares.

Las [solicitudes de permisos](https://developer.android.com/reference/android/app/Activity) de Android
pueden pausar una activity todavía visible. Por eso [AppState de React Native](https://reactnative.dev/docs/appstate)
por sí solo no puede distinguir ese diálogo de salir de la app.
Un pequeño módulo local de Expo verifica la visibilidad de la ventana nativa y emite en
`onStop`/destrucción. Un diálogo de permiso de cámara conserva el audio; el botón Inicio, el bloqueo
o un cambio real de app igual cierran la llamada, incluida una captura pendiente.
Los APKs viejos sin el módulo conservan el apagado conservador por AppState. Volvé a compilar el
APK para entregar este hook nativo; no se agrega ningún servicio en segundo plano ni reanudación automática.

Cada reintento reemplaza el intento. El trabajo pendiente de permiso, captura, refresco o SDP
verifica si el intento anterior sigue siendo dueño de sus recursos antes de continuar. Una captura
tardía se libera, y la señalización anterior nunca se envía por el socket nuevo.

La cámara sigue el [ADR 0022](0022-independent-video-sources-es.md): reemplazar solo su
sender negociado, y mantener independientes el silencio del micrófono y `speak`. Un oyente
admitido puede compartir la cámara explícitamente sin pedir permiso de micrófono.
La denegación del permiso, la captura terminada, el reemplazo fallido o la pérdida del canal de estado
de video detienen el video y conservan el audio. El cierre del canal nativo es asíncrono,
así que hay que retirar su usabilidad de inmediato en lugar de esperar un evento de cierre.

Usar contenedores nativos de solo video para la vista previa y los mosaicos remotos. Quitar las vistas al apagar,
con pistas silenciadas/terminadas o al salir, para descartar frames congelados. Liberar los contenedores
de vistas remotas con `release(false)` porque los receptores son dueños de esas pistas; la liberación
por defecto destruiría una pista necesaria cuando se reanuda el video. En cambio, detener y liberar la captura
local. Las escrituras de cámara y de pares reutilizan el ciclo de vida de Shared, con escrituras serializadas
en los senders nativos para los pares recién negociados. Adoptar los carriles de video entrantes antes de
crear una respuesta, pero adjuntar una cámara activa solo después de aplicar esa respuesta;
los senders nativos no tienen una dirección de envío negociada hasta entonces. Los controles de pantalla
siguen separados.

El protocolo compartido/backend no cambia. Revertir el soporte de cámara restaura
las llamadas solo de audio sin una migración de datos. No se requiere ningún servicio en segundo plano, variable
de entorno nueva ni cambio en el backend. Un build de APK arm64 para pruebas locales pasó
dentro del contenedor descartable de Android; la aceptación audible Android–Android / Web–Android
sigue pendiente. Los marcadores ICE vacíos se ignoran como en el módulo
nativo; las redes restrictivas pueden requerir más adelante una configuración STUN/TURN aprobada.

Ver el [protocolo de salas](../../../discordia-communications/docs/voice-protocol.md),
la [decisión de Web](0011-web-voice-client-es.md) y
la [integración con el backend de Android](../../apps/mobile/docs/backend-integration.md#voice-and-calls).

La salida explícita y la cancelación de una unión pendiente usan el ciclo de vida del
[ADR 0014](0014-explicit-voice-departure-es.md), incluido el apagado local inmediato
y la distinción entre la confirmación local y la convergencia del roster remoto.

La admisión de solo escucha no abre ningún permiso de grabación ni captura. El [contrato canónico](../../../discordia-infra/docs/contracts/voice-listening-v1.md) define las actualizaciones de capacidad, el fencing de capturas tardías y la restauración.

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro; la decisión
de arriba no cambia._ Las opciones de abajo se toman de este ADR o de un documento enlazado; esta
sección solo las reúne.

- **Registrada — ejecutar la voz en Expo Go.** Expo Go no incluye el módulo WebRTC
  nativo; se requiere un build de desarrollo.
- **Registrada — las APIs de medios del navegador que usa Web.** No están disponibles en React
  Native.
- **Registrada — la integración con el dispositivo en Shared.** Importaría dependencias nativas en
  Shared o Web; Mobile es dueño de ella y reutiliza el parser de eventos y el límite de sesión de Shared.
- **Registrada — llamadas que siguen en segundo plano.** Requerirían un diseño explícito de
  servicio, ciclo de vida y notificación, fuera de este alcance.
  El [ADR 0027](0027-android-screen-sharing-es.md) agrega después la excepción de compartir pantalla.
- **Registrada — solo AppState de React Native para detectar la salida de la app.** Un diálogo de
  permisos pausa una activity todavía visible, cosa que AppState no puede distinguir; un pequeño
  módulo local de Expo verifica la visibilidad de la ventana nativa.
- **Registrada — importar el módulo nativo al arrancar.** Se importa al momento de unirse para
  que la voz no disponible no impida que se carguen otras pantallas.
- **Registrada — la liberación por defecto de los contenedores de vistas remotas.** Destruiría una pista
  necesaria cuando se reanuda el video; los receptores son dueños de esas pistas, de ahí `release(false)`.
- **Registrada — un proveedor o credencial STUN/TURN en la configuración pública del build.**
  Este registro no agrega ninguno. El código actual cambió este punto desde entonces:
  `apps/mobile/src/platform/webrtcModel.ts` usa el STUN público compartido por defecto, salvo que
  el build defina `EXPO_PUBLIC_ICE_SERVERS`.
