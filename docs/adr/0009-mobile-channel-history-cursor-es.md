> Traducción al español de [`0009-mobile-channel-history-cursor.md`](0009-mobile-channel-history-cursor.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0009: Mobile retoma desde el historial contiguo del canal

## Contexto

Mobile muestra el historial autorizado del canal leído por HTTP a través de Gateway junto con
los mensajes en vivo de una suscripción WebSocket nativa. Después de una desconexión retoma
con `subscribe.after`, así que necesita una secuencia que no pueda saltear un mensaje aun cuando
las secuencias recibidas tengan un hueco. El historial, el replay y los eventos en vivo se superponen, y
las páginas más antiguas se cargan por separado de la página reciente. Communications informa la
readiness del socket (`connected`) antes de terminar de admitir una suscripción a un canal
(`subscribed`).

## Decisión

Mobile lee el historial autorizado del canal por HTTP a través de Gateway y usa el estado de
historial compartido. La primera página reciente establece el ancla de recuperación. En un
reintento, Mobile envía la última secuencia que tiene sin huecos desde esa ancla en
el comando `subscribe.after` del WebSocket nativo. Las páginas más antiguas no mueven el
ancla. El historial, el replay y los eventos en vivo se combinan por identidad persistida y aparecen
en orden de secuencia.

Por ejemplo, ver 10, 11 y 13 implica reintentar después de 11 para que 12 todavía pueda
llegar. Reintentar después de la secuencia visible más alta, 13, lo perdería. Si la
primera carga del historial falla, Mobile no tiene ancla y reintenta la carga inicial.

## Consecuencias

El replay puede repetir mensajes que ya están en pantalla; Mobile los deduplica. El
adaptador nativo usa el access token actual en memoria tanto para HTTP como para el
handshake del WebSocket, y los tests cubren los contratos del cliente.

Communications envía `connected` para la readiness del socket antes de
terminar una suscripción a un canal. Mobile espera `subscribed`,
que Communications envía después de la admisión y la recuperación, antes de leer el historial
inicial. Por eso la suscripción en vivo cubre los mensajes confirmados después de la
página HTTP. La verificación en un Android físico y en vivo con múltiples instancias sigue pendiente.

## Recuperación de mutaciones

Las ediciones de mensajes conservan su secuencia de creación original. Después de cada nueva
admisión al canal, Shared refresca el historial HTTP hasta el mensaje representado más antiguo,
incluidas las páginas cargadas antes de la desconexión. Los resultados se combinan por ID de mensaje y
revisión más alta, conservando los eventos en vivo más nuevos. La cancelación y la readiness del refresco
están atadas a la conexión actual; un fallo no puede desbloquear una edición incierta.
Los tombstones de eliminación recibidos quedan en el seguimiento interno del cursor sin renderizar
el contenido eliminado. Ver la [guía de edición de mensajes](../message-editing.md).

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro; la decisión
de arriba no cambia._ Las opciones **registradas** ya están rechazadas en este ADR o en un documento
enlazado. Las opciones **comparables** quedan descartadas por las restricciones citadas; el repositorio
no registra que se hayan evaluado cuando se tomó la decisión.

- **Registrada — reintentar después de la secuencia visible más alta.** El ejemplo de arriba muestra
  la pérdida: después de ver 10, 11 y 13, reintentar después de 13 nunca entrega 12.
- **Registrada — mover el ancla cuando se cargan páginas más antiguas.** Las páginas más antiguas no la mueven;
  el tramo contiguo se mide desde la primera página reciente.
- **Registrada — leer el historial inicial en `connected`.** Mobile espera `subscribed`,
  enviado después de la admisión y la recuperación, así que la suscripción en vivo cubre los mensajes confirmados
  después de la página HTTP.
- **Registrada — retomar sin ancla cuando falla la primera carga.** En su lugar, Mobile reintenta
  la carga inicial.
- **Comparable — un estado de historial solo para Mobile.** Mobile usa el estado de historial compartido,
  la misma combinación por identidad persistida y secuencia que
  el [ADR 0007](0007-web-channel-history-and-reconnect-es.md) registra para Web.
