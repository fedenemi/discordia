> Traducción al español de [`architecture.md`](architecture.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# Arquitectura de Communications

El servicio combina la mensajería y la coordinación de las sesiones de voz
porque ambas dependen de conexiones en tiempo real autenticadas, del acceso a
los canales, de la presencia y del mismo ciclo de vida del cliente. No
transporta media.

## Propiedad

- MongoDB define el historial de texto de los canales, los contadores de los
  canales, las barreras terminales de borrado de canales/servidores y un outbox
  de metadata, con validadores e índices versionados.
  Las reacciones con emojis Unicode y con emojis personalizados del servidor
  usan membresías separadas; los adjuntos siguen diferidos.
- El protocolo WebSocket transporta los comandos de mensajería y la
  señalización WebRTC efímera.
- WebRTC transporta la media de audio, video y pantalla directamente entre los
  clientes.
- Servers es dueño de los canales, las membresías, los roles y la verdad sobre
  los permisos.
- Communications hace cumplir una decisión de acceso aprobada antes de admitir
  a un cliente en un canal de texto o de voz.
- Notifications es dueño del estado de no leídos y de sus snapshots HTTP.
  Communications retransmite solo las invalidaciones en vivo a los sockets
  autorizados; no calcula el estado de no leídos.

Los datos de autorización nunca deben aceptarse de un cliente no confiable. El
contrato exacto con Servers tiene que definirse antes de implementar la admisión
a los canales. Un chequeo sincrónico es aceptable cuando el usuario necesita una
decisión de ingreso inmediata; los cambios de estado de vida más larga deberían
propagarse mediante eventos idempotentes.

## Límite de tiempo real

`SettingsSubscriptions` es dueño de los alcances de metadata aditivos, con
independencia de la observación del servidor seleccionado de la navegación y de
la visibilidad de no leídos. Usa el mismo proveedor de admisión por membresía,
el consumer de revocaciones local del proceso y el escritor de socket
compartido. Las generaciones de alcances pendientes ponen una barrera a la
admisión asíncrona; ready precede a las invalidaciones agrupadas y cada entrega
vuelve a chequear la encarnación de la membresía y las barreras de ciclo de
vida. El consumer de revocaciones sondea su cola/consumer reales y retira las
líneas base de los sockets de configuración antes de volver a vincularse después
de una pérdida. Servers sigue siendo la única autoridad de metadata/autorización.
Ver el [protocolo de configuración](settings-protocol.md), incluidos la
secuencia canónica, la topología de broadcast por instancia, el manejo seguro de
mensajes venenosos y los comandos de verificación.

Las observaciones de navegación usan la misma ruta `/ws` autenticada de Gateway
y las colas de revocación por instancia existentes, con independencia de la
visibilidad de no leídos. El coordinador `NavigationWatches` autoriza la
membresía activa actual a través de Servers, incluidos los miembros sin roles, y
reenvía solo hints de servidor/revisión.
El reemplazo de permisos de roles, la asignación/remoción y el borrado provocan
lecturas HTTP de navegación nuevas en Web y Android. Se aceptan tanto los
payloads de eventos de permisos de roles a nivel servidor como los de
silenciamiento de miembros; el control existente de silenciamiento en voz se
mantiene. El orden de admisión, los chequeos de encarnación de la membresía, las
escrituras acotadas, la limpieza y el comportamiento al reconectar siguen el
[contrato canónico de navegación](../../discordia-infra/docs/contracts/server-navigation-v1.md).
Esto no agrega ningún atajo de admisión a canales, política de no leídos,
topología de broker, configuración ni migración.

El esquema estricto de admisión de Servers acepta un `settings_version`
independiente opcional por compatibilidad con el backend de configuración. Los
valores presentes tienen que ser strings bigint positivos canónicos; un null
explícito y otros campos extra siguen siendo inválidos. La omisión da soporte a
versiones viejas de Servers. Las observaciones de navegación existentes siguen
usando solo `access_version`; las suscripciones de configuración requieren la
revisión de metadata independiente. Deployá el parseo compatible antes de la
respuesta aditiva de Servers.

El endpoint `/ws` maneja la mensajería bidireccional de canales en tiempo real
sobre WebSocket. Define sobres estándar de comandos y eventos:
- Comandos del cliente: `subscribe` (suscripción a un canal y cursor `after` opcional), `send_message` (contenido y UUID del cliente), `edit_message` (texto de reemplazo del autor) y `delete_message` (redacción por `channel_id` y `message_id`). El usuario autenticado viene de los headers del handshake de Gateway, nunca del cuerpo de un comando.
- Eventos del servidor: `connected`, `subscribed`, `message_ack`, `message_edit_ack`, `message_delete_ack`, `message_created`, `message_updated`, `message_deleted` y eventos `error` estructurados. Los acuses de recibo de las mutaciones y el fan-out llevan el estado persistido actual del mensaje.

### Contrato de mutación de mensajes

Cada mensaje conserva su ID, autor, ID de mensaje del cliente, canal, hora de
creación y `sequence` de creación local al canal a lo largo de las ediciones y
el borrado. `revision` arranca en cero y aumenta con cada mutación; las
revisiones ausentes en filas legadas se leen como cero.
`edited_at` y
`deleted_at` son opcionales; los campos ausentes en documentos anteriores a la
migración significan que el mensaje está activo y sin editar. Un mensaje editado
tiene un `content` no vacío y una fecha `edited_at`. Un mensaje borrado es un
tombstone con `content: null` y una fecha `deleted_at`; conserva su fila y su
secuencia para que la recuperación pueda avanzar más allá de él sin mostrar el
texto quitado. El historial HTTP filtra los tombstones de sus páginas.

Los eventos WebSocket `message_updated` y `message_deleted` llevan `channel_id`
y el estado actual completo del mensaje. Su `message.sequence` es la posición de
creación original, no un cursor de canal nuevo. La entrega en vivo valida y
reenvía los eventos de mutación sin avanzar el cursor de creación. La
recuperación emite un evento `message_deleted` para los tombstones posteriores a
`subscribe.after`; las ediciones en secuencias anteriores requieren que el
cliente refresque el historial actual y aplique la revisión más alta por
mensaje. Una edición chequea el acceso de visualización actual con Servers en
cada comando, y después MongoDB exige de forma atómica al autor autenticado y un
mensaje activo antes de cambiar solo su texto, su hora de edición y su revisión.
La edición también adelanta temporalmente el `last_message_at` del stream dentro
de la misma transacción de MongoDB para que una barrera concurrente de borrado
del canal entre en conflicto con la edición.
Restaura el timestamp antes del commit, preservando el límite de hora de
creación para los envíos posteriores. El adelanto temporal es de al menos un
milisegundo para evitar una guarda sin efecto. Las ediciones concurrentes del
mismo autor se resuelven por orden de commit; los clientes aplican la revisión
más alta cuando los eventos en vivo llegan fuera de orden. Un mensaje
inexistente, borrado o ajeno recibe el mismo error `not_found`. Los conflictos
de escritura transitorios se reintentan una cantidad acotada de veces; al
agotarse se devuelve `edit_unavailable` sin acuse de recibo.

El borrado chequea el acceso de visualización actual en cada comando y requiere
o bien al autor guardado o bien una decisión actual `manage_messages` de Servers
para ese canal. El verificador standalone por defecto nunca otorga moderación, y
las decisiones denegadas o no disponibles fallan cerradas. MongoDB
redacta el texto e incrementa la revisión una sola vez dentro de una transacción
que también escribe el documento del stream, forzando un conflicto con una
barrera concurrente de borrado del canal.
Un reintento autorizado devuelve y vuelve a publicar el mismo tombstone sin
cambiar su revisión ni su secuencia. Si quien lo solicita no es el autor
guardado, esa misma transacción retiene `deleted_by_user_id` y un
`moderation_event_id` estable en el tombstone e inserta una fila de outbox de
auditoría de moderación sin contenido. Un borrado del autor no retiene ninguno
de los dos campos y no crea ningún evento de auditoría. Los clientes aplican los
eventos de mutación repetidos de forma idempotente por ID de mensaje y revisión.

### Recuperación al reconectar

Cuando un cliente se reconecta después de una desconexión breve, provee un cursor de secuencia `after` opcional en el comando `subscribe`. La conexión se suscribe a los eventos del canal y recupera de MongoDB los mensajes perdidos estrictamente posteriores al cursor, emitiendo los mensajes activos como `message_created` y los tombstones como `message_deleted` en orden cronológico. Las mutaciones de mensajes en el cursor o antes de él se reconcilian mediante una lectura nueva del historial.
Communications envía `subscribed` solo después de que terminan la autorización, la recuperación durable y el traspaso a la entrega en vivo. Entonces el cliente puede leer su primera página de historial por HTTP sin un hueco entre esa página y los eventos en vivo. Las suscripciones fallidas emiten un error en su lugar.

El estado durable de los mensajes pertenece a MongoDB. La señalización WebRTC
es transitoria y no debe guardarse como historial de mensajes. La media nunca
debe pasar por FastAPI, MongoDB, RabbitMQ ni el API gateway.

### Autenticación en tiempo real y autorización de canales

Una conexión WebSocket requiere una identidad confiable reenviada por el API
Gateway mediante los headers `X-Discordia-User-Id` y `X-Discordia-Session-Id`
durante el handshake HTTP.
Las identidades ausentes o mal formadas se rechazan con el código de cierre de
WebSocket `1008` (Policy Violation) antes de aceptar la conexión.

Las operaciones sobre canales se verifican mediante el puerto `ChannelAccessVerifier`:
- `can_view_channel(user_id, channel_id)`: condiciona `edit_message` y `delete_message` en cada comando. El acceso de solo lectura al canal sigue permitiéndole a un autor corregir o quitar su propio texto.
- `resolve_view_admission(user_id, channel_id)`: condiciona `subscribe` y devuelve el servidor
  dueño y la versión de acceso a partir de esa misma decisión actual de Servers,
  para que el control con alcance de servidor pueda encontrar la suscripción y
  reconciliar su barrera local más adelante.
- `can_send_message(user_id, channel_id)`: sigue siendo el puerto booleano de decisión actual.
- `resolve_send_admission(...)` y `resolve_voice_admission(...)`: condicionan los envíos y
  los ingresos a voz con un servidor, un tipo de canal y una decisión actual
  versionada que coincidan.
- `can_speak(user_id, channel_id, server_id)`: controla la capacidad de usar el micrófono con independencia de
  la participación y la señalización, y requiere el canal de voz y el servidor
  que coincidan para que una decisión sobre otro recurso no pueda convertirse en
  un otorgamiento de voz.
- `can_manage_messages(user_id, channel_id, server_id)`: le pregunta a Servers si un miembro actual puede borrar el mensaje de otro autor.

En los entornos integrados, `HttpServersChannelAccessVerifier` chequea los permisos contra Servers en `POST /internal/v1/channel-access-decisions`. El desarrollo standalone usa `DefaultChannelAccessVerifier`.

### Entrega en vivo de notificaciones de no leídos

Notifications publica las invalidaciones de no leídos a las que se les hizo
commit y los checkpoints de origen en el exchange de tipo topic durable
`discordia.notifications.unread`. Cada proceso de Communications vincula las dos
routing keys v1 exactas a su propia cola exclusiva y auto-delete llamada
`discordia.communications.unread.v1.<process-epoch-uuid>`. Esto es fan-out por
broadcast: una cola compartida con consumidores en competencia podría enviarle
una señal a un proceso que no es dueño del socket afectado. La cola del proceso
rechaza publicaciones al llegar a 4.096 mensajes encolados.

El feed `/ws` autenticado acepta controles de suscripción, desuscripción, ACK de
receipt y resincronización de notificaciones con independencia de las
suscripciones a canales de chat. Una suscripción contiene alcances de servidor,
como máximo 100 por solicitud y 500 activos por socket. Communications usa solo
la identidad de usuario y de sesión inyectada por Gateway, y después le consulta
a Servers la visibilidad actual. Chequea la actividad del canal contra la
decisión actual sobre el canal; los eventos de lectura y de marcar todo como
leído están restringidos al destinatario autenticado y a la encarnación actual
de la membresía. Los eventos de membresía con una encarnación vieja se ignoran.
Una barrera de canal se tiene en cuenta solo para los canales que estaban en la
página de visibilidad admitida del socket.
Las páginas de visibilidad se refrescan cuando Servers indica que el acceso
puede haber cambiado: un aviso `servers.permissions_changed.v1` vuelve a
chequear los alcances de ese usuario en el servidor, y un aviso de navegación
vuelve a chequear todos los alcances locales del servidor. No se vuelve a
chequear nada a intervalos mientras los alcances están sanos. Los refrescos se
agrupan por usuario y servidor, con como máximo ocho solicitudes concurrentes a
Servers por proceso. Un timeout falla cerrado y marca el alcance como degradado;
no se trata como una pérdida de acceso confirmada. Los alcances degradados, y
solo esos, se reintentan cada 30 segundos hasta que Servers responda, porque
ningún evento anuncia que Servers vuelve a estar alcanzable. Una pérdida
confirmada quita el alcance de servidor afectado. Mientras un alcance está
degradado, las invalidaciones comunes para él se suprimen hasta que una página
de visibilidad nueva resuelva la barrera de autorización. Una página actual
permitida emite una invalidación nueva; una pérdida confirmada revoca el
alcance, y otro timeout lo deja degradado.

El feed no lleva cantidad de no leídos, lista de canales no leídos ni revisión
interna de eventos. Envía invalidaciones genéricas o controles de recuperación
para que Web y Android puedan leer el snapshot existente de Notifications. El
primer `ready` sigue a la autorización actual y al binding de la cola y se envía
antes de los controles de estado, pero no indica que se haya cargado un
snapshot. Un ACK de receipt avanza solo los contadores que el cliente realmente
recibió; no significa que se haya completado el barrido del snapshot.
Communications comparte un único lock de escritura del socket con el chat para
evitar que los frames se intercalen.

Todas las respuestas del feed de notificaciones, incluidas `ready`, `error` y
`unsubscribed`, usan un plazo de escritura de cuatro segundos. Si un socket se
traba, Communications lo cierra y lo quita; esto acota cuánto tiempo puede una
respuesta retener el lock de admisión del feed y permite que las otras sesiones
continúen después de la limpieza. Un checkpoint de origen `caught_up=false`
inicia una reconciliación de todos los alcances. El primer checkpoint posterior
que indica que se puso al día encola una barrera final de recuperación de todos
los alcances, que espera detrás de cualquier receipt de recuperación pendiente.
Cada recuperación tiene su propio ACK de receipt antes de que se reanuden los
controles de estado posteriores; el cliente igual mantiene marcados como
pendientes los alcances relevantes hasta que termine el barrido del snapshot
autoritativo.

```mermaid
flowchart LR
  notifications["Notifications<br/>committed invalidations and checkpoints"]
    --> exchange["RabbitMQ topic exchange<br/>discordia.notifications.unread"]
  exchange --> processQueue["Exclusive queue per Communications process"]
  processQueue --> consumer["Serial unread consumer"]
  consumer --> feed["Feed selects local socket recipients"]
  feed -->|current access decision| servers["Servers"]
  feed --> delivery["Bounded per-socket writer"]
  delivery --> ws["Authenticated Gateway /ws"]
  ws --> clients["Web and Android"]
  clients -->|authoritative snapshot GET| gateway["Gateway"]
  gateway --> notifications
```

Cada socket agrupa como máximo 64 invalidaciones de servidor pendientes
distintas y tiene un control de recuperación reservado. Los desbordes, los
huecos en el origen, la pérdida de la cola y los checkpoints viejos llevan a una
reconciliación de snapshot acotada en lugar de una reproducción durable de
eventos. Los heartbeats de origen se reenvían cada dos segundos una vez que llegó
un checkpoint; un checkpoint de origen con más de cuatro segundos de antigüedad
marca la entrega como no sana. Los callbacks del consumer pendientes, el backlog
de la cola y el estado de reintento/falla también hacen que los heartbeats del
socket sean no sanos.
Mientras un frame de recuperación espera el ACK de receipt, los cambios de
estado posteriores se agrupan por alcance de servidor. No poder escribir la
recuperación o no recibir su ACK dentro de cuatro segundos cierra el socket para
que la reconexión establezca una nueva línea base autorizada.

Cada consumer procesa los mensajes en serie con prefetch de uno y hasta cinco
intentos de entrega (de inmediato, y después a los 250 ms, 1 s, 4 s y 16 s). Un
mensaje venenoso local terminal registra solo metadata segura en la cola
durable `discordia.communications.unread.v1.failed`, retenida durante siete
días, y registra controles de recuperación antes de hacer ACK o de saltear el
mensaje original. Nunca guarda el cuerpo del evento en la cola de fallas.
Notifications es dueño de la compuerta del publisher; mantené
`NOTIFICATIONS_UNREAD_LIVE_ENABLED` deshabilitada hasta que el camino completo de
servicios y clientes esté listo para DIS-273. Deshabilitar la compuerta detiene
la publicación en vivo nueva y preserva los snapshots HTTP autoritativos.
Communications no introduce variables de entorno ni migraciones de base de datos
nuevas para este feed.

El [contrato v1](https://github.com/discordia-is2/discordia-infra/blob/ae630383c8287a2204487adbb9fda75be6c3a359/docs/contracts/unread-notifications-v1.md)
fijado define los campos del wire, las reglas completas de destinatarios, las
líneas de tiempo de recuperación y los límites.
El [ADR 0006 aceptado](https://github.com/discordia-is2/discordia-infra/blob/ae630383c8287a2204487adbb9fda75be6c3a359/docs/adr/0006-live-unread-notifications.md)
registra por qué el camino reutiliza el socket autenticado y un exchange
dedicado.

### Socket de sesión y eventos en vivo del owner

Un cliente con sesión iniciada abre un socket de sesión en la misma ruta `/ws` y
envía `gateway.identify.v1`. `GatewaySessions` (`modules/realtime/gateway_session.py`)
le consulta a Servers los alcances de servidor del usuario, responde
`gateway.ready.v1` y desde entonces retransmite frames `gateway.dispatch.v1`. El
payload lo arma el servicio dueño y se reenvía sin cambios; Communications
decide solo qué sockets locales lo reciben. Las audiencias a nivel servidor usan
el registro local de alcances, que se mantiene actualizado a partir de
`servers.membership_changed.v1`. Las audiencias de permisos y de canales las
decide Servers para los miembros conectados localmente en el momento de la
entrega; si Servers no puede responder, nadie recibe el payload y esos miembros
reciben `gateway.resync.v1`.

`RabbitMQLiveEventConsumer` (`integrations/live_events.py`) vincula una cola
exclusiva y auto-delete por proceso, `discordia.communications.live.v1.<uuid>`,
a las tres keys `*.live_dispatch.v1` y a la key de membresía en
`discordia.events`. Está separada de la cola de revocación durable para que un
evento de presentación mal formado no pueda demorar una expulsión, y siempre
hace ACK: el outbox del owner es el registro durable.

No hay reanudación ni reproducción. Cada corte termina en una relectura por
parte del cliente: una escritura fallida o lenta cierra el socket (1011);
recuperar el broker después de una pérdida cierra todos los sockets de sesión
(1012); un evento demasiado grande, mal formado o con una audiencia desconocida
se convierte en un resync para cada socket local; un evento que llega mientras
un socket todavía se está identificando se convierte en un resync justo después
de su frame ready. El contrato es
[realtime gateway v1](../../discordia-infra/docs/contracts/realtime-gateway-v1.md).
Los controles existentes de navegación, configuración y no leídos no cambian.

### Validación de secuencia exacta para Notifications

Notifications primero chequea el acceso del usuario al canal con Servers, y
después llama a `POST /internal/v1/channel-sequence-validations` usando la
credencial de servicio interna compartida en `X-Service-Authorization`.
Communications acepta UUIDs canónicos de servidor/canal y una secuencia positiva
como string decimal dentro del rango de 64 bits con signo. Verifica que el
stream pertenezca al servidor y no tenga una barrera de borrado, y después busca
el mensaje exacto por servidor, canal y secuencia en una única transacción
snapshot sobre el primario. El contador de marca máxima (high-water) por sí solo
nunca es suficiente. Las respuestas contienen solo la decisión y, si tiene
éxito, los identificadores y la secuencia repetidos; nunca incluyen contenido de
mensajes.

La decisión refleja el snapshot de la transacción. Una barrera de borrado
posterior puede hacer commit antes de que Notifications consuma un resultado
positivo, así que este chequeo no es un lease contra un borrado posterior.

### Validación de destinos de reportes de moderación

Servers es dueño de los reportes de moderación y de la autorización actual de
quien reporta y del canal. Para un reporte nuevo de un mensaje, llama al límite
autenticado por separado `POST /internal/v1/message-report-target-decisions`
solo con los IDs exactos del servidor, el canal y el mensaje. La credencial
interna compartida se chequea antes de la validación del cuerpo y de la
resolución de las dependencias de base de datos.

`MessageRepository` usa una única transacción snapshot sobre el primario para
rechazar un servidor borrado de forma terminal, un canal ausente/que no
coincide/con barrera, y un mensaje de servidor ausente o convertido en
tombstone. Proyecta solo el ID del mensaje, el ID del autor y la hora de
creación. Los mensajes privados viven en una colección separada y no pueden
coincidir. La lectura no reserva el mensaje ni escribe ningún estado; un borrado
posterior no invalida un reporte al que Servers ya le hizo commit. El contrato
de wire y de despliegue mantenido es
[`moderation-report-targets.md`](moderation-report-targets.md).

### Pérdida de acceso y aplicación de revocaciones

Las conexiones activas se registran en `ConnectionManager` tanto por `user_id`
como por `session_id`:

- Un consumer asíncrono (`RabbitMQRevocationConsumer`) escucha los eventos
  `servers.membership_changed.v1` (con `present: false`),
  `users.session_revoked.v1`, `servers.permissions_changed.v1` y
  `servers.access_changed.v1`, y `servers.server_deleted.v1` en el exchange de
  tipo topic `discordia.events`.
- Una revocación de sesión cierra solo los sockets que llevan esa sesión. La
  pérdida de la membresía cierra los transportes de comunidad de ese usuario,
  preservando los endpoints solo privados.
  Despachar cualquier comando de comunidad marca un socket mixto antes de las
  esperas de admisión; esa marca persistente conserva la expulsión de comunidad
  existente a nivel usuario hasta la desconexión.
- Cada instancia de Communications es dueña de una cola de revocación durable
  con un nombre único. Esto retiene los eventos de aplicación mientras su
  consumer está temporalmente fuera de línea y garantiza que cada instancia
  reciba una copia; compartir una cola balancearía la carga de los eventos de
  forma incorrecta.

`servers.permissions_changed.v1` es distinto de una revocación de sesión o de
membresía. Communications valida su sobre versionado, y después usa el usuario y
el servidor afectados solo para seleccionar los participantes de voz locales
para una consulta nueva a Servers.
El evento nunca otorga acceso y no se persiste como estado de silenciamiento.
Los duplicados, las demoras y los reordenamientos solo provocan otro chequeo
actual de participación y de habla. Un
chequeo de participación denegado quita solo a ese participante de voz con `voice_left: access_revoked` y
publica la actualización del roster; conserva el WebSocket autenticado, el
texto legible, las suscripciones de texto, las observaciones y las salas de
servidores no relacionados. La autorización de texto sigue siendo por comando
`send_message`, así que quitar el silenciamiento y la expiración impulsada por
PostgreSQL toman efecto en la siguiente decisión aunque la expiración natural no
tenga evento en el broker.

#### Suspensión de servidores

Servers es dueño de la decisión de suspensión (DIS-229) y publica
`servers.access_changed.v1` con un `access_version` monótono y un flag
`suspended`.
Communications aplica la decisión, nunca la deriva:

- La suspensión expulsa cada suscripción de texto local y cada sala de voz cuyo
  servidor dueño coincide, enviando un evento de error `server_suspended` por
  canal y un `voice_left: server_suspended` a los participantes de voz antes de
  cerrar sus WebSockets compartidos con el código de política `1008`. Cerrar un
  socket global también limpia sus otras suscripciones transitorias; el cliente
  se reconecta para los servidores no afectados. No se pone barrera ni se purga
  ningún dato durable, así que el historial de mensajes se conserva y vuelve a
  poder leerse después de la reactivación.
- La reconexión durante la suspensión la deniega la decisión de admisión
  sincrónica actual de Servers. Una vez que el evento llega a un proceso, su
  barrera local de suspensión también rechaza una admisión que compite con ese
  evento, aunque la decisión HTTP anterior de esa admisión se haya completado
  justo antes de que Servers cambiara de estado.
- Un evento de reactivación más nuevo quita esa barrera local. Una decisión
  sincrónica positiva estrictamente más nueva hace lo mismo, lo que sana el
  estado de eventos desactualizado después de un reinicio del proceso; un
  otorgamiento igual o más viejo nunca puede adelantarse a una suspensión más
  nueva. Los clientes igual vuelven a suscribirse o a unirse normalmente, y
  Servers sigue siendo la autoridad.
- La barrera por servidor `access_version` en `ConnectionManager` vuelve
  idempotentes las entregas duplicadas y fuera de orden dentro de un proceso. La
  barrera está en memoria a propósito: la cola durable de la instancia vuelve a
  aplicar los eventos sin ACK después de un reinicio, mientras que cada
  suscripción o ingreso nuevo sigue consultándole a Servers la decisión actual.
  Communications no duplica el estado de Servers en MongoDB.
- El alcance canal-a-servidor y `access_version` vienen de la propia decisión de
  admisión. Los canales admitidos en modo standalone no llevan ninguno de los
  dos y, por lo tanto, no participan en la expulsión con alcance de servidor ni
  en la reconciliación de versiones.

#### Borrado de servidores

El borrado de un servidor es terminal y no una invalidación de autorización.
Cada proceso registra el ID del evento de origen antes de esperar la limpieza,
retira solo el estado de texto, notificaciones, participantes y observadores de
ese servidor, y emite `server_deleted` a los sockets afectados. El socket y sus
recursos para otros servidores siguen activos. Las nuevas admisiones chequean la
barrera local y el tombstone `server_streams` de MongoDB para que un reinicio no
pueda revivir el acceso mientras se reentrega una revocación local demorada.

Las conexiones activas locales las sigue `ConnectionManager`. La distribución de
eventos entre múltiples instancias se abstrae detrás del protocolo
`FanoutAdapter`. La ejecución standalone sin configuración de broker usa
`MemoryFanoutAdapter`; la ejecución integrada usa un `RabbitMQFanoutAdapter` con
una cola exclusiva y auto-delete por proceso y por canal suscrito activamente.
Un exchange directo copia cada evento persistido a cada proceso que en ese
momento es dueño de un socket destinatario.

Los mensajes de fan-out no son persistentes y se confirman con ACK antes de las
escrituras en los sockets locales.
Por lo tanto, RabbitMQ no se convierte en un segundo historial de mensajes ni
reintenta un evento hacia un socket no relacionado. MongoDB sigue siendo
autoritativo, los identificadores/secuencias de los mensajes permiten
deduplicar, y `subscribe.after` repara la entrega perdida después de reconectar.
Una publicación fallida conserva el acuse de recibo de la persistencia y
devuelve `delivery_unavailable`; la readiness falla mientras la conexión con el
broker no está disponible.

La reconexión primero vincula la cola en vivo transitoria, y después toma un
snapshot de la secuencia de marca máxima (high-water) durable del canal en
MongoDB. Communications envía cada fila persistida hasta ese snapshot antes de
liberar los eventos en vivo en buffer posteriores a él. Este traspaso de
historial a entrega en vivo evita que un evento al que se le hizo commit durante
la recuperación se pierda, se muestre antes que historial más viejo o se muestre
dos veces. Un cursor adelantado respecto del historial durable se rechaza. Un
hueco en la entrega de la secuencia en vivo detiene esa suscripción al canal y
le pide al cliente que se recupere desde su último cursor en lugar de saltear en
silencio el evento faltante.
La media de audio/video entre peers nunca debe pasar por FastAPI, MongoDB, RabbitMQ ni el API gateway.
Los bytes de los adjuntos de mensajes usan el límite de almacenamiento HTTP
autenticado separado.

## Reacciones a mensajes

`ReactionService` consume la autoridad actual de Servers; para agregar un emoji
personalizado también le pregunta a Servers si ese emoji está disponible en el
servidor admitido. `ReactionRepository`
es dueño de las transacciones de membresía/revisión, guarda el nombre del emoji
personalizado capturado al agregarlo y reutiliza las guardas de borrado de
canales/servidores.
`HistoryRepository` lee los resúmenes personalizados junto con los mensajes en
un único snapshot y también es dueño de las páginas de recuperación acotadas y
de sus lecturas durables de marca máxima.
El transporte de reacciones en tiempo real reutiliza el orden de ACK/fan-out
después del commit, mientras que `ConnectionManager` valida el evento nuevo sin
avanzar los cursores de creación.
La redacción de un mensaje quita las membresías de forma atómica; la limpieza
terminal de un alcance verifica que no quede ningún lote de reacciones antes de
emitir su receipt. Las revisiones de contenido y las métricas globales retenidas
siguen siendo independientes. El [contrato de reacciones](message-reactions.md)
es el canónico para ejemplos del wire, el orden, la recuperación, el despliegue
y su diagrama de secuencia.

## Búsqueda de mensajes del servidor

El transporte HTTP de búsqueda compone `MessageSearchService` con la identidad
existente de Gateway y el verificador de visibilidad de Servers. El servicio de
aplicación es dueño de la admisión actual completa y de una revalidación final.
`MongoMessageSearchReader` acepta solo ese alcance de canales autorizado,
chequea las barreras terminales locales y lee una página acotada en un único
snapshot sobre el primario. El orden entre canales usa la hora de creación y el
UUID en lugar de una secuencia local al canal. No se introduce ningún servicio,
evento de broker, ruta de Gateway, búsqueda de perfiles ni variable de entorno
nuevos.

El [contrato de búsqueda v1](message-search.md) es la autoridad mantenida para
los consumidores en cuanto a la coincidencia literal, los resultados mínimos, la
continuación, la consistencia de la autorización, el costo residual de las
consultas, la migración de índices y la verificación. La cuarta migración agrega
solo los índices servidor/hora/UUID y servidor/autor/hora/UUID. La readiness
chequea sus planes de consulta usando privilegios de lectura de runtime sin
listar los índices.

## Resiliencia de las lecturas entre servicios

Communications le pide a otro servicio una decisión actual antes de la mayoría
de los comandos, así que una dependencia lenta o reiniciándose, de otro modo,
trabaría cada socket durante un timeout completo. `app/integrations/resilience.py`
es dueño de una única política para esas lecturas; los adaptadores HTTP
conservan la forma de su solicitud, la validación de la respuesta y la
traducción con falla cerrada, y solo le pasan a la política un callable que
envía la solicitud.

| Llamada | Adaptador | Tipo | Política |
| --- | --- | --- | --- |
| Servers `POST /internal/v1/channel-access-decisions` (decisión y páginas de visibilidad) | `HttpServersChannelAccessVerifier` | Decisión de solo lectura | Reintento y breaker de Servers |
| Servers `POST /internal/v1/server-navigation-access-decisions`, `server-metrics-access-decisions`, `custom-emoji-decisions` | `HttpServersChannelAccessVerifier` | Decisión de solo lectura | Reintento y breaker de Servers |
| Servers `POST /internal/v1/channel-mention-decisions` | `HttpChannelMentionDecisionsProvider` | Decisión de solo lectura | Reintento y breaker de Servers |
| Servers `GET /internal/v1/servers/{server_id}/forbidden-words` | `HttpForbiddenWordsProvider` | Lectura idempotente | Reintento y breaker de Servers |
| Servers `POST /internal/v1/user-server-scopes`, `server-audience-decisions` | `HttpLiveAudience` | Decisión de solo lectura | Reintento y breaker de Servers |
| Users `POST /internal/v1/account-existence`, `contact-decisions` | `HttpRecipientDirectory` | Decisión de solo lectura | Reintento y breaker de Users |
| Users `POST /internal/v1/activity-preferences` | `HttpActivityPreferences` | Decisión de solo lectura | Reintento y breaker de Users |
| Subida y borrado en el almacenamiento de adjuntos | `app/modules/attachments/storage.py` | Escritura a proveedor | Ninguna; se envía una vez |
| Envío de series a Datadog | `app/integrations/datadog.py` | Escritura a proveedor | Ninguna; su bucle de exportación no cambia |

Las decisiones usan `POST` solo para llevar un cuerpo JSON; los servicios dueños
no cambian ningún estado cuando responden, así que repetir una es seguro.
Communications no hace ninguna llamada HTTP que cambie estado en otro servicio
de Discordia: lo que les informa a otros servicios viaja como eventos de
RabbitMQ, y el outbox transaccional que los publica tiene sus propias reglas de
reintento.

Una falla es transitoria cuando es un error de conexión, un timeout o un HTTP
502, 503 o 504. Todo lo demás es la respuesta de la dependencia y nunca se
reintenta: un 4xx es una denegación o un error de contrato, y un 500 no va a
mejorar por volver a preguntar.
Las esperas crecen exponencialmente desde `RESILIENCE_RETRY_BASE_DELAY_SECONDS`
hasta `RESILIENCE_RETRY_MAX_DELAY_SECONDS`, y cada una se toma de la mitad
superior de su techo para que quienes llaman simultáneamente no reintenten al
mismo ritmo. Una lectura, con todos sus intentos y esperas, termina para
`RESILIENCE_RETRY_BUDGET_SECONDS` (o para el timeout propio de la dependencia
cuando ese es más largo). Un plazo de quien llama que la envuelve cancela la
lectura como antes; la política nunca captura esa cancelación.

La raíz de composición crea un `DependencyReads` por dependencia, así que todos
los adaptadores de Servers comparten un breaker y los adaptadores de Users
comparten otro:

```mermaid
stateDiagram-v2
  [*] --> Closed
  Closed --> Open: consecutive transient failures reach the threshold
  Open --> HalfOpen: open interval elapsed and a read arrives
  HalfOpen --> Closed: the single probe gets an answer
  HalfOpen --> Open: the probe fails
  Closed --> Closed: any answer resets the count
```

Mientras un breaker está abierto, las lecturas se rechazan sin hacer una
solicitud. El rechazo es un error de transporte de `httpx`, y los reintentos
agotados exponen la última falla transitoria sin cambios, así que ambos siguen
la rama de falla existente de los adaptadores: las admisiones booleanas
deniegan, y los caminos tipados lanzan `ChannelAccessUnavailable`,
`MentionsUnavailableError`, `MessageFilterUnavailable`, `LiveAudienceUnavailable`,
`PreferencesUnavailable` o `DirectError("unavailable")`. Ningún estado otorga
acceso.
Una respuesta cuenta como éxito para el breaker aunque sea un 4xx o un 500,
porque muestra que la dependencia está alcanzable y responde rápido.

El estado del breaker vive en la memoria del proceso. Cada instancia de
Communications detecta una caída y una recuperación por su cuenta, y un reinicio
arranca cerrado. La readiness no lo incluye, como nunca incluyó a Servers ni a
Users: un Servers no disponible no debe sacar a Communications de la rotación,
porque los mensajes directos y las llamadas privadas dependen de Users y no de
Servers.
Las transiciones se registran en el nivel warning con el nombre de la
dependencia; los reintentos se registran con el tipo de falla y el número de
intento, nunca con una URL, un header o un cuerpo.

## Observabilidad

Tres módulos en `app/core` implementan el contrato compartido por los backends
de Discordia; el README lista la configuración y los miembros de los logs.

| Módulo | Responsabilidad |
| --- | --- |
| `logs.py` | Un formateador y un handler JSON en stdout para el logger raíz y los de Uvicorn; aplica `LOG_LEVEL` |
| `request_context.py` | La variable de contexto del request-id, el middleware ASGI, el header saliente, la vinculación de la correlación AMQP y el lanzador de tareas compartidas |
| `tracing.py` | Configuración de OpenTelemetry, activa solo cuando `OTEL_EXPORTER_OTLP_ENDPOINT` está definido |

`app/main.py` configura el logging antes de armar la aplicación, así que las
propias líneas de arranque de Uvicorn también son JSON. Por lo tanto,
`LOG_LEVEL` lo lee una pequeña clase de configuración propia; el resto de la
configuración se sigue resolviendo en el lifespan.

```mermaid
sequenceDiagram
  participant K as Kong
  participant C as Communications
  participant S as Servers / Users
  participant B as RabbitMQ
  participant P as Another Communications process
  K->>C: request or WebSocket handshake, X-Request-ID
  Note over C: id bound to the context; every log line carries request_id
  C->>S: internal read, X-Request-ID (same on each retry)
  C->>B: live fan-out event, AMQP correlation_id
  B->>P: delivery
  Note over P: listener rebinds request_id from correlation_id
  C-->>K: response or handshake response, X-Request-ID
```

`RequestIdMiddleware` es el middleware de aplicación más externo, así que las
solicitudes que rechazan los chequeos de Gateway o de credencial interna se
registran con su id y siguen respondiendo con el header. El id es una variable
de contexto: el código que la solicitud espera y las tareas que inicia para su
propio socket lo ven sin ningún parámetro. Esa herencia es incorrecta para las
tareas que sobreviven a quien las creó. Los listeners de fan-out por canal, por
usuario y por sala los crea la conexión que se suscribe primero y después
atienden a todas las posteriores, así que se inician con `start_shared_task` en
un contexto vacío. Cada evento que recibe un listener de RabbitMQ vuelve a
vincular entonces el listener al `correlation_id` del publisher, o a ninguno, y
así es como una entrega en un segundo proceso se registra bajo la solicitud que
la causó.
El adaptador en memoria que se usa sin broker no lleva id.

Los consumers de eventos durables (revocación, borrado, no leídos, despacho en
vivo) vinculan un `correlation_id` utilizable durante una llamada al handler. La
publicación del outbox no lleva ninguno: el worker corre fuera de cualquier
solicitud, y persistir el id necesitaría un campo nuevo en la colección
`message_outbox` validada estrictamente, y por lo tanto una migración. Un id
recibido se usa solo cuando coincide con la forma de token aceptada; cualquier
otra cosa se ignora, porque el valor se registra y se reenvía.

El tracing instrumenta la aplicación en `create_app` y se apaga último en el
lifespan, desde un hilo worker porque el vaciado final espera al colector.
El proveedor se pasa a cada instrumentación en lugar de instalarse como el
proveedor global del proceso. El formateador de logs lee el span activo del
contexto de OpenTelemetry, por eso `trace_id` y `span_id` no necesitan ningún
acoplamiento entre los dos módulos. Los listeners compartidos arrancan sin un
span padre por la misma razón por la que arrancan sin request id. Una conexión
WebSocket es un span durante toda su vida; las operaciones dentro de ella son
spans hijos que se exportan a medida que terminan, antes que su padre. Se
excluyen los spans de recepción y envío por frame.

El exportador opcional de Datadog (`app/integrations/datadog.py`) publica gauges
de negocio y no tiene relación con los logs ni las trazas.

## Salud y ciclo de vida

`/livez` chequea solo el proceso. `/readyz` chequea, dentro de un plazo, la
conexión de fan-out de RabbitMQ, los bindings de los consumers de no leídos, de
revocación y de eventos de dominio, y un primario de replica set escribible, los
nombres de las colecciones requeridas y el historial de migraciones completo y
ordenado esperado desde `0001_message_storage` hasta
`0017_private_call_ring_events`. Además verifica los dos índices de búsqueda
mediante planes de consulta con hint, sin auditar los validadores de las
colecciones ni índices no relacionados. Un
nombre de replica set configurado opcional fija su identidad; omitir el nombre
permite el descubrimiento, no la operación standalone. El adaptador standalone
en memoria no tiene ninguna dependencia de readiness externa.

La readiness confirma de forma pasiva que la cola local de no leídos todavía
existe y tiene un consumer activo. Ante la pérdida de la cola o una reconexión
del broker, la readiness falla, los sockets participantes se cierran y el
consumer recrea la cola de su proceso antes de que la readiness vuelva. El
backlog y el estado de reintento/falla de los callbacks degradan los heartbeats
de los sockets aunque el consumer siga vinculado. La readiness no requiere un
checkpoint actual del publisher de Notifications; el heartbeat por socket
informa la frescura del origen y la salud de la entrega local.

La aplicación es dueña de un único cliente perezoso del lifespan y lo cierra al
apagarse. Cada sonda de readiness crea y cierra un cliente separado con topes de
timeout más cortos; esto aísla los plazos de las sondas a costa de conexiones
extra. Las futuras dependencias críticas de pub/sub van en la readiness una vez
implementadas.
Solo se registran los cambios en el estado de readiness o en la categoría de
falla, nombrando el comando de sonda de MongoDB que falló y su código de error
numérico cuando está disponible, pero nunca mensajes del proveedor ni
credenciales;
el endpoint público conserva su respuesta genérica.

## Publicación con outbox transaccional

Cuando se crea un mensaje de canal, `MessageService` escribe de forma atómica un
registro `communications.message_created.v1` con estado `pending` en la
colección `message_outbox` de MongoDB junto con el documento del mensaje y el
contador del stream. Un
borrado por moderador escribe de forma similar su intención sin contenido
`communications.message_deleted_by_moderator.v1` junto con el tombstone. Un
mensaje directo nuevo escribe una intención push sin contenido
`communications.direct_message_created.v1` en su propia transacción; esa fila no
tiene ID de servidor ni de canal, así que ninguna purga de comunidad puede
coincidir con ella (ver [mensajes directos](direct-messages.md#push-notification-event)).

Un worker asíncrono en segundo plano (`OutboxProcessor`) corre continuamente durante el lifespan de la aplicación:
- Toma en lease de forma atómica los registros pendientes (`find_one_and_update` sobre `available_at <= now()`) con un `lease_id` asignado para evitar el procesamiento concurrente duplicado entre instancias horizontales del servicio.
- Formatea cada documento como un `EventEnvelope` que coincide con el contrato de `discordia-notifications`, codificando `sequence` como string decimal para preservar la precisión entre arquitecturas y formateando los timestamps como ISO-8601 con `Z` de UTC.
- Publica el payload en el exchange de tipo topic durable `discordia.events` con el tipo de evento persistido exacto como routing key.
- Si la publicación tiene éxito, marca el registro como `published`, quita `lease_id`, registra la hora en `published_at` y calcula `purge_after` para la eventual limpieza de la colección por TTL.
- Ante una falla transitoria, programa un backoff exponencial de reintento acotado e
  incrementa `attempt_count`. Los eventos comunes de mensaje creado fallan
  después del límite de intentos configurado. Los acuses de recibo de borrado y
  los hechos de auditoría de moderación siguen pendientes más allá de ese límite
  porque perderlos haría inauditables acciones destructivas a las que ya se les
  hizo commit. Los eventos push de menciones y de mensajes directos usan ruteo
  obligatorio y también quedan pendientes, así que una cola de Notifications
  ausente los demora en lugar de descartarlos.
  Las filas permanentemente mal formadas fallan sin reintentarse para siempre.

El procesador ya no consulta el outbox cada segundo. `OutboxCommitListener`
(`app/db/outbox_wake.py`) está registrado en el cliente de MongoDB y observa los
comandos propios del driver: cuando una transacción que insertó en
`message_outbox` informa un `commitTransaction` exitoso, activa el evento de
despertar del procesador.
Por lo tanto, la señal no puede adelantarse al commit, una transacción de solo
lectura o abortada no genera ninguna, y ningún repositorio tiene que señalizar a
mano. Solo se siguen los identificadores de sesión y de transacción, nunca los
documentos de los comandos.

La señal es interna al proceso y es solo un hint. `OUTBOX_POLL_INTERVAL_SECONDS`
ahora configura un barrido de seguridad (30 segundos por defecto) que recupera
las filas escritas por la otra instancia, los leases abandonados por una caída y
cualquier señal perdida; el procesador también se despierta para el reintento
más temprano que él mismo programó. No se usaron change streams, en línea con el
[ADR 0005 de infra](../../discordia-infra/docs/adr/0005-local-multi-instance-channel-messaging-es.md).

### Límite de auditoría de borrados por moderadores

```mermaid
flowchart LR
  command["Authenticated delete command"]
    --> decision["Current Servers manage_messages decision"]
  decision --> transaction["MongoDB transaction"]
  transaction --> tombstone["Content-free tombstone<br/>first moderator, time, event ID"]
  transaction --> outbox["Durable audit outbox intent"]
  outbox --> worker["Leased outbox publisher"]
  worker --> broker["RabbitMQ discordia.events"]
  broker --> servers["Servers idempotent audit consumer"]
```

El autor guardado del mensaje es el destino de la auditoría; quien solicita,
autenticado, es el actor. El cuerpo del comando no provee ninguna de las dos
identidades. El ID del evento se genera una sola vez, sirve tanto de evidencia
en el tombstone como de `_id` del outbox, y sobrevive a la reproducción del
comando, a los intentos de borrado concurrentes, a la falla del broker y al
reinicio del proceso. La entrega es at least once, así que Servers es dueño de
la deduplicación del lado del consumer. El esquema completo del wire y las
restricciones de privacidad se mantienen en
[`moderation-audit-events.md`](moderation-audit-events.md).

## Borrado de canales, barrera sobre el stream y purga del historial

Cuando `discordia-servers` borra un canal, publica `servers.channel_deleted.v1` en `discordia.events`.
Communications usa una topología híbrida de RabbitMQ:
- Una cola de trabajo durable compartida (`discordia.communications.events`) balancea la carga del trabajo de borrado para que un solo proceso ponga la barrera sobre el stream y purgue el almacenamiento. Los mensajes venenosos o en conflicto se rutean a `<queue>.failed`.
- Las colas de revocación locales de cada proceso también vinculan el evento para expulsar en memoria los WebSockets activos y emitir un evento de error `channel_deleted`.

`ChannelDeletionHandler` pone de inmediato una barrera persistente (`deleted_at`, `deletion_event_id`) en `channel_streams` (creando un tombstone si nunca se envió ningún mensaje), rechazando las escrituras y reproducciones posteriores con `ChannelStreamFencedError`. Los mensajes propios y los eventos de outbox `message_created` sin lease se borran en lotes acotados de 500 documentos. Una vez vacío, una transacción atómica hace pasar el tombstone del stream a `history_purged_at` y encola un acuse de recibo de outbox `communications.channel_history_deleted.v1`. El procesador del outbox reintenta este acuse de recibo indefinidamente con backoff acotado, y las solicitudes duplicadas rearman o reconstruyen el acuse de recibo de forma segura a partir del tombstone del stream.

## Borrado de servidores, barrera terminal y purga de los datos propios

`servers.server_deleted.v1` usa la misma topología híbrida. Cada cola local del
proceso retira los recursos activos, mientras que la cola compartida
`discordia.communications.events` le asigna la limpieza persistente a un único
worker. Antes de cada transacción de creación, edición o borrado de un mensaje,
o de barrera de un canal, Communications realiza una escritura real en la fila
`server_streams` dueña. La barrera terminal actualiza esa misma fila, así que el
trabajo concurrente hace commit primero o recibe un conflicto de escritura de
MongoDB y reintenta contra el estado borrado.

```mermaid
sequenceDiagram
    participant Servers
    participant Broker as RabbitMQ
    participant Local as Every Communications instance
    participant Worker as One Communications worker
    participant Mongo as MongoDB
    Servers->>Broker: servers.server_deleted.v1 (stable id)
    Broker->>Local: per-instance durable revocation copy
    Local->>Mongo: persist/verify terminal server fence
    Local-->>Local: remove server text, notification, and voice state
    Broker->>Worker: shared durable work delivery
    Worker->>Mongo: persist/verify same fence
    loop batches of at most 500
        Worker->>Mongo: delete owned server rows
    end
    Worker->>Mongo: verify empty + record purge and outbox ACK atomically
    Worker->>Broker: communications.server_history_deleted.v1
```

El tombstone retenido del servidor contiene el ID del evento de borrado
entrante, la hora de finalización y el ID estable del acuse de recibo. La
reentrega del mismo evento retoma o vuelve a publicar; un ID distinto es una
contradicción del contrato. La purga quita solo las filas de `messages`,
`channel_streams` y las filas obsoletas de `message_outbox`. Nunca llega a la
base de datos de otro servicio, nunca restaura estado y conserva la barrera del
servidor después de terminar.

## Salas de voz

La voz comparte con el texto los sockets autenticados y la aplicación de
revocaciones, mientras que `VoiceRooms` es dueño de la admisión a las salas, de
las identidades de participante por conexión, de los chequeos actuales de
`connect_voice` y `speak`, y de la presencia/señalización transitorias. La decisión interna `voice_participation` combina el acceso de conexión con la ausencia
de silenciamiento por moderación para unirse, señalizar y conservar la
participación. La decisión de habla separada controla `can_speak`; el habla
denegada por rol fuerza el silenciamiento y conserva a los oyentes. Su adaptador de fan-out separado usa
rutas `voice.<channel-id>` para que SDP/ICE no puedan entrar en el historial de
texto ni en la recuperación de secuencias.
No se escribe en MongoDB ningún estado de voz ni política de silenciamiento.

`voice_watch` / `voice_unwatch` extienden el mismo coordinador de salas con
suscripciones de observadores independientes. `view_channels` de Servers, un
servidor y un tipo de voz que coincidan autorizan la observación; `connect_voice`
sigue siendo solo para la admisión. La visibilidad actual y la identidad del
socket se chequean antes de cada entrega de `voice_presence` y durante el
mantenimiento. Los rosters completos por canal incluyen las listas vacías
finales; los nombres siguen siendo propiedad de Users. Los bindings de una sala
sobreviven mientras queden observadores o participantes.
Los observadores no pueden enviar ni recibir señales entre peers. Ver
[ADR 0004](adr/0004-authorized-voice-observers-es.md) y la sección de
observadores del protocolo.

Cada proceso anuncia sus participantes locales. El descubrimiento por snapshots
y la renovación temporizada hacen converger los rosters remotos; la expiración
limpia las instancias silenciosas. Esto es presencia eventual, no un roster
transaccional compartido. Los clientes cierran la media cuando termina la
admisión a la voz. [ADR 0003](adr/0003-transient-voice-rooms-es.md) explica las
decisiones; [el protocolo de voz](voice-protocol.md) define los comandos, los
errores y el ciclo de vida.

```mermaid
sequenceDiagram
    participant Client
    participant Rooms as VoiceRooms A
    participant Servers
    participant Broker as RabbitMQ
    participant Other as VoiceRooms B
    participant Peer as Other client
    Client->>Rooms: voice_join over authenticated /ws
    Rooms->>Servers: voice_participation + speak decisions
    Servers-->>Rooms: current admission
    Rooms-->>Client: voice_joined
    Rooms->>Broker: local presence + snapshot request
    Broker->>Other: discover remote peers
    Other->>Broker: local presence snapshot
    Broker->>Rooms: remote peers
    Rooms-->>Client: voice_participants
    Client->>Rooms: directed offer / answer / ICE
    Rooms->>Broker: authorized peer signal
    Broker->>Other: forward only to admitted target socket
    Client->>Rooms: voice_set_microphone: own muted + deafened
    Rooms->>Servers: current connect_voice decision
    Rooms->>Broker: full sequenced roster with muted + deafened
    Rooms-->>Client: voice_microphone_set (local acceptance)
    Broker->>Other: updated roster
    Other-->>Peer: voice_participants / authorized voice_presence
    Servers->>Broker: servers.permissions_changed.v1
    Broker->>Rooms: durable invalidation for local user/server
    Rooms->>Servers: requery voice_participation + speak
    alt participation is denied
        Rooms-->>Client: voice_left: access_revoked + roster update
    else participation is currently allowed
        Rooms-->>Rooms: retain participant and refresh can_speak
    end
```

### Declaraciones del micrófono propio

`VoiceRooms` es dueño del par temporal `muted`/`deafened` de cada participante, con independencia de
las otras pestañas/dispositivos. El socket autenticado puede asignar solo a su
propio participante actual después de un chequeo nuevo de `connect_voice` con
Servers; la identidad se vuelve a chequear después de las esperas de permisos y
del broker. `voice_microphone_set` confirma la aceptación local después de
publicar, mientras que los snapshots completos existentes del proceso
distribuyen el estado a los peers y a los observadores autorizados. Las barreras
de secuencia y el descubrimiento periódico siguen siendo el mecanismo de orden y
de recuperación. La reconexión crea un participante nuevo con el estado provisto
por su nuevo ingreso. No ocurre ninguna escritura en MongoDB ni cambio de
sesión.
El flag informa la intención del cliente; el control de las pistas de audio
queda en Web/Android.
Ver [ADR 0005](adr/0005-own-microphone-state-es.md) y el
[contrato de wire](voice-protocol.md#own-microphone-state), incluidos el
reemplazo/rollback coordinado de las dos instancias del backend.

El [contrato de escucha de voz](../../discordia-infra/docs/contracts/voice-listening-v1.md) define la capacidad de solo escuchar, la aplicación actual de la moderación y el despliegue coordinado.

## Métricas globales de mensajes enviados

El staff lee `GET /api/v1/messages/admin/metrics?start_date=YYYY-MM-DD&end_date=YYYY-MM-DD`
a través de Gateway. El servicio autoriza la identidad canónica de staff con
independencia de los permisos de canal. Los mensajes nuevos incrementan un
contador por día UTC sin identificadores en la misma transacción que su mensaje
y su fila de outbox. Las reproducciones, las transacciones fallidas, las
ediciones, las redacciones y las purgas de historial de canales/servidores no
pueden inflar ni quitar conteos.

Drená los escritores más viejos, reconciliá el rol de runtime acotado de Infra y
aplicá `0005_global_message_metrics` antes de iniciar esta imagen. El runtime
necesita find/insert/update sobre `usage_metric_days` y solo find sobre
`usage_metrics_state`; nunca necesita privilegios de remove, de esquema ni de
escritura de cobertura. La migración agrega colecciones estrictas con índices
`_id` únicos de fecha incorporados, además de un límite de cobertura guardado.
La readiness los requiere a ellos y al nuevo historial de migraciones. No se
infiere ningún backfill de mensajes históricos.

Las variables opcionales, solo de backend, `DATADOG_SITE` / `DATADOG_API_KEY`
habilitan la exportación de agregados diarios cada cinco minutos; una falla del
proveedor no condiciona la mensajería, las lecturas ni la readiness.
El [contrato compartido](../../discordia-infra/docs/contracts/global-metrics-v1.md)
y la [guía de Datadog](../../discordia-infra/docs/observability/datadog.md)
definen los períodos, la cobertura, la configuración del proveedor y la
aceptación integrada con Gateway.

Para el desarrollo local, el perfil opcional `datadog-local` de Infra selecciona
el emulador HTTP fijo usando `DATADOG_LOCAL_EMULATOR_ENABLED`. Todo entorno que
no sea `development` rechaza ese interruptor, incluso cuando la ingesta está
deshabilitada. Las exportaciones locales reconcilian los datos reales del owner
cada cinco segundos; producción mantiene 300 segundos. El emulador cachea solo
agregados y no es dueño de ninguna persistencia de dominio ni migración.

## Métricas con alcance de servidor

El [contrato de métricas del servidor](../../discordia-infra/docs/contracts/server-metrics-v1.md)
es el límite y el flujo canónicos. Servers es dueño del historial inmutable del
primer ingreso y de la autoridad actual de owner/administrador. Communications
es dueño de la actividad diaria y de los conteos transaccionales de mensajes.
Sus observaciones de actividad usan la barrera terminal existente; las purgas
con alcance preservan la retención de los agregados globales. Los clientes
combinan las dos lecturas protegidas a través de Gateway sin un servicio de
agregación nuevo.

Los expedientes de investigación de Backoffice leen los mismos contadores a
través de `/api/v1/messages/admin/servers/{server_id}/metrics`. Esa ruta
autoriza el flag global de staff confirmado por Gateway en lugar de una decisión
de administración de Servers, porque los investigadores normalmente no son
miembros. Los contadores siguen sin contenido, y un servidor desconocido se lee
como actividad cero; la existencia sigue siendo una respuesta de Servers.

## Autoridad actual sobre los canales en conexiones abiertas

`ConnectionManager` usa el `ChannelAccessVerifier` existente para cada entrega
de texto en vivo protegida, incluido el traspaso de la reproducción en buffer.
Una denegación confirmada quita solo esa suscripción al canal. Un proveedor no
disponible también detiene la suscripción e informa una pérdida de entrega
segura para que una secuencia posterior no pueda saltear contenido en silencio.
El administrador vuelve a chequear la identidad y la suscripción exacta después
de las esperas HTTP; un resultado positivo tardío no puede revivir un logout ni
una suscripción de reemplazo.

El consumer de permisos por instancia existente vuelve a chequear las
suscripciones de texto locales del servidor, los participantes de voz y los
observadores antes de refrescar las observaciones de navegación.
El evento no contiene ningún resultado de otorgamiento; los avisos viejos o
repetidos consultan el estado actual y nunca vuelven a unir automáticamente a
los recursos. Las sesiones de login y los canales no relacionados siguen siendo
usables.
La voz sigue transportando solo señalización; la media entre peers sigue siendo
propiedad del cliente.
El [contrato](../../discordia-servers/docs/contracts/channel-role-overrides-v1.md)
y el [ADR](../../discordia-servers/docs/adr/0011-channel-role-overrides-es.md) de
Servers son dueños de la política del canal, la transacción y el límite de
eventos sin cambios. No hace falta ningún esquema ni configuración de runtime
nuevos en Communications.

## Conversaciones privadas

`DirectService` es dueño de la política de participantes y autores a través de
`DirectStore` y consume las decisiones de existencia del destinatario y de
contacto dirigido, propiedad de Users. Cada envío que no es una reproducción
vuelve a chequear la decisión de contacto, incluso en conversaciones ya
establecidas; las decisiones denegadas o no disponibles fallan cerradas sin
cambiar el historial durable. `DirectRepository` es dueño de la unicidad de
par/intento, de las transacciones snapshot sobre el primario/con majority, de
los reintentos acotados, de las secuencias de creación durables, de las
revisiones de mutación del autor y de los conteos globales de envíos. Las
colecciones privadas no tienen identificadores de servidor/canal y quedan fuera
de las purgas de comunidad.
`DirectMessaging` agrega suscripciones personales derivadas de la identidad al
ciclo de vida existente de `ConnectionManager` y al escritor de socket
serializado. Usa el adaptador de fan-out existente en el namespace separado
`dm.user`; las páginas de snapshot HTTP proveen una recuperación finita después
de la admisión en vivo. El [contrato de MD](direct-messages.md) es el canónico
para los comandos, el orden, la privacidad, el comportamiento ante fallas, el
despliegue y la verificación.

## Llamadas privadas

`PrivateCalls` es dueño del ciclo de vida entre dos partes usando la membresía
al MD y la decisión actual de contacto dirigido de Users. `CallRepository`
guarda la metadata de control en un único documento; la unicidad parcial de
participantes y las revisiones condicionales resuelven las carreras entre
instancias.
`PrivateCallSockets` es dueño de los IDs temporales de endpoint, los listeners
personales, la renovación de leases y la reconciliación del estado a través del
ciclo de vida existente del administrador de conexiones.

```mermaid
sequenceDiagram
    participant Ana
    participant A as Communications A via Gateway
    participant Users
    participant Mongo as MongoDB
    participant Bus as RabbitMQ
    participant B as Communications B via Gateway
    participant Bruno
    Ana->>A: Start from existing DM
    A->>Users: Current caller-to-recipient contact decision
    A->>Mongo: Reserve both users in one ringing document
    A->>Bus: State hint on each participant's personal route
    Bus->>B: Recipient hint
    B->>Mongo: Read authorized current state
    B->>Bruno: Incoming call
    Bruno->>B: Accept from one endpoint
    B->>Users: Recheck original contact direction
    B->>Mongo: Conditional ringing-to-active transition
    B->>Bus: State hint to both participants
    Ana->>A: Offer for selected peer
    A->>Bus: Transient authorized signal
    Bus->>B: Directed signal
    B->>Bruno: Deliver only to selected endpoint
    Ana-->>Bruno: WebRTC media outside the backend
```

El broker distribuye hints; no arbitra la aceptación ni retiene el historial de
llamadas. Las lecturas de estado cada cinco segundos reparan los hints perdidos.
Los leases independientes de los endpoints hacen expirar la participación de un
proceso caído; el logout/la desconexión usan la limpieza de sockets existente.
Las llamadas no usan los permisos de sala de Servers ni los alcances de purga de
comunidad. El [contrato de wire](private-calls.md) y el [ADR](adr/0006-private-call-coordination-es.md)
definen la propiedad de los dispositivos, las carreras, la retención y las
limitaciones de la media del cliente.

## Menciones en canales

La mensajería de canales soporta menciones de usuarios (`<@UUID>`), de roles (`<@&UUID>`) y de `@everyone` (DIS-367).

### Ciclo de vida de las menciones

1. **Extracción y deduplicación de tokens:**
   Durante el manejo del mensaje (`_save_filtered_message`), `extract_mention_targets` parsea el texto
   del mensaje usando expresiones regulares para `<@UUID>`, `<@&UUID>` y `@everyone` en minúsculas delimitado
   como palabra independiente (excluyendo direcciones de email como `user@everyone.com` y el doble `@@everyone`).
   Los destinos se deduplican por `(kind, target_id)` en orden de aparición. Si un mensaje contiene
   más de 20 destinos distintos, el comando falla la validación de inmediato con `validation_error`.
   Los tokens que no coinciden con la sintaxis canónica de UUID siguen siendo texto plano.

2. **Autoridad de Servers sobre las menciones:**
   Cuando hay destinos distintos, Communications llama a `POST /internal/v1/channel-mention-decisions` de Servers
   mediante `HttpChannelMentionDecisionsProvider` usando la identidad de sesión de quien llama, el ID del servidor y el ID del canal.
   El proveedor chequea:
   - Estado 200: todos los destinos solicitados tienen que recibir una decisión (`allowed` o `plain_text`), y la
     audiencia resuelta tiene que contener como máximo 1.000 UUIDs distintos.
   - Estado 404 con `{"allowed": false}`: el autor no tiene permiso; se rechaza con `forbidden`.
   - Timeout o error transitorio: lanza `MentionsUnavailableError`, que emite un evento WebSocket
     `mentions_unavailable` que lleva `channel_id` y `client_message_id`. El socket queda abierto
     y el cliente puede reintentar con el mismo ID.
   - Reintentos idempotentes (`find_send_retry`): los reintentos confirmados saltean la resolución de menciones.

3. **Persistencia atómica y publicación en el outbox:**
   Dentro de `_execute_send_transaction`:
   - El documento del mensaje guarda `mentions: [{kind, target_id}]` para todos los destinos `allowed` (`target_id` es
     `null` para `everyone`).
   - Se prepara la fila de outbox estándar `communications.message_created.v1` para la actividad general.
   - Cuando `recipients: [{user_id, membership_id}]` no está vacío, se prepara una fila de outbox adicional con el tipo de evento
     `communications.message_mentions_created.v1` para el exchange de tipo topic `discordia.events`.
     Su payload contiene solo metadata: `server_id`, `channel_id`, `message_id`, `sequence` como
     string decimal y `recipients: [{user_id, membership_id}]`. Una mención aprobada con una audiencia vacía no crea ninguna
     fila de outbox de menciones.
   - Si la escritura en el outbox falla, toda la transacción hace rollback limpiamente.
   - El worker del outbox publica los eventos de menciones con ruteo obligatorio (mandatory), lo que requiere el binding
     de la cola durable de Notifications (DIS-368) en `discordia.events`. Si se emiten antes de que exista el binding,
     la devolución por no ser ruteable mantiene el evento en `pending`.
   - Los eventos de menciones están registrados en `DURABLE_RETRY_EVENT_TYPES`; las caídas del broker o las condiciones
     sin ruta aplican backoff sin pasar a `failed`, y se retoman automáticamente una vez que el broker
     y el binding de la cola están disponibles.

4. **Mutaciones y redacción con tombstone:**
   - **Ediciones:** Las ediciones de mensajes nunca consultan a Servers. `intersect_mentions` calcula la intersección entre
     las menciones aprobadas previamente del mensaje y los tokens presentes en el texto actualizado. Cualquier token
     agregado o reintroducido sigue siendo texto plano.
   - **Borrados:** Los tombstones de borrado de mensajes redactan las menciones a `[]`.
   - **Documentos históricos:** Los documentos sin el campo `mentions` devuelven `[]`.

## Presencia efectiva

La presencia usa el socket autenticado existente con independencia de las
suscripciones a canales y a MD. El coordinador serializa la renovación, las
observaciones y la limpieza de un socket; cada heartbeat exitoso mantiene un
único lease compartido en MongoDB. La hora del servidor fija la expiración y los
límites de actividad, mientras que el índice TTL solo recupera las filas viejas.
La preferencia privada de Users se lee en lotes acotados antes de enviar el
estado visible.
Invisible enmascara toda la actividad en vivo; una falla de Users o de MongoDB
invalida una línea base existente en lugar de asumir la preferencia automática.

Cada instancia recibe hints durables de cambios de preferencias y usa fan-out
transitorio `presence.user` para las invalidaciones de leases. Ambos son hints:
una reconciliación cada cinco segundos vuelve a leer las autoridades después de
una pérdida, una expiración o un proceso caído.
Como máximo 128 usuarios por instancia tienen listeners de hints transitorios;
las observaciones por encima de ese límite siguen recibiendo actualizaciones a
través de la reconciliación sin asignar canales ni colas adicionales en el
broker.
El escritor del socket tiene un plazo de cuatro segundos, y la revocación de una
sesión quita solo el lease del socket afectado. El contrato público de frames se
mantiene en [Infra](../../discordia-infra/docs/contracts/presence-v1.md).


## Adjuntos de mensajes privados

`AttachmentService` aplica la política de envío existente de Servers/Users sin
crear conversaciones vacías, mientras que `AttachmentRepository` es dueño de las
reservas inmutables y de las transiciones condicionales del ciclo de vida. Los
repositorios de mensajes existentes asocian los archivos en la transacción del
mensaje y preparan la limpieza durante la redacción; las purgas con barrera
retiran las referencias a los adjuntos antes de quitar el historial.
`AttachmentCleanup` resuelve las subidas inciertas y borra los bytes con leases
compartidos en MongoDB. El pequeño puerto de almacenamiento tiene adaptadores
locales de origen privado y de Cloudinary autenticado. Ningún byte de archivo
entra en MongoDB, RabbitMQ ni el sistema de archivos de Communications. Las
respuestas HTTP hacen de proxy de los originales autorizados con no-store en
lugar de exponer URLs firmadas del proveedor. Ver el
[contrato de adjuntos](message-attachments.md) mantenido para las formas del
wire, las carreras, los límites operativos, los requisitos del proveedor y el
despliegue de `0014_message_attachments`.
