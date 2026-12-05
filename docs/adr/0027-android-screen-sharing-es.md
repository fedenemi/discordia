> Traducción al español de [`0027-android-screen-sharing.md`](0027-android-screen-sharing.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0027: Compartir en Android mantiene temporalmente vivo el audio de la llamada

> **Nota de estado (DIS-395).** La implementación de cliente que describe esta decisión
> se reemplazó cuando se reconstruyeron ambas UI; los archivos y componentes nombrados
> aquí ya no existen. La decisión se conserva como historial. El comportamiento actual
> está en los documentos de [Web](../../apps/web/docs/architecture-es.md) y
> [Android](../../apps/mobile/docs/architecture-es.md).

## Contexto

Los participantes de Android necesitan compartir su pantalla, pero el
[ADR 0012](0012-android-voice-client-es.md) termina una llamada cada vez que la app queda
oculta, y abrir la app que alguien quiere mostrar oculta Discordia. Android requiere
consentimiento y un servicio en primer plano para la captura de pantalla, y las nuevas
declaraciones nativas de permisos y servicios requieren recompilar el APK. Mantener la
cámara funcionando mientras Discordia está oculta implicaría una captura de cámara no
vista. La captura de una sola app de Android usa una tarea separada de selección de app
que puede cambiar la visibilidad de la llamada mientras el consentimiento está
pendiente.

## Decisión

Se reutilizan los carriles de cámara/pantalla del [ADR 0022](0022-independent-video-sources-es.md).
Android captura explícitamente la pantalla completa a través de la API `getDisplayMedia`
de WebRTC instalada. Android pide consentimiento cada vez. No hay audio del sistema,
grabación, reinicio automático ni consentimiento guardado. Para iniciar una presentación
nueva se detiene y se vuelve a compartir. La cámara y la pantalla tienen senders y tiles
separados.

Mientras una pantalla se comparte activamente, cambiar de app mantiene vivos la pantalla
y el audio de la llamada y detiene la cámara. La cámara necesita una acción explícita
para reiniciarse. Un selector pendiente no otorga esta excepción. Las llamadas
ordinarias siguen terminando cuando quedan ocultas. El bloqueo, la destrucción de la
actividad, la salida de la ruta, el logout, la pérdida de la admisión o la desconexión
cierran todo el intento. Detener la pantalla mientras está visible mantiene el audio;
detenerla mientras está oculta termina la llamada porque la excepción terminó.

Android requiere un servicio en primer plano para la captura. Se habilitan el servicio
MediaProjection de WebRTC instalado y su notificación. Un pequeño servicio nativo
mantiene disponibles la reproducción y, solo cuando ya está permitido, el acceso al
micrófono mientras se presenta. La titularidad separada evita parchear el servicio de
captura de WebRTC. Se inicia mientras Discordia está visible, se libera ante la
cancelación o el desmontaje, y nunca se reinicia automáticamente. Cada captura tiene un
ID de owner, así que una limpieza tardía no puede detener el servicio de audio de otra
llamada.

## Por qué y consecuencias

Mantener la política anterior de segundo plano desconectaría apenas alguien abre lo que
quiere mostrar. Mantener cada llamada en segundo plano ampliaría esta funcionalidad
innecesariamente. La cámara se detiene cuando queda oculta para evitar una captura de
cámara no vista.

La captura de la pantalla completa evita que la tarea separada de selección de app de
Android cambie la visibilidad de la llamada mientras el consentimiento está pendiente.
La captura de una sola app no está soportada en esta versión; el consentimiento de
Android hace explícito el alcance de pantalla completa. Las declaraciones nativas de
permisos y servicios requieren recompilar y reinstalar el APK. Los binarios viejos
pueden recibir tracks de pantalla, pero no pueden empezar a compartir.

No se agrega ningún paquete, comando de backend, variable de entorno ni migración nueva.
Las sesiones de login y la admisión a la voz no cambian; los medios siguen siendo peer
to peer. Esta es una excepción de compartir pantalla al [ADR 0012](0012-android-voice-client-es.md).
Ver [MediaProjection](https://developer.android.com/media/grow/media-projection)
y los [requisitos de servicios en primer plano](https://developer.android.com/develop/background-work/services/fgs/service-types)
de Android.

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro;
la decisión anterior no cambia._ Las opciones siguientes se toman de este ADR o de un
documento enlazado; esta sección solo las reúne.

- **Registrada — mantener la política de solo primer plano mientras se presenta.** La
  llamada se desconectaría apenas alguien abre lo que quiere mostrar.
- **Registrada — mantener cada llamada viva en segundo plano.** Ampliaría esta
  funcionalidad innecesariamente; las llamadas ordinarias siguen terminando cuando
  quedan ocultas.
- **Registrada — dejar la cámara capturando mientras está oculta.** Se detiene para
  evitar una captura de cámara no vista y necesita una acción explícita para reiniciarse.
- **Registrada — captura de una sola app.** No está soportada en esta versión; la
  captura de la pantalla completa evita que la tarea separada de selección de app de
  Android cambie la visibilidad de la llamada mientras el consentimiento está pendiente.
- **Registrada — parchear el servicio de captura de WebRTC para mantener el audio.** Un
  pequeño servicio nativo con titularidad separada lo evita.
- **Registrada — consentimiento guardado o reinicio automático.** Android pide
  consentimiento cada vez, y el servicio nunca se reinicia automáticamente.
