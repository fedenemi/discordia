> Traducción al español de [`0013-cross-service-consistency.md`](0013-cross-service-consistency.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0013: Consistencia para flujos que tocan varios servicios

- Estado: aceptada
- Fecha: 2026-12-04
- Registrada a posteriori: los mecanismos de abajo se construyeron issue por issue y están
  descriptos en registros a nivel de servicio. Este registro enuncia la estrategia común tal como la
  implementa el código fuente. No describe una discusión mantenida en ese momento.

## Contexto

La materia exige que un flujo que toca varios servicios no pueda dejar pasos anteriores
inconsistentes cuando falla uno posterior, que las operaciones cuya duplicación causa daño sean
idempotentes, que los servicios distingan las fallas transitorias de las permanentes, y que los consumers
de eventos toleren duplicados y reordenamientos.

Cada servicio es dueño de una base de datos ([ADR 0012](0012-database-technology-per-service-es.md)).
El [contrato global de persistencia](../persistence/global-contract.md) prohíbe las
consultas entre bases de datos y las transacciones distribuidas, así que ninguna transacción única puede
abarcar dos servicios. RabbitMQ entrega al menos una vez y no preserva el orden entre
publishers ni después de una reentrega.

Los flujos que hoy cruzan servicios incluyen la revocación de sesiones, el email de recuperación de contraseña,
los cambios de membresía y de permisos, el borrado de canales y de servidores, la actividad de mensajes y
el estado de no leídos, el borrado de mensajes por moderadores, y los avisos push.

## Decisión

Cada servicio commitea su propio paso en una transacción local y registra, en esa misma
transacción, lo que los otros servicios deben enterarse. Los pasos posteriores se alcanzan reintentando
hacia adelante hasta que tienen éxito, nunca deshaciendo un paso anterior ya commiteado.

### 1. Outbox transaccional en cada productor

Un productor nunca publica dentro de una transacción de negocio y nunca publica sin un
registro commiteado. El cambio de negocio y una fila del outbox se commitean juntos; un worker
en segundo plano publica la fila después.

| Productor | Outbox | Worker | Eventos |
| --- | --- | --- | --- |
| Users | `identity_outbox` (PostgreSQL) | `identity/recovery/publisher.py`, `identity/sessions/publisher.py`, `profile/publisher.py`, `live/publisher.py` | `users.password_recovery_requested.v1`, `users.session_revoked.v1`, `users.activity_preference_changed.v1`, `users.live_dispatch.v1` |
| Servers | `community_outbox` (PostgreSQL) | `CommunityOutboxPublisherWorker` en `community/community_events.py` | `servers.membership_changed.v1`, `servers.permissions_changed.v1`, `servers.access_changed.v1`, `servers.settings_changed.v1`, `servers.channel_deleted.v1`, `servers.server_deleted.v1`, `servers.live_dispatch.v1` |
| Communications | `message_outbox` (MongoDB) | `OutboxProcessor` en `messages/outbox.py` | `communications.message_created.v1`, `communications.message_mentions_created.v1`, `communications.message_deleted_by_moderator.v1`, `communications.direct_message_created.v1`, `communications.private_call_ringing.v1`, `communications.private_call_ring_ended.v1`, y los dos receipts de historial borrado |
| Notifications | `unread_publication_outbox`, `channel_deletion_acks`, `server_deletions` (PostgreSQL) | `UnreadPublicationWorker`, `ChannelDeletionRetryWorker`, `ServerDeletionRetryWorker` | Invalidaciones y checkpoints de no leídos, `notifications.channel_state_deleted.v1`, `notifications.server_state_deleted.v1` |

Los paths son relativos al `app/modules` de cada servicio (Python) o al
paquete `org.discordia.notifications` (Kotlin).

La tabla del outbox es el registro del trabajo. Las notificaciones de commit (un trigger
`pg_notify` de PostgreSQL en Users y Servers, un command listener del driver en
Communications) solo despiertan antes al worker; un barrido periódico igual encuentra las filas que
un despertar perdido no alcanzó.

Una publicación deliberadamente no está respaldada por outbox: la pista de historial
`notifications.live_dispatch.v1` de Notifications se envía después del commit, y una pista perdida
se repara con la relectura del cliente (`messaging/RabbitHistoryLiveCues.kt`).

### 2. Publicación at-least-once

Los workers toman una fila con un lock o un lease (un lock de fila en PostgreSQL, un
`find_one_and_update` con lease en MongoDB), publican con publisher confirms y marcan la fila
como publicada solo después de que el broker confirma. Una caída entre la confirmación y esa marca
publica el mismo evento otra vez con el mismo identificador. El identificador del outbox es el
identificador del evento, así que un evento repetido es reconocible.

Users y Servers publican con ruteo obligatorio (mandatory), y Communications lo hace para
los eventos push de menciones y de mensajes directos, así que una cola faltante deja la fila pendiente
en lugar de perder el evento. Los eventos de live dispatch son la excepción: si no hay ningún
proceso de Communications vinculado, no hay ningún socket al cual entregar.

### 3. Fallas transitorias y permanentes en los productores

- Una falla del broker es transitoria. La fila queda pendiente y se reintenta con una demora
  creciente con tope de 60 segundos en Users, Servers y Communications. Servers nunca
  abandona una fila; Users reintenta una revocación de sesión hasta que RabbitMQ la acepta.
- Una fila se abandona solo cuando entregarla tarde no tiene valor o nunca puede ser
  válida: una solicitud de recuperación vencida, una fila mal formada, una pista en vivo de Users después de cinco
  intentos fallidos, un evento `message_created` de Communications después de su límite de intentos.
  Communications nunca abandona los receipts de borrado, los hechos de auditoría de moderadores, los eventos de
  menciones ni los eventos push de mensajes directos.

### 4. Consumers idempotentes

Cada consumer commitea su propio efecto antes de confirmar la entrega, y convierte una
entrega repetida en una operación sin efecto mediante datos de los que ya es dueño. Ninguno mantiene una tabla genérica
de "eventos procesados".

| Consumer | Evento | Cómo se neutraliza una entrega duplicada o desactualizada |
| --- | --- | --- |
| Notifications | `communications.message_created.v1` | Avanza `channel_activity` solo cuando la secuencia supera la marca máxima almacenada |
| Notifications | `servers.membership_changed.v1` | Aplica solo un `access_version` más nuevo por servidor y usuario; las salidas quedan como tombstones |
| Notifications | `servers.channel_deleted.v1`, `servers.server_deleted.v1` | Guarda un tombstone con el identificador del evento de origen; el mismo evento no tiene efecto, uno distinto para el mismo objetivo va a dead letter |
| Notifications | `users.password_recovery_requested.v1` | Un job con huella por evento; una reentrega retoma ese job |
| Servers | Los cuatro receipts de borrado | Define el timestamp de confirmación de cada dueño de forma condicional y solo para el evento de borrado correspondiente |
| Servers | `communications.message_deleted_by_moderator.v1` | Una fila de auditoría por identificador de evento de origen |
| Communications | `users.session_revoked.v1` | Cerrar un socket ya cerrado no tiene efecto |
| Communications | `servers.access_changed.v1` | Barrera de `access_version` por servidor mantenida por `ConnectionManager` |
| Communications | `servers.permissions_changed.v1`, `users.activity_preference_changed.v1`, `servers.settings_changed.v1` | Se tratan como una pista para volver a preguntarle al dueño; una repetición cuesta una lectura extra |
| Communications | `servers.channel_deleted.v1`, `servers.server_deleted.v1` | Barrera de borrado persistente indexada por el identificador del evento; el mismo evento retoma la purga o vuelve a publicar el receipt guardado |

### 5. Orden

El orden viaja en los datos, no se asume a partir del broker:

- Servers marca los eventos de membresía, permisos y acceso con un
  `access_version` monótono por servidor.
- Communications asigna una `sequence` por canal en la transacción que guarda el
  mensaje. Los clientes hacen replay de los mensajes perdidos con `subscribe.after` y Notifications
  usa el mismo número como su marca máxima de no leídos.
- Los cambios de preferencias, de configuración y de palabras prohibidas llevan sus propios números de revisión.
- Donde ninguna versión puede decidir (un silenciamiento que vence solo, un cambio de permisos), el
  evento es solo una invalidación y el consumer le pide al dueño el estado actual.

### 6. Receipts cuando el productor debe conocer el resultado

El borrado de canales y de servidores son los flujos en los que una solicitud de un usuario debe terminar con
datos eliminados en tres servicios. Servers elimina sus propios datos y commitea una fila de
operación retenida (`channel_deletions`, `server_deletions`) junto con el evento de borrado.
Communications y Notifications ponen cada uno una barrera sobre sus datos contra escrituras tardías, los purgan
en lotes acotados y publican un receipt que nombra el evento de origen. Servers cierra
la operación solo cuando ambos receipts se commitearon, y la lectura del estado del borrado del servidor
informa `pending` hasta entonces. Ver los registros de Servers de
[borrado de canales](../../../discordia-servers/docs/adr/0002-channel-deletion-events-es.md)
y de [borrado de servidores](../../../discordia-servers/docs/adr/0008-server-deletion-events-es.md)
y el [registro de purga](../../../discordia-notifications/docs/adr/0002-server-deletion-purge-es.md)
de Notifications.

### 7. Fallas transitorias y permanentes en los consumers

- Los eventos mal formados y las contradicciones de contrato son permanentes. Se rechazan hacia una
  cola de dead letter (`<queue>.dlq` en Servers y Notifications,
  `discordia.communications.events.failed` en Communications) y no bloquean la
  cola.
- Las demás fallas son transitorias. Notifications reintenta los eventos de actividad de canales, de membresía
  y de borrado tres veces, después de 1, 2 y 4 segundos, y luego los manda a
  dead letter; Servers y Communications devuelven la entrega a la cola después de una
  pausa de un segundo.
- El email de recuperación agrega su propio calendario, del que es dueña la base de datos: hasta cinco intentos, nunca
  después de la expiración de la solicitud, con los resultados SMTP inciertos tratados como terminales.

### 8. Comandos de clientes que pueden reintentarse

- Un mensaje de canal lleva un identificador generado por el cliente; un índice único sobre
  `(author_id, client_message_id)` devuelve el resultado original a un reintento. Los mensajes
  directos tienen el índice único equivalente de autor e intento.
- La creación de servidores, los bans, los silenciamientos y los reportes llevan un identificador de solicitud con una restricción
  de unicidad; los incidentes de la plataforma llevan un UUID de publicación.
- El progreso de lectura avanza mediante una actualización condicional, así que una solicitud repetida o más
  vieja no cambia nada.

### 9. Los pasos sincrónicos fallan de forma cerrada

Donde un flujo necesita la respuesta de otro servicio antes de poder commitear
([ADR 0014](0014-synchronous-internal-calls-es.md)), el llamador pregunta primero y commitea
después. Si la respuesta no llega, no se escribió nada y el usuario
recibe un error de no disponibilidad. Ninguna de las llamadas enumeradas en ese registro ocurre después de
un commit local que después habría que deshacer.

### 10. Compensación

Ningún flujo deshace un paso commiteado en otro servicio. Los casos que limpian después de una
falla parcial son locales:

- Communications reserva un adjunto antes de la subida y `AttachmentCleanup`
  resuelve las subidas inciertas y borra del almacenamiento los objetos retirados.
- Una nueva solicitud de recuperación de contraseña revoca el token anterior y cancela su
  trabajo de email no publicado en la misma transacción.

## Alternativas descartadas

Estas son las estrategias técnicamente comparables y el motivo por el que cada una no es la elegida
bajo las restricciones de arriba. No son el registro de opciones evaluadas en una
fecha pasada.

- **Transacciones distribuidas (two-phase commit).** El contrato de persistencia las
  excluye. PostgreSQL, MongoDB y RabbitMQ no tienen un coordinador de transacciones común, y un
  coordinador bloqueado haría que la caída de un servicio frene las escrituras en otro.
- **Publicar directamente después del commit, sin outbox.** Una caída entre el commit
  y la publicación pierde el evento sin que quede nada para reintentar.
  El [ADR 0006](0006-live-unread-notifications-es.md) registra el mismo motivo para las
  invalidaciones de no leídos.
- **Publicar antes del commit.** Un rollback después de la publicación anuncia un cambio que
  nunca ocurrió.
- **Sagas orquestadas con transacciones compensatorias.** Un orquestador sería un
  componente nuevo con su propio estado y sus propios modos de falla, algo que los
  [estándares de ingeniería](../engineering-standards.md) permiten solo cuando el ownership y el
  comportamiento ante fallas lo justifican. Los flujos actuales nunca necesitan deshacer un paso: un borrado
  es terminal, una revocación es de una sola vía, y un mensaje se commitea antes de que se le avise
  a nadie.
- **Change data capture desde el log de la base de datos en lugar de tablas de outbox.** Necesita un
  lector de log por base de datos y por tecnología, y publicaría cambios de filas en lugar de
  los eventos versionados que definen los contratos.
- **Una tabla de eventos procesados en cada consumer.** Hace idempotente a cualquier handler, pero
  necesita reglas de retención y una segunda escritura por evento. Los consumers actuales obtienen el
  mismo resultado a partir de versiones, secuencias y tombstones que ya guardan.
- **Cadenas sincrónicas en lugar de eventos.** El llamador fallaría cada vez que un
  servicio aguas abajo estuviera caído, y la materia hace que la comunicación asincrónica sea la
  opción por defecto.

## Consecuencias

- El estado entre servicios es eventualmente consistente. Una caída del broker demora las reacciones
  (desalojo de sockets, actualizaciones de no leídos, purgas) pero no pierde ninguna que tenga una fila de outbox.
- Las decisiones que deben ser inmediatas nunca se dejan a un evento: el Gateway valida la
  sesión actual en cada solicitud, y Communications le pregunta a Servers antes de admitir
  una suscripción o un envío.
- Cada consumer nuevo debe definir su propia regla de duplicados y de orden a partir de datos propios.
  Un handler con efectos secundarios y sin una clave natural necesitaría una explícita.
- Las filas de outbox, los tombstones y las operaciones retenidas se conservan después de completarse por
  seguridad ante replays y necesitan decisiones de retención por servicio.
- Las colas de dead letter juntan las fallas permanentes. Ningún servicio las consume, así que
  necesitan atención de un operador.

## Brechas conocidas

- Las subidas de imágenes de avatares, íconos de servidores y emojis personalizados ocurren antes del
  commit en la base de datos. Un commit que falla o pierde una carrera puede dejar un objeto
  sin referencia en el almacenamiento, y ningún job lo elimina
  ([arquitectura del sistema](../system-architecture-es.md)).
- Ningún servicio integra todavía un proveedor de pagos
  ([ADR 0015](0015-payment-providers-es.md)), así que el flujo de cobrar y después otorgar que la materia
  da como ejemplo no existe. Su dueño debe registrar cómo se reintenta o se reembolsa un pago confirmado
  cuyo beneficio no llega a activarse.
- El comportamiento de reintentos y circuit breaker de las llamadas sincrónicas queda fuera de este registro.
