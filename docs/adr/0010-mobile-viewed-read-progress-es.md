> Traducción al español de [`0010-mobile-viewed-read-progress.md`](0010-mobile-viewed-read-progress.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0010: Mobile avanza el progreso de lectura a partir de los mensajes visibles

## Contexto

Notifications guarda el progreso de lectura por canal, y Mobile tiene que decidir qué secuencia proponer para la conversación activa. Recibir un evento de WebSocket o cargar el historial no significa que una persona haya visto un mensaje, y un evento posterior puede llegar antes que una secuencia anterior. Web detecta la visibilidad con un observador del DOM que las pantallas nativas no pueden reutilizar. Las escrituras de progreso y el marcado de todo como leído pueden fallar, y el cliente no tiene que adivinar el estado de no leído resultante.

## Decisión

Mobile propone la secuencia de mensaje más alta efectivamente visible en el viewport de la conversación activa, con un tope dado por la secuencia ininterrumpida de la página reciente del historial. Envía esa secuencia a través del adaptador compartido de Gateway. Notifications valida el acceso y guarda el progreso efectivo. Una escritura fallida queda visible con un reintento manual; una escritura exitosa invalida ese servidor en el dueño compartido de la sesión de no leídos, que obtiene un snapshot autoritativo nuevo. Marcar todo como leído usa el comando del servidor y reconcilia cada servidor representado aunque la solicitud falle.

## Por qué

Recibir un evento de WebSocket o cargar el historial no significa que una persona lo haya visto. Un evento posterior puede llegar antes que una secuencia anterior, así que marcar el número recibido más alto limpiaría actividad que el cliente no recuperó. Los eventos nativos de layout y de scroll le dan a Mobile su propio límite de observación; el observador del DOM de Web no se puede reutilizar. Notifications sigue siendo la única autoridad sobre el estado de lectura, incluidas las llegadas concurrentes y las actualizaciones parciales de marcar todo como leído.

## Consecuencias

El progreso de lectura puede quedar atrasado hasta que haya un evento de layout o de scroll y una solicitud exitosa. Mobile en segundo plano no propone progreso nuevo; su feed de no leídos separado se suspende mientras está en segundo plano y se vuelve a suscribir con una línea base nueva al pasar a primer plano. El cliente no reintenta en silencio las escrituras fallidas ni supone que todos los indicadores desaparecieron después de marcar todo como leído. La verificación en un Android físico sigue siendo necesaria para el comportamiento del viewport y para la aceptación de la entrega integrada de no leídos de DIS-273.

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro; la decisión
de arriba no cambia._ Las opciones de abajo se toman de este ADR o de un documento enlazado; esta
sección solo las reúne.

- **Registrada — marcar los mensajes como leídos cuando llega un evento de WebSocket o se carga el historial.**
  Ninguna de las dos cosas significa que una persona los haya visto.
- **Registrada — marcar el número recibido más alto.** Un evento posterior puede llegar antes que una
  secuencia anterior, así que limpiaría actividad que el cliente no recuperó.
- **Registrada — reutilizar el observador del DOM de Web.** No se puede reutilizar; los eventos nativos de layout y
  de scroll le dan a Mobile su propio límite de observación.
- **Registrada — reintentar en silencio las escrituras fallidas, o suponer que todos los indicadores desaparecieron
  después de marcar todo como leído.** Notifications sigue siendo la única autoridad sobre el estado de lectura; una escritura
  fallida queda visible con un reintento manual y marcar todo como leído reconcilia cada servidor
  representado.
- **Registrada — proponer progreso mientras está en segundo plano.** Mobile en segundo plano no propone
  ninguno; su feed de no leídos se suspende y se vuelve a suscribir con una línea base nueva al pasar a primer plano.
