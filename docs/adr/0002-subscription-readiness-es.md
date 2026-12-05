> Traducción al español de [`0002-subscription-readiness.md`](0002-subscription-readiness.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0002: Confirmar que el canal está listo después de la recuperación

## Contexto

Un cliente que abre un canal o se reconecta a él combina dos fuentes: una página
de historial por HTTP y eventos en vivo por la conexión WebSocket. Un comando
`subscribe` puede llevar un cursor de secuencia `after` para recuperar los
mensajes perdidos mientras el cliente no estaba (`SubscribeCommand` en
`app/modules/realtime/schemas.py`). El evento `connected` solo confirma el
handshake del WebSocket, así que el cliente no tiene ninguna señal que le
indique cuándo la entrega del canal y la recuperación están realmente activas.

## Decisión

`connected` confirma solo el handshake del WebSocket. Después de un `subscribe`
exitoso, Communications autoriza el canal, vincula la entrega en vivo, reproduce
cualquier hueco de MongoDB solicitado y libera los eventos en buffer. Recién
entonces envía `subscribed` con el ID del canal. Las suscripciones rechazadas
envían un error y nunca envían `subscribed`.

## Por qué

Los clientes necesitan un límite claro antes de leer su primera página de
historial por HTTP. Sin él, un mensaje podría guardarse después de leída la
página pero antes de que la suscripción al canal quedara activa. Esperar
`subscribed` cierra ese hueco; los mensajes reproducidos y en vivo todavía
pueden superponerse con la página, así que los clientes deduplican.

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro; la decisión de arriba no cambia._

**Registrada** marca una opción que este registro o un documento vinculado ya
rechaza; el motivo se toma de ahí. **Comparable** marca una opción técnicamente
comparable descartada por la restricción citada; el repositorio no registra que
se haya evaluado cuando se tomó la decisión.

- **Registrada — tratar `connected` como indicador de que el canal está
  listo.** `connected` confirma solo el handshake del WebSocket. Un mensaje
  guardado después de que el cliente leyó su página de historial pero antes de
  que la suscripción quedara activa se perdería ("Por qué").
- **Comparable — un límite exactly-once sin superposición entre la página de
  historial, la reproducción y la entrega en vivo.** El registro acepta la
  superposición y hace que los clientes dedupliquen. Los
  [estándares de ingeniería](../../../discordia-infra/docs/engineering-standards.md#contracts-and-reliability)
  indican a los consumers que nunca asuman entrega exactly-once de una cola, una
  red o un cliente.
- **Comparable — que el cliente consulte periódicamente el historial por HTTP
  en lugar de una señal de que el canal está listo.**
  [ADR 0004](0004-authorized-voice-observers-es.md) rechaza el polling para la
  presencia de voz porque agrega solicitudes repetidas sin reparar el orden; el
  mismo hueco entre dos lecturas seguiría existiendo acá.

## Consecuencias

- Los clientes esperan `subscribed` con el ID del canal, no `connected`, antes
  de leer su primera página de historial por HTTP.
- Una suscripción rechazada devuelve un error y nunca `subscribed`, así que un
  cliente nunca trata como listo un canal no autorizado.
- `subscribed` se envía solo después de reproducir el hueco de MongoDB
  solicitado y de liberar los eventos en buffer, así que el estado "listo"
  espera a esa recuperación.
- Los mensajes reproducidos y en vivo pueden superponerse con la página de
  historial; la entrega no es exactly-once y los clientes deben deduplicar.
