> Traducción al español de [`0023-web-camera.md`](0023-web-camera.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0023: La cámara de Web pertenece a la llamada

> **Nota de estado (DIS-395).** La implementación de cliente que describe esta decisión
> se reemplazó cuando se reconstruyeron ambas UI; los archivos y componentes nombrados
> aquí ya no existen. La decisión se conserva como historial. El comportamiento actual
> está en los documentos de [Web](../../apps/web/docs/architecture-es.md) y
> [Android](../../apps/mobile/docs/architecture-es.md).

## Contexto

Los participantes de llamadas en Web necesitan compartir su cámara a través del carril
de cámara reservado del [ADR 0022](0022-independent-video-sources-es.md). La llamada del
espacio de trabajo sobrevive a la navegación, así que la captura de cámara no puede
depender de qué pantalla está montada, y el video no debe interferir con los controles
existentes de reproducción de audio, volumen y silencio de toda la llamada. `ontrack`
puede dispararse antes de que quien responde adopte su carril, y el orden de los streams
no permite distinguir la cámara del carril de pantalla reservado de forma independiente.
Una falla de la cámara no debería terminar una llamada que, por lo demás, funciona.

## Decisión

Se reutiliza el [ADR 0022](0022-independent-video-sources-es.md) y su carril de cámara
reservado. El navegador solicita `{video: true, audio: false}` solo después de una
acción explícita de un usuario admitido. La cámara no depende del silencio del micrófono
ni del permiso `speak`; la admisión al canal sigue siendo la decisión existente de
Servers. No hay nuevo permiso de backend, comando de señalización ni grabación.

`VoiceVideo` es dueño de la captura de cámara, el estado de visualización del peer y los
tracks de cámara recibidos para un `WebVoiceRoom`. La llamada existente del espacio de
trabajo lo conserva durante la navegación. Salir, reemplazar la llamada, el logout o una
falla cierran ese owner. Las vistas de video de la plataforma solo conectan/desconectan
streams; desmontar una vista no detiene la llamada.

Todo elemento de video está silenciado, incluido el video remoto. Los elementos de audio
existentes de toda la llamada son los únicos dueños de los controles de reproducción,
volumen y silencio. La vista previa local se muestra espejada. Apagado, estado inválido,
un track silenciado/terminado o la pérdida del canal de estado quitan la vista de video
por completo, liberando su frame mostrado. Los nombres y los controles de audio se
mantienen.

Se lee el receiver de la cámara a partir de la disposición de MIDs negociada después de
que se completa el SDP: `ontrack` puede llegar antes de que quien responde lo adopte. Se
serializa la publicación por peer además de por fuente, para que la conexión de un
recién llegado no pueda adelantarse a una detención posterior. Se publica la cámara
actual solo cuando el carril de ese peer y el canal de estado confiable están listos.
Una falla de publicación hacia el peer actual detiene la cámara; la falla tardía de un
peer que ya salió no puede detener el resto de la llamada. Los canales de estado
perdidos/sobrecargados detienen la cámara y requieren volver a unirse para el video,
preservando el audio.

## Por qué y consecuencias

Se rechazó la captura en manos de la pantalla porque la navegación interrumpiría la
cámara. Se rechazó reproducir un stream combinado de audio/video porque duplicaría el
audio y esquivaría los controles locales existentes de volumen/silencio. Adivinar el
video por el orden de los streams confundiría la cámara con el carril de pantalla
reservado de forma independiente.

Esto agrega titularidad de medios en el navegador, no otra sesión. El login identifica
la cuenta; el participante temporal identifica su conexión a la llamada. Los errores de
cámara quedan junto a los controles de cámara y no se convierten en fallas de toda la
llamada.

No se agrega ninguna dependencia, variable de entorno ni migración. La conectividad
existente sin STUN/TURN no cambia. El rollback usa la UI de Web anterior solo de audio;
los clientes compatibles deben iniciar una llamada nueva para negociar los carriles de
video.

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro;
la decisión anterior no cambia._ Las opciones siguientes se toman de este ADR o de un
documento enlazado; esta sección solo las reúne.

- **Registrada — captura en manos de la pantalla.** La navegación interrumpiría la
  cámara.
- **Registrada — reproducir un stream combinado de audio/video.** Duplicaría el audio y
  esquivaría los controles locales existentes de volumen y silencio.
- **Registrada — adivinar el video por el orden de los streams.** Confundiría la cámara
  con el carril de pantalla reservado de forma independiente.
- **Registrada — tomar el receiver de la cámara de `ontrack`.** Ese evento puede llegar
  antes de que quien responde adopte el track; el receiver se lee de la disposición de
  MIDs negociada después de que se completa el SDP.
- **Registrada — un nuevo permiso de backend, comando de señalización o grabación.** No
  se agrega ninguno; la admisión al canal sigue siendo la decisión existente de Servers.
- **Registrada — convertir los errores de cámara en fallas de toda la llamada.** Quedan
  junto a los controles de cámara y el audio continúa.
