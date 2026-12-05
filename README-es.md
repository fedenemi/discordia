> Traducción al español de [`README.md`](README.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# discordia-communications

Es dueño de la mensajería durable, las conexiones de clientes en tiempo real y
la señalización de las sesiones de voz. MongoDB guarda los datos de los
mensajes; la media de audio, video y pantalla viaja directamente entre los
clientes a través de WebRTC.

`discordia-servers` sigue siendo la fuente de verdad para canales, membresías y
permisos. Communications tiene que autorizar una conexión antes de admitir a un
cliente o de reenviar señalización de voz.

## Requisitos

- Python 3.13
- `uv` 0.12.5 o compatible
- MongoDB 8.0 configurado como replica set (necesario para las transacciones)

## Configuración inicial

```bash
cp .env.example .env
uv sync --locked --all-groups
```

La aplicación usa la identidad de runtime de MongoDB configurada mediante
`MONGODB_USER` y `MONGODB_PASSWORD`. Las migraciones de datos usan la identidad
separada `MONGODB_MIGRATION_USER` y `MONGODB_MIGRATION_PASSWORD`. El ejemplo
apunta al puerto de base de datos que publica `discordia-infra`; Compose
inyecta la dirección interna de la base de datos. Configurá `MONGODB_REPLICA_SET`
con el nombre de set esperado. Si se omite, el driver puede descubrir un replica
set, pero un MongoDB standalone nunca va a pasar la readiness. El Compose local
provee el nombre explícito y la configuración de conexión directa.

Render tiene que configurar `DISCORDIA_ENVIRONMENT=production`. En ese modo, el
arranque rechaza los fallbacks de dependencias locales: MongoDB tiene que
proveer un nombre de replica set con las conexiones directas deshabilitadas,
RabbitMQ tiene que estar configurado para el outbox y el consumer de
revocaciones, y a Servers se tiene que llegar mediante `SERVERS_BASE_URL` con
una credencial de servicio. También se requiere `GATEWAY_SERVICE_CREDENTIAL`
para que el origen público de Render rechace el tráfico de API y WebSocket que
saltea a Kong.
`INTERNAL_SERVICE_CREDENTIAL` se requiere por separado en producción para los
endpoints de validación de secuencias de Notifications y de destinos de reporte
de Servers; el header interno compartido por defecto es `X-Service-Authorization`.
Una credencial interna vacía rechaza todas las solicitudes.
Para un proceso local de Communications, configurá `INTERNAL_SERVICE_CREDENTIAL`
en `.env` con la credencial de servicio interna compartida; `.env.example` la
deja en blanco.
Configurá `RABBITMQ_TLS=true` cuando el broker requiera AMQPS, como el puerto TLS
de CloudAMQP; la verificación de certificados usa el almacén de confianza de la
plataforma.
Las sondas de salud siguen siendo públicas. El fan-out distribuido lo provee el
transporte RabbitMQ introducido en DIS-134.

## Migraciones de datos

Aplicá las migraciones versionadas de MongoDB antes de iniciar el servicio:

```bash
uv run python -m app.db.migrations
```

Los módulos de migración van en `app/db/migrations/versions`. La creación de
índices y las transformaciones de datos tienen que ser idempotentes y estar
versionadas junto con el código que las necesita. Ejecutá un solo proceso de
migración a la vez. La versión `0001_message_storage` crea `channel_streams`,
`messages` y `message_outbox`, con validadores estrictos y seis índices de
negocio. Las versiones aplicadas son inmutables; los cambios de esquema
necesitan una versión nueva.
La versión `0002_message_mutations` amplía el validador de `messages` para
fechas de edición opcionales, revisiones por mensaje y tombstones de borrado sin
contenido, sin reescribir los mensajes viejos. Las filas legadas se leen como
revisión cero. La versión `0003_server_deletion` crea la barrera de escritura
estricta `server_streams`, admite el acuse de recibo de la purga a nivel de
servidor en `message_outbox` y agrega los índices de purga con alcance de
servidor. Aplicá cada migración una vez con la identidad de migración antes de
deployar esta versión del servicio; `/readyz` requiere el historial ordenado
completo hasta `0017_private_call_ring_events` y todas las colecciones propias.
La versión
`0004_message_search` agrega solo los dos índices compuestos de búsqueda de
mensajes; no agrega campos ni reescribe mensajes. La readiness también requiere
sus planes de consulta utilizables. Ver el
[despliegue de la búsqueda](docs/message-search.md#storage-and-rollout) para el
requisito de reemplazo coordinado y de recuperación solo hacia adelante. El
comando de migración en una shell de desarrollo afecta solo a la base de datos
MongoDB indicada por la configuración de esa shell. Hacer merge de un branch no
lo ejecuta.

La versión `0007_moderator_deletion_audit` admite de forma aditiva al primer
moderador que borra y un ID estable de evento de auditoría en los tombstones de
mensajes ajenos, además del payload de auditoría exacto y sin contenido en
`message_outbox`. No reescribe los tombstones viejos: los borrados históricos
sin un actor retenido no se pueden reconstruir de forma segura. Aplicá la
migración antes de deployar escritores que puedan hacer commit de borrados
auditados. No hagas rollback del validador una vez que exista un tombstone o una
fila de outbox de ese tipo.

La versión `0011_message_mentions` amplía los validadores estrictos de las
colecciones `messages` y `message_outbox` (DIS-367). Agrega a los mensajes un
arreglo opcional `mentions` sin reescribir los documentos históricos, y admite
`communications.message_mentions_created.v1` en `message_outbox` con límites
estrictos de secuencia como string y de destinatarios. Deployá esta migración
antes de iniciar escritores que puedan hacer commit de menciones en canales.

Actualizar desde una API anterior al borrado de servidores requiere un
reemplazo coordinado del servicio. Una API así de vieja no reconoce
`0003_server_deletion` y deja de estar lista en cuanto esa versión queda
registrada.
Para el Compose local de Infra, programá una ventana de mantenimiento, construí
las imágenes revisadas, detené las dos instancias viejas de `communications`,
ejecutá una vez el bootstrap actualizado de MongoDB para otorgarle a la
identidad de runtime CRUD sobre `server_streams`, ejecutá exactamente un job
nuevo de `communications-migrations` y después recreá las dos instancias de la
API a partir de la misma imagen. Confirmá que ambas pasen `/readyz` antes de
habilitar el borrado de servidores. El orden de arranque normal de Compose
provee esas dependencias para un stack nuevo, pero no vuelve compatible un
deploy mixto viejo/nuevo.

Infra documenta solo el orden del Compose local; un operador tiene que definir
el corte equivalente para cualquier otro entorno antes de deployar. Después de
que `0003` quede registrada o de que exista una barrera de servidor, volver a la
imagen vieja de la API no es un rollback válido. Corregí la versión nueva hacia
adelante sin eliminar el historial de migraciones, borrar `server_streams`,
revertir validadores ni limpiar una barrera de borrado.

La versión `0012_activity_presence` crea la colección de leases
`presence_connections`, su índice de usuario/expiración y el índice TTL de
limpieza. Otorgale a la identidad de runtime acceso a la colección nueva y
ejecutá exactamente una migración antes de iniciar cualquiera de las instancias
nuevas. Detené primero las instancias más viejas: su readiness de historial
exacto rechaza la versión nueva. Repará hacia adelante en lugar de hacer
rollback del historial registrado o de borrar leases vigentes.

La versión `0015_direct_message_events` amplía solo el validador de
`message_outbox` para que un mensaje directo nuevo pueda hacer commit de su
evento push sin contenido `communications.direct_message_created.v1` sin
alcance de servidor ni de canal; los eventos de comunidad siguen requiriendo
`server_id`. No reescribe datos y no necesita ningún permiso de runtime nuevo.
Ver el [evento push de mensajes directos](docs/direct-messages.md#push-notification-event)
para el orden de despliegue (Notifications primero).

La versión `0017_private_call_ring_events` amplía solo el validador de
`message_outbox` para que una escritura de llamada pueda preparar los eventos
push sin contenido `communications.private_call_ringing.v1` y
`communications.private_call_ring_ended.v1`. No reescribe datos y no necesita
ningún permiso de runtime nuevo. Ver
[timbre en segundo plano](docs/private-calls.md#background-ringing-events) para
el orden de despliegue (Notifications primero).

La versión `0016_custom_emoji_reactions` amplía solo el validador de
`message_reactions`. Las membresías personalizadas (`emoji_key` `custom:<uuid>`)
tienen que llevar el `emoji_name` capturado; las membresías Unicode no, así que
las filas existentes siguen siendo válidas sin un backfill. Los índices y los
privilegios de runtime no cambian. Aplicala antes de iniciar escritores que
acepten reacciones con emojis personalizados, y repará hacia adelante: el
validador más viejo rechaza las filas personalizadas.

### Presencia efectiva

Los sockets autenticados usan el [contrato de presencia v1](../discordia-infra/docs/contracts/presence-v1.md)
para los heartbeats y las observaciones explícitas. `PRESENCE_IDLE_TIMEOUT_SECONDS`
es un umbral de inactividad positivo (300 por defecto); los intervalos de
heartbeat y de lease están fijos en 10 y 30 segundos. Las observaciones no se
vuelven a leer a intervalos: cada heartbeat y cada salida publica una
invalidación, y un lease expirado o el límite de inactividad se lee en el
instante en que las filas guardadas indican que ocurre. Una lectura, un listener
o una limpieza de leases fallidos se reintentan después de 5 segundos. El
servicio reutiliza `USERS_BASE_URL`, la credencial de servicio interna y la
configuración existente de RabbitMQ. Aprovisioná el binding durable de eventos
de preferencias de cada instancia antes de habilitar el publisher de Users.
Producción requiere `USERS_BASE_URL` para que la presencia pueda leer
preferencias privadas.
Los listeners de hints transitorios están limitados a 128 usuarios por
instancia; una observación que incluya a un usuario por encima de ese límite no
recibe invalidaciones para él y, en cambio, se vuelve a leer cada 5 segundos.

Ejecutá los chequeos focalizados con `uv run pytest -q tests/modules/presence` y,
en el stack aislado de MongoDB, `RUN_MONGODB_INTEGRATION_TESTS=1 uv run pytest -q tests/integration/test_presence_repository.py`.
`bash tests/integration/assert-presence-flow.sh` levanta un stack descartable de
Users, Gateway, dos Communications, MongoDB y RabbitMQ para el flujo de
presencia autenticado.

## Resiliencia de las lecturas entre servicios

Cada llamada HTTP que Communications hace a Servers y Users es una decisión de
solo lectura (acceso a canales, visibilidad, menciones, palabras prohibidas,
audiencia en vivo, existencia de la cuenta, contacto, preferencias de
actividad). Esas lecturas comparten una única política, implementada en
`app/integrations/resilience.py`:

- **Reintento.** Un error de conexión, un timeout o un HTTP 502/503/504 se
  reintenta con backoff exponencial y jitter. Cualquier otra respuesta, incluida
  toda denegación 4xx y el HTTP 500, se devuelve después de una sola solicitud.
  Una lectura nunca dura más que su presupuesto, intentos y esperas incluidos.
- **Circuit breaker.** Cada proceso mantiene un breaker para Servers y uno para
  Users. Después de la cantidad configurada de fallas transitorias consecutivas,
  el breaker se abre y las lecturas se rechazan sin enviarse. Pasado el
  intervalo de apertura, se admite una lectura como sonda: si tiene éxito, cierra
  el breaker; si falla, lo vuelve a abrir.

Una lectura que agotó sus reintentos y una lectura que rechazó el breaker
abierto terminan exactamente igual que antes terminaba una sola llamada
fallida: los chequeos de acceso booleanos deniegan, y los caminos tipados
informan `delivery_unavailable`, `message_filter_unavailable`,
`mentions_unavailable` o su equivalente existente. Nada falla abierto. Mientras
un breaker está abierto, esas respuestas llegan de inmediato en lugar de después
de un timeout, y después de que la dependencia se recupera pueden persistir hasta
`RESILIENCE_BREAKER_OPEN_SECONDS` hasta que la sonda tenga éxito. El estado del
breaker no forma parte de `/readyz`.

| Variable | Por defecto | Valores aceptados | Significado |
| --- | --- | --- | --- |
| `RESILIENCE_RETRY_MAX_ATTEMPTS` | `3` | 1 a 5 | Intentos por lectura, incluido el primero; `1` deshabilita los reintentos |
| `RESILIENCE_RETRY_BASE_DELAY_SECONDS` | `0.1` | mayor que 0, hasta 5 | Techo de la primera espera; se duplica en cada intento |
| `RESILIENCE_RETRY_MAX_DELAY_SECONDS` | `1` | al menos la base, hasta 10 | Límite superior del techo de espera |
| `RESILIENCE_RETRY_BUDGET_SECONDS` | `4` | mayor que 0, hasta 30 | Plazo estricto para una lectura; un `SERVERS_TIMEOUT_SECONDS` o `USERS_TIMEOUT_SECONDS` más largo lo reemplaza para esa dependencia |
| `RESILIENCE_BREAKER_FAILURE_THRESHOLD` | `5` | 1 a 100 | Fallas transitorias consecutivas que abren un breaker |
| `RESILIENCE_BREAKER_OPEN_SECONDS` | `10` | mayor que 0, hasta 300 | Tiempo durante el cual un breaker rechaza lecturas antes de una sonda |

Cada espera se toma de la mitad superior de su techo, así que con los valores
por defecto las dos esperas son de 0,05 a 0,1 y de 0,1 a 0,2 segundos. Los
valores inválidos detienen el arranque. Las transiciones del breaker y los
reintentos se registran en el nivel warning solo con el nombre de la dependencia
y el tipo de falla. El almacenamiento de adjuntos y el exportador de Datadog son
escrituras a proveedores y no usan esta política. Ver
[la sección de arquitectura](docs/architecture.md#inter-service-read-resilience)
para la clasificación de las llamadas y el diagrama de estados, y ejecutá
`uv run pytest -q tests/integrations/test_resilience.py` para los chequeos
focalizados.

## Observabilidad

### Logs

El proceso escribe un objeto JSON por línea en stdout. Los registros de la
aplicación, de Uvicorn (líneas de arranque y de acceso) y de las bibliotecas
usan todos el mismo formato:

```json
{"timestamp": "2026-12-04T15:02:11.482Z", "level": "INFO", "logger": "app.modules.messages.service", "message": "Message 5f0c… stored in channel 9a41… (sequence 18)", "service": "communications", "request_id": "b2f6c1d0-7d0e-4c58-9d5e-0e0f6a1c2b3d"}
```

| Miembro | Presente | Contenido |
| --- | --- | --- |
| `timestamp` | siempre | ISO-8601 UTC con milisegundos |
| `level` | siempre | `DEBUG`, `INFO`, `WARNING`, `ERROR` (o `CRITICAL` desde una biblioteca) |
| `logger` | siempre | Nombre del logger de Python |
| `message` | siempre | Mensaje formateado |
| `service` | siempre | `communications` |
| `request_id` | dentro de una solicitud, una sesión WebSocket o una entrega correlacionada del broker | Ver la correlación de solicitudes más abajo |
| `trace_id`, `span_id` | mientras haya un span de traza activo | IDs de OpenTelemetry en hexadecimal en minúsculas |
| `exception` | cuando se registró un traceback | Traceback formateado |

`LOG_LEVEL` selecciona el nivel mínimo: `DEBUG`, `INFO` (por defecto), `WARNING`
o `ERROR`, en mayúsculas. Cualquier otro valor detiene el arranque con un error
de validación.

| Nivel | Se usa para |
| --- | --- |
| `ERROR` | Una falla que impide la función, como un evento de outbox abandonado o un evento de borrado contradictorio |
| `WARNING` | Una anomalía que el servicio absorbe: una lectura reintentada, una transición del breaker, un evento mal formado descartado, una publicación fallida que se va a reintentar |
| `INFO` | Una acción rastreable en el historial: inicio y detención del proceso, sesión WebSocket abierta y cerrada, mensaje guardado, editado o borrado, mensaje directo guardado o modificado, adjunto subido, llamada privada sonando, aceptada, terminada o expirada, evento de outbox publicado, cada solicitud HTTP saliente con su estado, cada solicitud entrante |
| `DEBUG` | Contexto técnico: el tipo de cada comando WebSocket, lecturas rechazadas por un circuito abierto |

Los logs llevan solo identificadores (UUIDs), tipos de evento y resultados.
Nunca se registran el texto de los mensajes, los bytes de los adjuntos, las
credenciales, los headers de autorización ni los cuerpos de las solicitudes. Dos
reglas lo garantizan donde una biblioteca, de otro modo, los registraría: las
líneas de solicitud de Uvicorn pierden su query string, porque el texto de
búsqueda de mensajes viaja ahí, y los loggers de MongoDB, RabbitMQ, el
transporte HTTP, `urllib3` y el protocolo de Uvicorn (`uvicorn.error`) nunca
bajan de `INFO`, porque su salida `DEBUG` contiene documentos guardados,
cuerpos de mensajes, URLs firmadas, frames de WebSocket y headers del
handshake.

### Correlación de solicitudes

Kong configura `X-Request-ID` en cada solicitud proxificada y en cada handshake
de WebSocket. El servicio conserva un id recibido formado por 8 a 128 letras,
dígitos, `.`, `_` o `-`, y en otro caso genera un UUID4. El id se

- escribe como `request_id` en cada línea de log de la solicitud;
- devuelve en el header de respuesta `X-Request-ID`, también en las solicitudes
  rechazadas y en la respuesta del handshake de WebSocket;
- vincula durante toda la vida de una conexión WebSocket, así que cada línea de
  esa sesión lleva el id del handshake;
- reenvía como `X-Request-ID` en cada llamada interna a Servers y Users, repetido
  sin cambios en cada reintento;
- envía como la propiedad AMQP `correlation_id` de los eventos de fan-out en
  vivo publicados mientras se atiende la solicitud, y lo vuelve a vincular el
  proceso que los recibe. Los consumers de eventos durables vinculan un
  `correlation_id` cuando el publisher configuró uno. El sobre JSON del evento
  no cambia.

Los eventos publicados por el outbox transaccional no llevan `correlation_id`:
el worker los publica después de que terminó la solicitud, y el documento del
outbox no tiene ningún campo para el id.

### Trazas (tracing)

El tracing usa OpenTelemetry y exporta con OTLP sobre HTTP. Está apagado por
defecto: sin `OTEL_EXPORTER_OTLP_ENDPOINT` el servicio no carga ningún
exportador, no inicia ningún hilo y no hace ninguna llamada de red. Solo se usan
las variables estándar de OpenTelemetry, y se leen del entorno del proceso (no
de `.env`):

| Variable | Por defecto | Significado |
| --- | --- | --- |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | sin definir (tracing apagado) | URL base del colector OTLP/HTTP; los spans van a `<endpoint>/v1/traces` |
| `OTEL_EXPORTER_OTLP_HEADERS` | sin definir | Headers `name=value` separados por comas para el colector, como su credencial |
| `OTEL_SERVICE_NAME` | `discordia-communications` | Nombre del servicio en cada span |
| `OTEL_TRACES_SAMPLER`, `OTEL_TRACES_SAMPLER_ARG` | `parentbased_always_on` | Selección estándar del sampler |

Con un endpoint configurado, se crean spans para las solicitudes HTTP entrantes
y el handshake de WebSocket (FastAPI), las llamadas HTTPX salientes, los
comandos de MongoDB (PyMongo, sin las sentencias) y la publicación y el consumo
en RabbitMQ (aio-pika). Las llamadas HTTP salientes y los mensajes publicados
pasan entonces a llevar también el header W3C `traceparent`. Una conexión
WebSocket es un span que termina cuando se cierra el socket; sus frames no
tienen spans propios. Los gauges de negocio opcionales de Datadog son
independientes del tracing y no cambian.

```bash
OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318 uv run uvicorn app.main:app --port 8000
```

Chequeos focalizados: `uv run pytest -q tests/test_logging.py tests/test_request_context.py tests/test_tracing.py`.

## Ejecución

```bash
uv run uvicorn app.main:app --host 127.0.0.1 --port 8000
```

| Endpoint | Proceso local | Docker Compose |
| --- | --- | --- |
| Liveness | `http://127.0.0.1:8000/livez` | `http://127.0.0.1:18003/livez` |
| Readiness | `http://127.0.0.1:8000/readyz` | `http://127.0.0.1:18003/readyz` |
| OpenAPI | `http://127.0.0.1:8000/docs` | `http://127.0.0.1:18003/docs` |
| Handshake solo para desarrollo | `ws://127.0.0.1:8000/ws` | `ws://127.0.0.1:18003/ws` |

La ruta `/ws` acepta solo la identidad inyectada por Gateway, autoriza las
operaciones sobre canales a través de Servers cuando `SERVERS_BASE_URL` está
configurado, persiste los mensajes en MongoDB y distribuye los eventos en vivo a
través de RabbitMQ cuando `RABBITMQ_*` está configurado. Las URLs directas
saltean la autenticación de Gateway y son solo para diagnóstico; los clientes de
la aplicación tienen que usar el gateway.

### Configuración del servidor en vivo

La metadata del servidor tiene suscripciones `server.settings.*.v1`
independientes y de varios servidores sobre el mismo socket autenticado. Los
miembros actuales, incluidos los miembros sin roles, reciben revisiones de
configuración sin contenido desde la cola durable de cada instancia y refrescan
el detalle autoritativo por HTTP. Ver el [protocolo de configuración](docs/settings-protocol.md)
para los límites, el orden, la recuperación ante fallas, el despliegue y la
verificación aislada sobre el stack real.
Esto no agrega variables de entorno, dependencias de runtime ni migraciones.

### Navegación del servidor en vivo

La navegación del servidor también tiene una observación separada sobre `/ws`,
autorizada por membresía. Sus controles `server.navigation.*.v1` llevan solo IDs
de servidor y strings de revisión exactos; los clientes vuelven a leer Servers a
través de Gateway en lugar de calcular los permisos otorgados.
Los miembros sin roles siguen suscritos para que un rol restaurado pueda
refrescar la navegación. Reutiliza la credencial de servicio existente,
`SERVERS_*`, `RABBITMQ_*` y las colas de revocación únicas por instancia, con
independencia de la compuerta de publicación de no leídos.
Ver el [contrato de navegación](../discordia-infra/docs/contracts/server-navigation-v1.md).

La admisión de navegación también acepta el `settings_version` opcional de
Servers, como string decimal. La omisión da soporte a versiones más viejas de
Servers; las revisiones presentes inválidas y los campos extra no relacionados
siguen siendo respuestas de no disponibilidad. La navegación sigue usando solo
la revisión de acceso. El coordinador independiente de configuración requiere la
revisión de configuración e informa una no disponibilidad temporal cuando una
respuesta de una versión más vieja de Servers la omite. Deployá el parseo de
admisión compatible antes de que Servers agregue el campo.

### Actualizaciones de no leídos en vivo

El feed de no leídos en vivo usa la misma conexión `/ws` autenticada por
Gateway que el chat. Sus alcances de servidor son independientes del canal de
chat seleccionado en ese momento. Un cliente se suscribe a IDs de servidor en
páginas de como máximo 100; un socket puede mantener como máximo 500 alcances de
servidor activos. Communications toma el usuario y la sesión solo de los headers
de Gateway y chequea la visibilidad actual del canal con Servers antes de
entregar una señal. Un ID de servidor provisto por el cliente selecciona un
alcance; nunca provee la identidad de un destinatario.

Notifications sigue siendo la autoridad de los no leídos. Communications
reenvía invalidaciones, revocaciones de alcance, solicitudes de recuperación y
heartbeats del feed, pero no cantidades ni listas de canales no leídos.
`notification.ready.v1` significa que los alcances solicitados se autorizaron y
que la cola del proceso está vinculada; no significa que se haya cargado el
snapshot del cliente. Los clientes refrescan el snapshot existente de
Notifications después de una invalidación o de una solicitud de recuperación.
Los ACKs de receipt confirman que llegó un frame de control, no que terminó la
recuperación del snapshot. RabbitMQ no retiene historial de reproducción para el
cliente: después de una desconexión o de la pérdida de la cola del proceso, una
nueva suscripción autenticada arranca desde una línea base de snapshot nueva.

Cada proceso de Communications consume su propia cola exclusiva y auto-delete
desde el exchange de tipo topic durable `discordia.notifications.unread`. Los
bindings exactos son `notifications.unread.changed.v1` y
`notifications.unread.checkpoint.v1`; una cola compartida con consumidores en
competencia dejaría sin copia a los sockets de otros procesos. La cola del
proceso rechaza publicaciones nuevas al llegar a 4.096 mensajes encolados en
lugar de descartar los más viejos. Su escritor por socket agrupa hasta 64
alcances de servidor pendientes distintos y reserva un control de recuperación
para desbordes o huecos en la entrega. Un control de recuperación pausa los
controles de estado posteriores hasta el ACK de receipt. Si no se puede escribir
o no recibe ACK dentro de cuatro segundos, Communications cierra el socket.
Cuando Notifications publica checkpoints de origen, Communications reenvía
heartbeats de socket cada dos segundos. Un checkpoint de origen con más de cuatro
segundos de antigüedad marca el feed del socket como no sano e inicia una
recuperación de snapshot acotada. Un checkpoint de origen false inicia una
reconciliación de todos los alcances; el primer checkpoint posterior que indica
que se puso al día inicia una reconciliación final de todos los alcances. Cada
control de recuperación tiene su propio ACK de receipt, y el ACK sigue sin
significar que terminaron las lecturas del snapshot.

Las respuestas del feed como `ready`, `error` y `unsubscribed` también tienen un
plazo de escritura de cuatro segundos. Si un socket se traba, Communications lo
cierra y lo quita para que no pueda retener la admisión al feed indefinidamente.
En modo RabbitMQ, `/readyz` confirma que la cola del proceso y su consumer
siguen existiendo. La pérdida de la cola hace fallar la readiness, cierra los
sockets de feed existentes y dispara la recuperación del consumer antes de que
las suscripciones nuevas puedan establecer una línea base nueva. El chequeo de
readiness no requiere un checkpoint actual de Notifications. Los heartbeats de
socket también informan como no sanos el backlog de la cola local y los
callbacks del consumer pendientes o fallidos.

Si un chequeo actual con Servers hace timeout, Communications detiene la entrega
común para ese alcance de servidor hasta que una página de visibilidad nueva lo
resuelva. Una página permitida dispara una nueva invalidación del snapshot; una
pérdida de acceso confirmada revoca el alcance. Un timeout por sí solo no revoca
el acceso.

Notifications necesita permiso de escritura en el broker sobre
`discordia.notifications.unread`. Communications necesita permiso para declarar
y consumir sus colas de proceso, vincularlas a ese exchange y escribir metadata
de fallas en la cola durable `discordia.communications.unread.v1.failed`. Las
fallas del consumer se reintentan hasta cinco intentos; la cola de fallas guarda
solo un ID de evento seguro, el tipo y el código de falla durante siete días,
nunca el cuerpo del evento.

Mantené deshabilitada la compuerta `NOTIFICATIONS_UNREAD_LIVE_ENABLED` de
Notifications hasta que las versiones compatibles de Notifications,
Communications, Web y Android estén listas y DIS-273 acepte el camino completo.
Los snapshots HTTP siguen disponibles mientras la publicación en vivo está
deshabilitada. Para hacer rollback, deshabilitá la publicación en vivo antes de
revertir Communications; este cambio no agrega variables de entorno ni
migraciones a Communications. DIS-270 reutiliza la configuración existente de
`RABBITMQ_*` y `SERVERS_*`. Ver el
[contrato de no leídos v1](https://github.com/discordia-is2/discordia-infra/blob/ae630383c8287a2204487adbb9fda75be6c3a359/docs/contracts/unread-notifications-v1.md)
fijado y el [ADR 0006](https://github.com/discordia-is2/discordia-infra/blob/ae630383c8287a2204487adbb9fda75be6c3a359/docs/adr/0006-live-unread-notifications.md)
para los controles normativos, los límites y la justificación de la decisión.

### Validación de secuencias de Notifications

Notifications llama a `POST /internal/v1/channel-sequence-validations` con la
credencial compartida `X-Service-Authorization` (configurable mediante
`INTERNAL_SERVICE_AUTH_HEADER` e `INTERNAL_SERVICE_CREDENTIAL`). Su cuerpo JSON
contiene los UUIDs canónicos en minúsculas `server_id` y `channel_id` y un
`sequence` positivo como string decimal no mayor que `9223372036854775807`:

```json
{
  "server_id": "9e1d7e51-40cf-4f36-8927-c2c1b5f27530",
  "channel_id": "116eaf40-121a-42e7-91a4-e1edf32f54ba",
  "sequence": "42"
}
```

`200` devuelve `committed: true` y repite esos tres valores; `409` devuelve
`{"committed":false}`. Una entrada mal formada recibe un `422` genérico. La
respuesta no contiene contenido de mensajes. Communications chequea que el
stream del canal esté activo y pertenezca al servidor solicitado, y después
busca ese mensaje exacto dentro de una única transacción snapshot sobre el
primario de MongoDB. Un valor de marca máxima (high-water) del stream por sí
solo no puede producir un resultado positivo. El resultado describe el snapshot
de esa transacción y no es un lease contra un borrado al que se le haga commit
después. Notifications tiene que completar el chequeo de acceso del usuario con
Servers antes de llamar a este endpoint.

### Mensajes como destino de reportes de moderación

Servers llama a `POST /internal/v1/message-report-target-decisions` con la misma
credencial interna compartida para validar un destino de reporte exacto que es
un mensaje de servidor. Communications autentica antes de parsear y después lee
la barrera activa del servidor, la barrera/el alcance del canal y el mensaje
exacto no borrado en un único snapshot sobre el primario de MongoDB.
Una respuesta `200` contiene solo identificadores/metadata del servidor, el
canal, el mensaje, el autor y la creación; los destinos ausentes, borrados,
directos o que no coinciden reciben un único `404` neutral. La consulta nunca
proyecta el contenido del mensaje y no realiza ninguna mutación.
Servers chequea la membresía de quien reporta y la visibilidad del canal antes
de esta llamada. Ver el
[contrato de destinos de reportes de moderación](docs/moderation-report-targets.md)
para las formas estrictas del wire, los límites de privacidad, el despliegue y
la verificación.

### Rollback de configuración

Si hay que hacer rollback del productor de Communications, restaurá su imagen
anterior y su configuración de runtime juntas. Mantené deshabilitados los flags
`CHANNEL_READ_ENABLED` y `CHANNEL_UNREAD_ENABLED` de Notifications hasta que el
productor esté deployado y verificado con Notifications. Si la credencial
interna compartida se cambió para el despliegue, restaurá el valor anterior
correspondiente para Communications y sus consumers; esta credencial es
independiente de `GATEWAY_SERVICE_CREDENTIAL`.

Las colas en vivo de RabbitMQ son transitorias por diseño. Un cliente se
reconecta con la última secuencia de canal vista en `subscribe.after`;
Communications lee de MongoDB cualquier mensaje persistido que se haya perdido
antes de continuar con la entrega en vivo. `connected` significa que el socket
se abrió; `subscribed` significa que el canal está autorizado, recuperado y
recibiendo eventos en vivo. La recuperación reproduce los tombstones de borrado
como `message_deleted`; el historial HTTP los omite. El cursor `after` sigue las
posiciones de creación de los mensajes, así que un cliente que se reconecta
también refresca el historial actual para reconciliar ediciones o borrados de
mensajes más viejos.
Los clientes esperan `subscribed` antes de su primera lectura de historial por
HTTP.

Un autor edita el texto existente mediante `edit_message` sobre el WebSocket
autenticado, proporcionando `channel_id`, `message_id` y un `content` válido. El
emisor recibe `message_edit_ack` con el estado guardado del mensaje; los
suscriptores actuales reciben `message_updated` con el mismo estado. Cada
edición chequea el acceso actual de visualización del canal, y solo el autor
guardado puede cambiar un mensaje activo. Una publicación en vivo fallida
informa `delivery_unavailable` después del acuse de recibo durable; los
clientes que se reconectan refrescan el historial para reconciliar ediciones
más viejas que su cursor de creación.

Un autor autenticado borra un mensaje con un comando WebSocket
`{"type":"delete_message","channel_id":"<uuid>","message_id":"<uuid>"}`.
Un miembro que borra el mensaje de otro autor también necesita la decisión
actual `manage_messages`, propiedad de Servers, para ese canal. Una decisión
denegada o no disponible falla cerrada. El emisor recibe `message_delete_ack`
con un tombstone sin contenido, y los suscriptores actuales reciben
`message_deleted` con el mismo ID de mensaje, la secuencia original y la
revisión incrementada. Los destinos inexistentes, ajenos o detrás de una
barrera reciben `not_found`; la pérdida del acceso de visualización recibe
`forbidden`. Un comando autorizado repetido confirma y vuelve a publicar el
tombstone sin cambios. Los clientes deberían descartar las revisiones
duplicadas o más viejas para el mismo ID de mensaje.

Un borrado de un mensaje ajeno al que se le acaba de hacer commit también
retiene en el tombstone al primer moderador que borró, la hora del borrado y un
ID estable de evento de auditoría, e inserta una fila de outbox
`communications.message_deleted_by_moderator.v1` en la misma transacción.
El borrado propio y la reproducción de un tombstone existente no crean un
evento de auditoría. La publicación es asíncrona y se reintenta de forma
durable; se espera la reentrega por parte del broker, y Servers deduplica el ID
estable del evento. El evento nunca contiene texto de mensajes, adjuntos, datos
de perfil, tokens ni declaraciones de permisos del cliente. Ver el
[contrato de auditoría de borrados de moderación](docs/moderation-audit-events.md).

El acuse de recibo se intenta antes del fan-out transitorio, pero un emisor
desconectado no detiene la publicación hacia otras sesiones. Si el fan-out falla
después del commit en la base de datos, el emisor conectado recibe
`delivery_unavailable`; otro intento autorizado puede reintentar la publicación.
Las otras sesiones reconcilian reconectándose o refrescando el historial actual
si la entrega sigue sin estar disponible, especialmente cuando el mensaje
borrado es anterior a su cursor de secuencia de creación.

Las colas de revocación son deliberadamente distintas: cada instancia
configurada de Communications necesita su propio
`RABBITMQ_REVOCATION_QUEUE_NAME` estable. Esas colas son durables para que un
evento de logout o de remoción de membresía espere durante un reinicio temporal
del consumer. Nunca reutilices un mismo nombre de cola para dos instancias en
ejecución, porque RabbitMQ repartiría los eventos entre ellas en lugar de darles
a ambas una copia para hacer cumplir las restricciones.

## Contrato y recuperación del borrado de servidores

Communications consume el sobre canónico `servers.server_deleted.v1` desde
`discordia.events` tanto en su cola de trabajo compartida como en cada cola de
revocación local del proceso. El payload estricto v1 es:

```json
{
  "id": "<deletion-event-uuid>",
  "type": "servers.server_deleted.v1",
  "occurred_at": "<timezone-aware-date-time>",
  "payload": {
    "server_id": "<uuid>",
    "access_version": 1,
    "requested_by_user_id": "<staff-user-uuid>",
    "requested_at": "<timezone-aware-date-time>"
  }
}
```

El consumer por instancia registra de inmediato una barrera terminal en memoria,
persiste la misma barrera en `server_streams`, quita las suscripciones de texto,
los alcances de notificaciones, los participantes de voz y los observadores de
ese servidor, y envía a los sockets afectados un `error` con
`code: "server_deleted"` y `server_id`. Las salidas de voz usan
`reason: "server_deleted"`. El socket autenticado sigue siendo usable para los
servidores no relacionados. Las nuevas admisiones de chat, notificaciones y voz
chequean tanto la autoridad actual de Servers como la barrera terminal
local/durable.

El worker compartido borra las filas de `messages`, `channel_streams` y las
filas obsoletas de `message_outbox` propiedad de Communications en lotes de 500.
Nunca escribe en la base de datos de otro servicio. Después de verificar que
esos alcances estén vacíos, registra de forma atómica la finalización de la
purga y este evento de outbox:

```json
{
  "id": "<stable-communications-ack-uuid>",
  "type": "communications.server_history_deleted.v1",
  "occurred_at": "<purge-completion-date-time>",
  "payload": {
    "server_id": "<uuid>",
    "deletion_event_id": "<incoming-envelope-id>",
    "purged_at": "<purge-completion-date-time>"
  }
}
```

La reentrega del broker y el reinicio del proceso retoman desde la barrera
durable. Reproducir el mismo evento entrante conserva el ID del acuse de recibo
y rearma o reconstruye su fila de outbox después de la retención; un ID de
evento distinto para un servidor que ya tiene barrera es una contradicción del
contrato. Los acuses de recibo de borrado reintentan la publicación transitoria
indefinidamente con backoff acotado. La recuperación es solo hacia adelante: no
limpies una barrera ni restaures datos purgados.

Ver `docs/architecture.md` y `docs/adr/0001-peer-to-peer-webrtc.md` antes de
agregar comportamiento en tiempo real.

## Reacciones a mensajes de canales

Las reacciones con emojis Unicode estándar y con emojis personalizados del
servidor usan la conexión `/ws` autenticada existente y aparecen con conteos
personalizados en el historial HTTP. Ver el [contrato de reacciones](docs/message-reactions.md)
para los comandos, los errores, el orden de revisiones, la recuperación, los
permisos y la verificación sobre el stack real.
Aplicá `0008_message_reactions` después de `0007_moderator_deletion_audit`,
reconciliá el rol de runtime de MongoDB acotado de Infra y reemplazá las dos
instancias viejas juntas. No se requieren variables de entorno nuevas; las
imágenes viejas rechazan el nuevo historial de migraciones.
Los emojis personalizados requieren además `0016_custom_emoji_reactions` y una
versión de Servers que sirva `POST /internal/v1/custom-emoji-decisions`.

## Búsqueda de mensajes del servidor

Los miembros autenticados pueden buscar mensajes de canales de texto por texto
literal, por autor o por ambos mediante
`GET /api/v1/messages/servers/{server_id}/search`. Cada página usa la
visibilidad actual de Servers y devuelve resultados del más nuevo al más viejo
con un cursor opaco. Ver el [contrato de búsqueda v1](docs/message-search.md)
para la respuesta mínima, la semántica de coincidencia, los chequeos de
permisos, la migración de índices y la prueba en runtime.
La integración en Web/Android consume este contrato del backend por separado.

## Tests

```bash
uv run ruff check .
uv run ruff format --check .
uv run pytest --cov=app --cov-report=term-missing
```

Prepará el replica set aislado y RabbitMQ usando la
[configuración de tests de Infra](../discordia-infra/README.md#integration-tests).
Desde la raíz del workspace de Discordia, levantá las dependencias de test y
hacé el bootstrap de la base de datos:

```bash
docker compose --env-file discordia-infra/.env.test -f discordia-infra/compose.test.yaml up -d --wait communications-db-test rabbitmq-test
docker compose --env-file discordia-infra/.env.test -f discordia-infra/compose.test.yaml run --rm communications-db-bootstrap-test
```

Los tests cargan
`../discordia-infra/.env.test` por defecto, o `TEST_DATABASE_ENV_FILE` cuando
está definido, con el prefijo de variables `COMMUNICATIONS_`. Requieren un
nombre de base de datos que termine en `_test` en `127.0.0.1:57018` y usan el
replica set `discordia_communications_test_rs`. Proveé credenciales de
runtime/migración que coincidan. Los tests modifican datos aislados; nunca los
reemplaces por la configuración de desarrollo.

Después ejecutá:

```bash
TEST_DATABASE_ENV_FILE=/absolute/path/to/discordia-infra/.env.test RUN_MONGODB_INTEGRATION_TESTS=1 RUN_RABBITMQ_INTEGRATION_TESTS=1 uv run pytest tests/integration
```

La aserción de múltiples instancias de Infra es la verificación end-to-end
mantenida a través de Users, Gateway, dos procesos de Communications, MongoDB y
RabbitMQ reales.

Para verificar el evento de borrado por moderador contra un checkout real y
compatible de Servers sin cambiar el stack de desarrollo:

```bash
bash scripts/assert-moderation-audit-live.sh \
  /absolute/path/to/discordia-infra \
  /absolute/path/to/discordia-servers
```

## Señalización de voz

Las llamadas privadas 1 a 1 usan un ciclo de vida `call.*.v1` separado sobre el
mismo `/ws`, con membresía al MD, decisiones de contacto de Users, metadata de
llamadas compartida en MongoDB y rutas personales de RabbitMQ. Ver el
[contrato de llamadas privadas](docs/private-calls.md) y el
[ADR de coordinación](docs/adr/0006-private-call-coordination-es.md). Aplicá una
migración nueva, `0010_private_calls`, después de reconciliar los permisos de
runtime acotados de Infra; no se requieren variables de entorno ni paquetes
nuevos. La UI de Web/Android y la aceptación de audio real siguen siendo trabajo
aparte. Verificá el control del backend con
`bash tests/integration/assert-direct-flow.sh --private-calls --database-tests`.

El `/ws` existente acepta los comandos `voice_join`, `voice_leave`,
`voice_signal` dirigido, `voice_set_microphone` y, para observadores,
`voice_watch` / `voice_unwatch`. Leé [el protocolo](docs/voice-protocol.md) y
la [decisión sobre las salas](docs/adr/0003-transient-voice-rooms-es.md). Servers
tiene que soportar `connect_voice` y `speak`; sin ambas decisiones actuales, la
voz falla cerrada.
Deployá el contrato de silenciamiento temporal de Servers antes que
Communications. Servers sigue siendo la autoridad para `send_messages` y
`speak`, mientras que Communications consume `servers.permissions_changed.v1` a
través de su cola de revocación durable y por instancia existente. El evento es
un hint de invalidación, no un otorgamiento de permisos: su consumer valida el
sobre y vuelve a consultar a Servers por los participantes de voz locales
afectados. Por lo tanto, los eventos duplicados, demorados y fuera de orden no
pueden crear una cache de autorización local. El texto sigue volviendo a
chequear `send_messages` en cada comando; un envío denegado devuelve
`forbidden` sin cerrar el socket autenticado.

Un ingreso o una señal denegados devuelven `voice_forbidden`. Si un nuevo
chequeo actual retira a un participante activo, emite `voice_left` con
`reason: "access_revoked"`, actualiza el roster de la sala y deja intactos el
socket, las suscripciones de texto y las observaciones autorizadas. Recuperar el
acceso nunca vuelve a unir automáticamente: el cliente tiene que emitir un nuevo
`voice_join`. Los observadores, en cambio, requieren `view_channels` sobre un
canal de voz y reciben rosters actuales de IDs sin unirse.

Este trabajo no agrega variables de entorno, dependencias ni migraciones.
Reutiliza la configuración existente de `SERVERS_*` y `RABBITMQ_*` y el
`RABBITMQ_REVOCATION_QUEUE_NAME` único requerido para cada instancia de
Communications en ejecución.
Hacer rollback de Communications quita la invalidación inmediata de la voz
activa y la compuerta de `speak`, pero Servers sigue denegando los envíos de
texto nuevos a través de su decisión actual existente. El control de la voz
termina en el ciclo de vida de la sala y la señalización WebRTC: la media entre
peers es directa entre clientes, así que este servicio no puede probar que un
cliente modificado haya dejado de transmitir audio por una conexión peer ya
negociada.
Las declaraciones de micrófono usan `voice_set_microphone` y los rosters
transitorios existentes; los clientes controlan las pistas de audio reales. Ver
[la decisión sobre el micrófono](docs/adr/0005-own-microphone-state-es.md).
Ver [las decisiones sobre observadores](docs/adr/0004-authorized-voice-observers-es.md).

Ejecutá `RUN_RABBITMQ_INTEGRATION_TESTS=1 uv run pytest tests/integration/test_voice_fanout.py tests/integration/test_realtime_fanout.py`
contra el broker aislado para verificar el descubrimiento, la oferta/respuesta/ICE,
el cambio de sala, la revocación y la entrega durable de los cambios de acceso
de Servers.

`bash tests/integration/assert-voice-flow.sh` crea un stack descartable con
Users, Gateway, Servers y dos instancias de Communications reales. Chequea sus
bindings de voz distintos en el broker, intercambia señales sintéticas, suspende
y reactiva el servidor a través del límite de confianza de identidad de staff,
verifica la expulsión de texto y voz, y confirma que el historial de mensajes
retenido vuelve a poder leerse. Usa el stack temporal declarado en
`tests/integration/voice-stack.compose.yaml`; esto es necesario porque el
archivo compose de test compartido ahora contiene solo dependencias. Requiere un
checkout de Servers con `connect_voice`, `speak` y el contrato de suspensión de
DIS-229. No prueba la media WebRTC audible, que sigue siendo una verificación
del cliente.

Ejecutá `VOICE_FLOW_PROBE=voice_observers_probe.py bash tests/integration/assert-voice-flow.sh`
para la verificación real de observadores. Los fixtures descartables de la base
de datos de Servers quitan `connect_voice` conservando la visibilidad y después
quitan la visibilidad: esto demuestra la observación sin admisión y la limpieza
después de perder el rol. Se chequean dos bindings de voz de Communications,
junto con la presencia inicial vacía, el ingreso remoto, el cambio de sala, los
canales inaccesibles y de texto, y el logout. Los deploys existentes no cambian.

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
El [contrato compartido](../discordia-infra/docs/contracts/global-metrics-v1.md)
y la [guía de Datadog](../discordia-infra/docs/observability/datadog.md) definen
los períodos, la cobertura, la configuración del proveedor y la aceptación
integrada con Gateway.

## Métricas de actividad del servidor

`GET /api/v1/messages/servers/{server_id}/metrics` lee los totales exactos de
miembros activos y de mensajes enviados después de una decisión de
administración de Servers recién obtenida. La lectura en primer plano usa el
POST sin cuerpo `/activity` sobre el alcance de ese servidor; la participación
en texto y en voz también registra actividad. Los contadores por servidor/día
comparten la transacción del mensaje; las observaciones comparten la barrera
terminal del servidor. La purga terminal quita los hechos con alcance de
servidor mientras que los agregados globales se conservan. Ver el
[contrato de métricas del servidor](../discordia-infra/docs/contracts/server-metrics-v1.md).
Aplicá una migración nueva (`0006_server_metrics`) y reconciliá el rol de
runtime de Infra antes de iniciar imágenes compatibles. No hace falta ninguna
variable de entorno nueva.

### Actividad del servidor para staff

El staff global lee la misma respuesta con
`GET /api/v1/messages/admin/servers/{server_id}/metrics?start_date=...&end_date=...`
para los expedientes de investigación. La autoridad es el flag
`X-Discordia-Is-Staff` confirmado por Gateway, así que no hace falta ninguna
decisión de administración de Servers ni membresía. Los headers de staff
ausentes o no canónicos devuelven `401`, quien no es staff `403`, los períodos
inválidos `422` y las fallas de la base de datos `503`, todos con
`Cache-Control: no-store`. Communications no es dueño de la existencia de los
servidores: un servidor desconocido se lee como actividad cero, y Backoffice se
apoya en el expediente de Servers para la existencia. No se agrega ninguna
migración, variable de entorno ni ruta de Gateway; el prefijo existente
`/api/v1/messages` lo cubre.

## Cambios de permisos de canal en conexiones abiertas

Servers es dueño de los overrides de roles por canal. Cada proceso de
Communications vuelve a chequear las suscripciones de texto locales, los
participantes de voz y los observadores cuando llega el aviso existente de
permisos cambiados. Un canal denegado se retira sin terminar el login ni los
canales no relacionados. Cada evento de texto en vivo protegido también le
consulta a Servers el acceso actual, así que un aviso demorado no puede
conservar un otorgamiento viejo. Una falla del proveedor detiene esa suscripción
y requiere una recuperación nueva en lugar de saltear mensajes. Una decisión que
ya está en curso puede completarse con su snapshot anterior.

Acá no se agrega ninguna variable de entorno, migración, dependencia ni
topología de broker. Deployá Servers/el esquema compatibles y las dos instancias
de Communications antes de habilitar los editores de canales. Ver el
[contrato](../discordia-servers/docs/contracts/channel-role-overrides-v1.md) de
Servers y la [decisión](../discordia-servers/docs/adr/0011-channel-role-overrides-es.md).

Verificá sesiones reales de Users, Gateway, los dos procesos de Communications y
el aislamiento de canales sin cambiar el runtime de desarrollo:

```bash
bash scripts/assert-channel-overrides-live.sh /absolute/path/to/discordia-infra /absolute/path/to/discordia-servers
```

## Mensajes directos privados

El WebSocket autenticado soporta `dm.send.v1`, ediciones del autor y redacción
con tombstone, con listado/historial HTTP solo para participantes bajo
`/api/v1/messages/direct-conversations`. El primer mensaje crea el par de forma
atómica; los reintentos que coinciden nunca duplican un mensaje, una secuencia
ni un conteo global.
Ver el [contrato de MD v1](docs/direct-messages.md) para ejemplos del wire,
errores privados, recuperación finita al reconectar, publicación transitoria y
requisitos de integración de los clientes.

Aplicá **una migración nueva**, `0009_direct_messages`, después de reconciliar
los permisos de runtime de Infra sobre `direct_conversations` y
`direct_messages`. Configurá `USERS_BASE_URL` (el origen interno de Users) y
reutilizá `INTERNAL_SERVICE_CREDENTIAL` e `INTERNAL_SERVICE_AUTH_HEADER`;
`USERS_TIMEOUT_SECONDS` vale 2 segundos por defecto.
Deployá los endpoints compatibles de Users de existencia de cuenta y de decisión
de contacto dirigido antes de habilitar los envíos privados. Communications le
consulta a Users antes de cada mensaje nuevo, incluso en una conversación ya
establecida; un bloqueo deniega esa dirección sin ocultar el historial, mientras
que desbloquear permite el siguiente envío. Una URL de Users ausente o una
decisión incierta deja los MD no disponibles mientras la mensajería en canales
continúa.
Ejecutá `bash tests/integration/assert-direct-flow.sh --database-tests` para una
sonda de aceptación aislada con Users/Gateway/dos instancias/MongoDB/RabbitMQ
reales. La integración de la UI dentro de la superficie de MD y el control de
bloqueos en las llamadas privadas siguen siendo aparte.

### Filtrado de palabras prohibidas en canales

Los envíos y las ediciones en canales consultan el snapshot actual de palabras
prohibidas de Servers después de la autorización del canal. La coincidencia usa
NFC, case folding y NFC otra vez, y las letras, los números y las marcas Unicode
forman palabras completas. Los acentos siguen siendo significativos y el
contenido guardado no cambia. Las listas vacías permiten los mensajes. Tanto los
owners como los miembros están sujetos a la misma política.

Los errores WebSocket `forbidden_word` y `message_filter_unavailable` incluyen
`channel_id` y, o bien `client_message_id` (envío), o bien `message_id`
(edición). No contienen ni la palabra que coincidió ni la lista. El socket queda
abierto; el cliente puede reintentar manualmente. Una autorización o un filtro
de Servers no disponibles bloquean la escritura.
Un reintento de envío idempotente confirmado devuelve su mensaje existente antes
de leer una lista nueva cuando el payload coincide con el mensaje guardado. El
contrato de almacenamiento existente retiene solo el contenido actual: después
de una edición o un borrado no puede validar el payload de creación original,
así que un reintento así falla la validación del payload. Un snapshot del filtro
no puede ser atómico con una actualización concurrente de Servers, así que una
actualización puede aplicar al siguiente intento.

Ejecutá `bash tests/integration/assert-forbidden-words-flow.sh` para un flujo
aislado con Servers, Gateway, MongoDB y RabbitMQ reales, incluidas la caída y la
recuperación.

Deployá Servers con el endpoint interno compatible de palabras prohibidas antes
de esta versión de Communications. Esta funcionalidad no agrega variables de
entorno ni migraciones.

### Menciones en canales

Los mensajes de canales soportan menciones de usuarios, de roles y de
`@everyone` (DIS-367). Communications extrae los tokens canónicos `<@UUID>`,
`<@&UUID>` y la palabra independiente en minúsculas `@everyone` en orden de
aparición, deduplicando los destinos por tipo e ID. Las formas excluidas como
`correo@everyone.com` y `@@everyone` siguen siendo texto plano. Los mensajes con
más de 20 destinos de mención distintos fallan de inmediato la validación de
entrada con `validation_error` antes de escribirse.

Los envíos nuevos con destinos de mención consultan a Servers en
`POST /internal/v1/channel-mention-decisions` con la identidad de sesión de
quien llama, el ID del servidor y el ID del canal, reutilizando la configuración
del cliente, la credencial y el timeout de Servers. Las decisiones permitidas se
persisten en MongoDB bajo
`mentions: [{kind: "user" | "role" | "everyone", target_id: "<uuid>" | null}]`.
Las decisiones marcadas como `plain_text` dejan el token como texto plano en el
mensaje sin registrar un ítem de mención.
Una respuesta `404 {"allowed": false}` rechaza el envío con `forbidden`. Si
Servers hace timeout, devuelve un estado HTTP inesperado o provee un payload
inválido, Communications responde con `mentions_unavailable` (incluyendo
`channel_id` y `client_message_id`), deja el WebSocket abierto y le permite al
cliente reintentar con el mismo ID. Los reintentos idempotentes confirmados
saltean la resolución de menciones.

Cuando Servers devuelve pares de usuario/membresía destinatarios (hasta 1.000
UUIDs distintos), la misma transacción de MongoDB hace commit de forma atómica
del mensaje, la fila de outbox estándar `communications.message_created.v1` y
una fila de outbox adicional `communications.message_mentions_created.v1` hacia
`discordia.events`. El evento de menciones lleva solo metadata: `server_id`,
`channel_id`, `message_id`, `sequence` como string decimal y
`recipients: [{user_id, membership_id}]`. Si las menciones aprobadas resuelven a
una audiencia vacía, las menciones se guardan pero no se crea ningún evento de
outbox de menciones.

El procesador del outbox publica `communications.message_mentions_created.v1`
con ruteo obligatorio (mandatory). Communications requiere confirmar el binding
durable de Notifications (DIS-368) en `discordia.events` antes de habilitar el
tráfico de menciones en canales. Si Communications emite antes de que exista el
binding de la cola de Notifications, RabbitMQ devuelve el evento no ruteable y
el procesador del outbox lo mantiene en `pending` con backoff exponencial. Como
las menciones están configuradas para reintento durable, agotar la cantidad
máxima de intentos durante una caída del broker o períodos sin ruta nunca marca
el evento como `failed`; el worker del outbox retoma la publicación
automáticamente una vez que el broker y el binding se restauran.

Las ediciones de mensajes conservan solo la intersección entre las menciones
aprobadas previamente y los tokens de mención presentes en el texto de
reemplazo; los tokens agregados o reintroducidos siguen siendo texto plano sin
consultar a Servers. El borrado de un mensaje redacta las menciones a `[]`. Los
mensajes históricos sin el campo `mentions` devuelven `[]`. La purga de un canal
borra tanto los eventos de outbox de mensajes como los de menciones.

Ejecutá `bash tests/integration/assert-mentions-flow.sh` para una sonda de
aceptación aislada con Servers (DIS-366), Gateway, WebSocket, MongoDB y
RabbitMQ reales.

La audiencia de las menciones tiene en cuenta la membresía en todo el comando de
envío, el outbox BSON y el evento JSON. Los UUIDs canónicos en minúsculas de
usuario/membresía y la unicidad de ambas identidades se validan antes de la
persistencia. La respuesta legada sin resolver, que tiene solo usuarios, falla
cerrada. La migración `0011_message_mentions` define el validador que tiene en
cuenta la membresía; sigue siendo la migración de desarrollo pendiente, no una
versión de esquema extra. Las membresías de origen nunca se recalculan en la
publicación ni en el reintento de envío.
Ver el [contrato del consumer](../discordia-notifications/docs/contracts/channel-mentions-v1.md)
de Notifications y el fixture canónico para el evento de la versión uno y el
snapshot opt-in que usa la sonda integrada.


### Actividad privada recibida reciente

La migración 0013_notification_history agrega un índice de
destinatario/hora/mensaje para la lectura acotada de metadata
GET /api/v1/messages/direct-conversations/recent-activity. El centro de
notificaciones puede listar los hechos recibidos entre conversaciones sin copiar
texto privado ni recorrer todos los historiales.
Ver [el contrato de mensajes directos](docs/direct-messages.md#recent-received-metadata)
para la privacidad, los cursores, la readiness, el reemplazo coordinado y el
rollback. Migraciones nuevas acá: exactamente 1 (0013); variables de
entorno/dependencias nuevas: ninguna. El runner aislado del flujo directo
chequea la nueva ruta solo para destinatarios a través de Gateway real y los dos
procesos de Communications.

### Adjuntos de mensajes privados

Los envíos en canales y en MD aceptan hasta cinco archivos JPEG/PNG/WebP/PDF, de
como máximo 10 MiB cada uno.
El [contrato de adjuntos](docs/message-attachments.md) define la reserva/subida,
las descargas autorizadas, los reintentos, la limpieza, ejemplos para clientes y
la verificación. Reconciliá el rol de runtime de Infra y ejecutá **una
migración**, `0014_message_attachments`, con los escritores viejos detenidos
antes de reemplazar las dos instancias. Compose provee almacenamiento local
privado; producción usa el grupo completo de credenciales de Cloudinary de
Communications.
