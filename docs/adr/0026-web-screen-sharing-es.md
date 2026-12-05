> Traducción al español de [`0026-web-screen-sharing.md`](0026-web-screen-sharing.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0026: Compartir pantalla en Web es una fuente independiente de la llamada

> **Nota de estado (DIS-395).** La implementación de cliente que describe esta decisión
> se reemplazó cuando se reconstruyeron ambas UI; los archivos y componentes nombrados
> aquí ya no existen. La decisión se conserva como historial. El comportamiento actual
> está en los documentos de [Web](../../apps/web/docs/architecture-es.md) y
> [Android](../../apps/mobile/docs/architecture-es.md).

## Contexto

Los participantes de llamadas en Web necesitan mostrar su pantalla, posiblemente con la
cámara encendida. El [ADR 0022](0022-independent-video-sources-es.md) ya reserva un carril
de pantalla junto al carril de cámara. El selector del navegador se abre solo por una
acción del usuario, puede cancelarse o denegarse, y tiene su propio control "Dejar de
compartir" que la app debe seguir. Las pantallas compartidas suelen contener texto, que
el recorte y el espejado de la cámara cortarían o invertirían.

## Decisión

Se reutilizan el carril de pantalla y el ciclo de vida de la fuente del [ADR 0022](0022-independent-video-sources-es.md).
Un participante admitido abre explícitamente el selector del navegador con
`getDisplayMedia({ video: true, audio: false })`. El silencio del micrófono y el estado
de la cámara no controlan el compartir. Para cambiar la fuente se detiene y se vuelve a
compartir; no hay captura automática, audio del sistema, grabación ni persistencia.

`VoiceVideo` es dueño de la cámara y de la pantalla de forma independiente para la
llamada del espacio de trabajo. Cada fuente reemplaza solo su sender negociado y publica
su propio estado de encendido/apagado. Los peers nuevos reciben ambas fuentes activas
después de la negociación y de que el canal de estado esté listo. Una falla de una
fuente detiene solo esa fuente; perder su canal de estado compartido detiene ambas
fuentes de video porque los receptores ya no pueden seguir el encendido/apagado. El
audio sigue conectado. No se introduce ninguna oferta nueva ni comando de backend.

El pie de la llamada y ambas barras laterales exponen compartir/detener. La navegación
conserva la captura; salir, cambiar de llamada, el logout o una falla de conexión la
liberan. El “Dejar de compartir” del navegador usa la misma limpieza de la fuente. Un
selector cancelado o denegado deja corriendo el audio/la cámara; un resultado que llega
después de la cancelación o del desmontaje se libera. La app no puede cerrar en nombre
del usuario un selector del navegador ya abierto.

La pantalla tiene un tile separado y silencioso junto a la cámara. Se muestra la imagen
completa sin recortar ni espejar; esas decisiones de presentación de la cámara cortarían
o invertirían el texto compartido. Quitar el tile limpia su frame mostrado sin ser dueño
de la captura.

## Por qué y consecuencias

Se rechazó reemplazar la cámara por la pantalla: los participantes pueden usar ambas. Se
rechazó agregar renegociación: el carril reservado existente ya soporta iniciar/detener
sin colisiones de ofertas. Un flujo de cambio de fuente en el lugar agrega estados de
reemplazo de captura sin un requisito que lo pida; detener/compartir explícitamente
mantiene visible el límite de privacidad.

Esto no crea ninguna sesión de login. Users sigue siendo dueño del login, Servers
autoriza la participación en la sala y el ID de participante temporal identifica al
peer de medios. RabbitMQ retransmite las instrucciones de conexión existentes entre
instancias de Communications; los píxeles de la pantalla y las indicaciones de
visualización viajan por WebRTC.

No se agrega ninguna dependencia, variable de entorno ni migración. Las limitaciones
existentes de STUN/TURN se mantienen. La recepción de pantalla en Android pertenece a la
implementación de esa plataforma; reservar un carril por sí solo no la muestra. Hacer
rollback quita los controles de Web y las vistas de pantalla; los clientes compatibles
necesitan una llamada nueva para negociar la disposición compartida.

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro;
la decisión anterior no cambia._ Las opciones siguientes se toman de este ADR o de un
documento enlazado; esta sección solo las reúne.

- **Registrada — reemplazar la cámara por la pantalla.** Los participantes pueden usar
  ambas.
- **Registrada — renegociación para iniciar o detener el compartir.** El carril
  reservado ya soporta ambas cosas sin colisiones de ofertas.
- **Registrada — un cambio de fuente en el lugar.** Agrega estados de reemplazo de
  captura sin un requisito que lo pida; detener y compartir explícitamente mantiene
  visible el límite de privacidad.
- **Registrada — recortar o espejar el tile de pantalla como el de la cámara.** Cortaría
  o invertiría el texto compartido.
- **Registrada como excluida — audio del sistema, captura automática, grabación o
  persistencia.** El selector se abre con `audio: false` y solo ante una acción
  explícita.
- **Registrada — una oferta nueva o un comando de backend.** No se introduce ninguno.
