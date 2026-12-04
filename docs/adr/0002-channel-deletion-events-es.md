> Traducción al español de [`0002-channel-deletion-events.md`](0002-channel-deletion-events.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# 0002: Entregar la eliminación de canales desde el outbox de Servers

## Contexto

Servers es dueño de los canales, pero eliminar uno también deja datos que pertenecen a
Communications y a Notifications en sus propias bases de datos. El acceso al canal
eliminado tiene que terminar apenas se autoriza la eliminación, incluso cuando alguno de
esos servicios está caído. La limpieza remota igual tiene que ocurrir en algún momento, y
Servers necesita una prueba de que cada dueño la terminó. Varios procesos de Servers pueden
compartir el mismo estado de PostgreSQL, así que el trabajo posterior no puede suponer un único
proceso.

## Decisión

Servers commitea la barrera del canal, el tombstone y la fila de outbox `servers.channel_deleted.v1`
en una sola transacción de PostgreSQL. Un worker en segundo plano toma el lock de una fila pendiente,
publica su ID de evento estable en RabbitMQ con un mensaje persistente y confirmación del
publisher, y después marca la fila como publicada. El formato de transmisión usa timestamps UTC con `Z`,
que exige el contrato de Notifications. Los intentos fallidos quedan pendientes para reintento.

Communications y Notifications eliminan solo sus propios datos y publican acuses
versionados por separado. Servers consume ambos en una única cola de trabajo durable. Registra
cada receipt solo cuando el servidor, el canal y el ID del evento de eliminación original
coinciden con su fila de outbox commiteada. El tombstone que se conserva está completo solo después de
ambos receipts.

## Por qué

Eliminar los datos remotos dentro del request HTTP haría que una eliminación autorizada esperara
a dos bases de datos y fallara a mitad de camino si alguno de los servicios está caído. La barrera local
quita el acceso de inmediato; RabbitMQ lleva el trabajo posterior a cada dueño. Una única
cola de receipts de Servers permite que varios procesos de Servers compartan el mismo estado de PostgreSQL
sin que cada uno procese todos los receipts.

## Consecuencias

- Una confirmación del broker prueba el ruteo, no la eliminación remota. Los dos receipts
  prueban que los dueños, por separado, terminaron.
- Una caída entre la confirmación del broker y la actualización del outbox puede reenviar el mismo
  evento. Los consumers y el registro de receipts tienen que seguir siendo idempotentes.
- En local, Compose arranca los consumers antes que Servers, así que ambas colas durables quedan
  vinculadas antes de que el productor pueda publicar. La topología de producción sigue siendo una
  decisión de deploy aparte.
- Sin configuración de RabbitMQ, Servers conserva el trabajo aceptado en su outbox;
  ejecutar la limpieza completa requiere el broker y ambos consumers.

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro; la decisión anterior no cambia._

**Registrada** marca una opción que este registro o un documento enlazado ya rechaza;
el motivo se toma de ahí. **Comparable** marca una opción técnicamente comparable
descartada por la restricción citada; el repositorio no registra que se haya
evaluado cuando se tomó la decisión.

- **Registrada — eliminar los datos de Communications y Notifications dentro del
  request HTTP.** Una eliminación autorizada esperaría a otras dos bases de datos y
  fallaría a mitad de camino si alguno de los servicios está caído ("Por qué"). La barrera local quita el acceso
  de inmediato y RabbitMQ lleva el trabajo posterior a cada dueño.
- **Registrada — una cola de receipts por cada proceso de Servers.** Una única cola de trabajo
  durable permite que varios procesos de Servers compartan el mismo estado de PostgreSQL sin que
  cada uno procese todos los receipts ("Por qué").
- **Registrada — tratar la confirmación del publisher del broker como finalización.** Una
  confirmación prueba el ruteo, no la eliminación remota; el tombstone está completo
  solo después de los receipts de ambos dueños ("Consecuencias").
- **Comparable — publicar en RabbitMQ directamente desde el request, sin una
  fila de outbox.** El
  [registro del canje](0003-invitation-redemption.md#why-these-choices) rechaza una
  dependencia sincrónica del broker para el mismo tipo de escritura: una caída podría
  rechazar trabajo válido, o un evento podría confirmarse antes de que la transacción
  de la base de datos haga commit. Los
  [estándares de ingeniería](../../../discordia-infra/docs/engineering-standards.md#data-and-configuration)
  también exigen un orden definido entre el commit y la publicación para que los reintentos
  no puedan perder ni duplicar trabajo en silencio.
- **Comparable — que Servers elimine las filas en las bases de datos de los otros servicios.**
  Los
  [estándares de ingeniería](../../../discordia-infra/docs/engineering-standards.md#services-and-boundaries)
  prohíben que un servicio consulte la base de datos de otro, y la decisión anterior hace que
  cada dueño elimine solo sus propios datos.
