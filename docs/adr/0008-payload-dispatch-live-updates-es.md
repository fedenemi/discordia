> Traducción al español de [`0008-payload-dispatch-live-updates.md`](0008-payload-dispatch-live-updates.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0008: Despacho de payloads para actualizaciones en vivo

- Estado: aceptada
- Fecha: 2026-11-16
- Issue: DIS-386 (padre DIS-385)

## Contexto

Los usuarios esperan que lo que les concierne cambie en pantalla en el momento en que pasa. Discordia
lograba eso solo para el chat, las llamadas, la voz y la presencia. Todo lo demás dependía de
sustitutos del polling: relecturas al enfocar la ventana, al cambiar la visibilidad, al volver al primer plano y
al enfocar una ruta; controles de actualización manual en la mayoría de las pantallas; un polling del estado
de la plataforma cada 30 segundos ([ADR 0007](0007-platform-status-ownership-and-polling-es.md)); y
reverificaciones temporizadas dentro de Communications para el permiso de voz, la presencia y la visibilidad
de no leídos. Unos veinte recursos no tenían ningún push.

El push que sí existía para la navegación, la configuración y los no leídos
([ADR 0006](0006-live-unread-notifications-es.md),
[navegación v1](../contracts/server-navigation-v1.md)) envía una pista sin contenido
y el cliente vuelve a leer por HTTP. Eso mantiene la autorización trivialmente en el
dueño, pero cuesta un protocolo, un socket y una máquina de estados de recuperación por
funcionalidad, y cada cambio sigue costando una lectura por cliente conectado.

## Decisión

Entregar los cambios como **eventos de despacho que transportan payload sobre un único socket de sesión**,
el modelo que usa el gateway de Discord. El servicio dueño arma el payload para el cliente
y nombra la audiencia en la transacción de la mutación; Communications lo retransmite
por la ruta `/ws` existente del Gateway a los sockets de esa audiencia; el cliente
parchea su estado local sin una lectura HTTP. El contrato del protocolo es
[realtime gateway v1](../contracts/realtime-gateway-v1.md).

Decisiones de soporte:

- **El dueño arma el payload; Communications es un relay genérico.** El
  payload es opaco para Communications, así que ninguna regla de dominio ni forma de datos sale de su
  dueño, y un evento nuevo no necesita cambios en Communications.
- **La audiencia se resuelve en el momento de la entrega.** La membresía sale de un registro
  local; las audiencias de permisos y de canales las decide Servers para los
  miembros conectados localmente, en una llamada agrupada por evento, y ante una falla se cierra hacia un
  resync sin contenido.
- **Sin resume y sin buffer de replay.** Toda ruptura (cola perdida, escritura fallida,
  evento envenenado, regresión de secuencia, cliente offline) termina en reconexión, ready y
  una relectura HTTP de lo que está montado. HTTP sigue siendo la primera carga y la reparación;
  nunca lo dispara un reloj, el foco ni un botón.
- **Un socket de sesión nuevo; los protocolos de payload existentes conservan sus sockets.**
  Los mensajes de canal, los mensajes directos, las llamadas y la voz ya transportan payloads y
  tienen sus propias reglas de confirmación. Solo ganan reconexión automática.
- **Los eventos en vivo viajan por el exchange existente `discordia.events`** sobre una cola
  exclusiva por proceso de Communications, separada de la cola de revocación durable.

## Alternativas consideradas

- **Mantener las pistas y releer automáticamente.** Es el cambio más chico, sin autorización
  de payloads, y además eliminaría los botones. Se rechazó porque la
  decisión de producto es el modelo de Discord: ninguna lectura por cambio por cliente, un
  protocolo en lugar de uno por funcionalidad, y actualizaciones que no dependen de que una
  segunda solicitud tenga éxito.
- **Resume con un buffer de replay por sesión (el `RESUME` de Discord).** Evita la
  relectura después de una desconexión corta. Necesita un buffer compartido por los dos
  procesos de Communications o reconexiones sticky, reglas de retención y una
  secuencia contigua por destinatario. Releer la pantalla montada es acotado y
  ya existe, así que el buffer no se justifica para este proyecto.
- **Fan-out por destinatario en el dueño.** Servers publicaría un evento por cada
  usuario autorizado. Mantiene toda la autorización en un solo lugar, pero multiplica
  las filas del outbox por el tamaño de la membresía y obliga al dueño a seguir quién está conectado.
- **Un exchange dedicado, como hizo unread v1.** Acá el aislamiento se obtiene con una
  cola exclusiva separada y bindings exactos; un cuarto exchange agrega permisos
  del broker sin eliminar ningún modo de falla.
- **Communications enriquece las pistas llamando al dueño.** Recrea una cadena sincrónica
  conversadora y saca la forma de la respuesta fuera del dueño.
- **Consolidar todos los protocolos en un único socket.** Reescribiría cuatro protocolos
  que funcionan, cuyos frames de error no tienen IDs de correlación, sin ninguna ganancia visible.

## Consecuencias

- Este ADR reemplaza la elección de entrega *pista más relectura HTTP* del ADR 0006
  y de navegación v1, y la elección de *polling* del ADR 0007 (estado de la plataforma).
  Sus decisiones de ownership se mantienen. Cada una sigue vigente hasta que se publique el issue que
  la reemplaza (DIS-388 navegación y configuración, DIS-391 no leídos y
  estado de la plataforma).
- Un miembro cuyo permiso acaba de ser revocado puede recibir un payload
  administrativo si la revocación se commitea después de la verificación de audiencia de un evento
  que ya está en vuelo. La ventana es una latencia de outbox; los eventos propios de la revocación
  luego corrigen al cliente. Los datos que no pueden tolerar esta ventana no deben
  enviarse como payload y usan, en cambio, un evento de resync.
- Los nombres de eventos y las formas de los payloads pasan a ser un contrato público entre siete
  repositorios. Los payloads reutilizan la representación HTTP del dueño; los dueños y los
  clientes comparten fixtures; los cambios requieren una nueva versión del evento.
- Se agrega a Servers un `live_seq` por servidor. No es contiguo por cliente
  y no es un lease de autorización.
- Los clientes tienen más lógica de estado (un handler de parche por evento) y pierden todos los
  controles de actualización y las lecturas disparadas por el foco.
- Una caída del broker demora los eventos y cierra los sockets de sesión; los clientes muestran
  "Reconectando…" y convergen cuando vuelve. El HTTP autoritativo y la admisión a canales
  siguen aplicando el acceso actual en todo momento.
- El push del sistema operativo para dispositivos en segundo plano no se ve afectado y sigue
  definido por [push notifications v1](../contracts/push-notifications-v1.md).

## Verificación

DIS-386 cambia solo documentación. El fan-out entre dos procesos, la pérdida de colas, la denegación
de audiencia, la regresión de secuencia, la convergencia al reconectar, el comportamiento de Web y Android y
la ausencia de controles de actualización son evidencia que deben DIS-387 a DIS-394, según se enumera
en el contrato. Este ADR no afirma que esos comportamientos estén implementados.
