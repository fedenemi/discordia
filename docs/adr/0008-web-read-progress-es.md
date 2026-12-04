> Traducción al español de [`0008-web-read-progress.md`](0008-web-read-progress.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0008: Progreso de lectura en Web

## Contexto

Notifications guarda hasta dónde leyó cada persona en cada canal, y ese
progreso decide qué badges de no leídos quedan. Web tiene que elegir cuándo los mensajes cuentan
como leídos: abrir un canal o recibir un mensaje en segundo plano no prueba que la
persona lo haya visto, y las secuencias recibidas pueden tener huecos. "Marcar todo como leído" abarca
muchos canales a la vez y puede fallar parcialmente. La visibilidad del navegador es la señal práctica
que tiene Web, y no es una confirmación humana de lectura.

## Decisión

Web propone la última secuencia **contigua** visible dentro de la vista del canal
mientras la pestaña y la ventana están activas. Espera la primera página del historial; un único
evento en vivo aislado no es prueba de que se hayan visto los mensajes anteriores. Notifications
valida el acceso y la secuencia, guarda un progreso que nunca retrocede
y devuelve el progreso efectivo.

“Marcar todo como leído” no envía una secuencia elegida por Web: Notifications captura
la actividad accesible en cada canal. Después de la solicitud, el dueño compartido de la sesión
de no leídos reconcilia los snapshots de cada servidor representado, ya sea que el
comando tenga éxito o falle parcialmente. Una solicitud fallida se muestra y se puede reintentar;
el cliente no limpia los badges de forma optimista ni borra el error del comando.

## Motivo y límite

Abrir un canal o recibir un mensaje en segundo plano no prueba que la persona
lo haya visto. Marcar la secuencia recibida más alta podría ocultar un hueco no visto. La
visibilidad del navegador es una señal práctica, no una confirmación humana de lectura.

Después de una escritura de progreso exitosa basada en visibilidad, Web invalida el
servidor afectado en el dueño compartido de la sesión de no leídos, que obtiene un snapshot
autoritativo nuevo. El feed de notificaciones en vivo no altera la regla de secuencia contigua visible
de arriba. El contrato del feed de DIS-272 y el cliente de App están implementados, pero
los tests automatizados del cliente no prueban la entrega integrada. DIS-273 es dueño de la aceptación
en el stack real de Web y Android y de la medición de latencia de badges del padre.

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro; la decisión
de arriba no cambia._ Las opciones **registradas** ya están rechazadas en este ADR o en un documento
enlazado. Las opciones **comparables** quedan descartadas por las restricciones citadas; el repositorio
no registra que se hayan evaluado cuando se tomó la decisión.

- **Registrada — marcar un canal como leído cuando se abre o cuando llega un mensaje
  en segundo plano.** Ninguna de las dos cosas prueba que la persona haya visto el mensaje.
- **Registrada — marcar la secuencia recibida más alta.** Podría ocultar un hueco no visto; Web
  propone la última secuencia contigua visible, después de la primera página del historial.
- **Registrada — una secuencia elegida por Web para "marcar todo como leído".** Notifications captura
  por sí mismo la actividad accesible en cada canal.
- **Registrada — limpiar los badges de forma optimista.** El cliente no lo hace; el dueño compartido de no leídos
  reconcilia los snapshots ya sea que el comando tenga éxito o falle parcialmente, y una
  solicitud fallida queda visible y se puede reintentar.
- **Comparable — avanzar el progreso de lectura a partir del feed de notificaciones en vivo.** El feed
  no altera la regla de secuencia contigua visible;
  el [ADR 0006](0006-web-unread-indicators-es.md) lo limita a controles de invalidación y
  recuperación.

## Consecuencias

- El progreso solo avanza hasta la última secuencia contigua visible mientras la pestaña y la
  ventana están activas, y solo después de la primera página del historial, así que puede quedar atrasado respecto de
  lo que ya llegó.
- Web propone el progreso; Notifications lo valida, nunca lo hace retroceder y
  devuelve el valor efectivo.
- Los badges nunca se limpian de forma optimista. Un "marcar todo como leído" fallido queda visible y
  se puede reintentar, y el dueño compartido de no leídos reconcilia cada servidor representado.
- Los tests automatizados del cliente no prueban la entrega integrada; DIS-273 es dueño de la
  aceptación en el stack real de Web y Android y de la medición de latencia de badges.
