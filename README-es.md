> Traducción al español de [`README.md`](README.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# discordia-notifications

Notifications contiene el modelo de persistencia PostgreSQL V1–V9, contratos de
eventos estrictos y versionados, la base acotada de la plataforma Spring Boot, proyecciones de eventos de actividad de canal, de mención
y de membresía, progreso de lectura monotónico por canal, entrega protegida de emails de
recuperación de contraseña, avisos push FCM para menciones, mensajes directos y
llamadas privadas que están sonando,
y un outbox transaccional para invalidaciones en vivo de no leídos. Las solicitudes de eliminación de canales y servidores bloquean la nueva actividad y las lecturas
antes de una limpieza acotada y de confirmaciones duraderas de finalización.
El [documento de arquitectura](docs/architecture-es.md) describe los módulos, los datos propios, los eventos, los endpoints, la readiness y la configuración.

## Requisitos

- Java 25
- PostgreSQL 17 o superior
- RabbitMQ 4
- Un servidor SMTP cuando la entrega de emails de recuperación está habilitada

## Configuración

Spring Boot lee las variables de entorno que provee el proceso; no
carga archivos `.env` automáticamente. Partí de [.env.example](.env.example).

| Variable | Valor por defecto | Propósito |
| --- | --- | --- |
| `DATABASE_CONNECT_TIMEOUT_SECONDS` | `2` | Límite de conexión a PostgreSQL |
| `DATABASE_SOCKET_TIMEOUT_SECONDS` | `2` | Límite del socket de PostgreSQL |
| `DATABASE_POOL_CONNECTION_TIMEOUT_MS` | `2000` | Límite de adquisición de Hikari |
| `DATABASE_POOL_VALIDATION_TIMEOUT_MS` | `1000` | Límite de validación de Hikari |
| `DATABASE_POOL_MAX_SIZE` | `10` | Tamaño máximo del pool de Hikari |
| `RABBITMQ_CONNECTION_TIMEOUT_SECONDS` | `2` | Límite de conexión TCP a RabbitMQ |
| `RABBITMQ_HANDSHAKE_TIMEOUT_SECONDS` | `2` | Límite del handshake nuevo de readiness |
| `SPRING_RABBITMQ_SSL_ENABLED` | `false` | Habilita TLS hacia el broker para los listeners de runtime y la sonda de readiness |
| `SMTP_CONNECTION_TIMEOUT_MS` | `2000` | Límite de conexión SMTP |
| `SMTP_READ_TIMEOUT_MS` | `2000` | Límite del saludo/respuesta SMTP |
| `SMTP_WRITE_TIMEOUT_MS` | `2000` | Límite de comandos SMTP |
| `HEALTH_READINESS_TIMEOUT_SECONDS` | `2` | Plazo total de `/readyz` |
| `SERVERS_BASE_URL` | `http://servers:8000` | URL base del proveedor Servers consultado en tiempo de solicitud |
| `COMMUNICATIONS_BASE_URL` | `http://communications:8000` | URL base del proveedor Communications consultado en tiempo de solicitud |
| `CHANNEL_READ_ENABLED` | `false` | Habilita el progreso de lectura autenticado; junto con `CHANNEL_UNREAD_ENABLED`, habilita el marcado global de todo como leído |
| `CHANNEL_UNREAD_ENABLED` | `false` | Habilita el snapshot autenticado de no leídos por servidor; junto con `CHANNEL_READ_ENABLED`, habilita el marcado global de todo como leído |
| `CHANNEL_UNREAD_DEADLINE_SECONDS` | `4` | Límite total de la operación paginada completa de visibilidad contra Servers |
| `UNREAD_LIVE_ENABLED` | `false` | Habilita la publicación de no leídos y los checkpoints; las escrituras al outbox transaccional siguen activas mientras está deshabilitada |
| `SERVERS_CHANNEL_ACCESS_PATH` | `/internal/v1/channel-access-decisions` | Ruta de decisiones de acceso de Servers |
| `COMMUNICATIONS_COMMITTED_SEQUENCE_PATH` | `/internal/v1/channel-sequence-validations` | Ruta de secuencia exacta de Communications |
| `CHANNEL_READ_CONNECT_TIMEOUT_SECONDS` | `2` | Límite de conexión al proveedor de lectura de canal |
| `CHANNEL_READ_RESPONSE_TIMEOUT_SECONDS` | `2` | Límite de respuesta del proveedor de lectura de canal |
| `CHANNEL_READ_MAX_RESPONSE_BYTES` | `16384` | Tamaño máximo del cuerpo de respuesta del proveedor |
| `CHANNEL_READ_SERVICE_AUTH_HEADER` | `X-Service-Authorization` | Header de autenticación interna configurado |
| `CHANNEL_READ_SERVICE_CREDENTIAL` | vacío | Credencial de autenticación interna, solo en runtime |
| `CHANNEL_READ_RETRY_MAX_ATTEMPTS` | `3` | Intentos por lectura al proveedor, contando el primero (1–10); `1` desactiva los reintentos |
| `CHANNEL_READ_RETRY_INITIAL_BACKOFF_MS` | `100` | Cota superior de la espera antes del primer reintento; se duplica en cada reintento posterior |
| `CHANNEL_READ_RETRY_MAX_BACKOFF_MS` | `1000` | Mayor cota superior que puede alcanzar la espera de un reintento; no menor que el backoff inicial |
| `CHANNEL_READ_BREAKER_FAILURE_THRESHOLD` | `5` | Fallas transitorias consecutivas que abren el circuit breaker de un proveedor (1–1000) |
| `CHANNEL_READ_BREAKER_OPEN_SECONDS` | `10` | Tiempo durante el cual un breaker abierto rechaza llamadas antes de dejar pasar una llamada de prueba |
| `RECOVERY_EMAIL_ENABLED` | `false` | Habilita el consumo protegido de recuperación y la entrega SMTP |
| `RECOVERY_EMAIL_FROM` | vacío | Casilla remitente, obligatoria mientras la entrega de recuperación está habilitada |
| `RECOVERY_EMAIL_LINK_BASE_URL` | `http://localhost:5173/password-recovery` | URL de entrada del cliente que se antepone al fragmento protegido del link |
| `RECOVERY_ENVELOPE_KEY_ID` | vacío | Identificador esperado de la clave dedicada de versión uno |
| `RECOVERY_ENVELOPE_KEY` | vacío | Clave AES de 32 bytes en Base64URL sin padding, solo en runtime |
| `RECOVERY_EMAIL_LEASE_SECONDS` | `30` | Límite de propiedad de cada intento de entrega de recuperación |
| `PUSH_NOTIFICATIONS_ENABLED` | `false` | Habilita las rutas push, la ingesta push y el worker de entrega FCM |
| `FCM_SERVICE_ACCOUNT_BASE64` | vacío | JSON de la cuenta de servicio de Firebase en Base64, solo en runtime; obligatorio mientras push está habilitado |
| `LOG_LEVEL` | `INFO` | Nivel de log raíz: `DEBUG`, `INFO`, `WARNING` o `ERROR`; cualquier otro valor detiene el arranque |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | sin definir | URL base de un collector OTLP/HTTP; el tracing está apagado mientras no esté definida |
| `OTEL_EXPORTER_OTLP_HEADERS` | sin definir | Pares `key=value` separados por comas, solo en runtime, enviados en cada exportación |
| `OTEL_SERVICE_NAME` | `discordia-notifications` | `service.name` de los spans exportados |
| `OTEL_TRACES_SAMPLER` | `parentbased_traceidratio` | Nombre estándar del sampler |
| `OTEL_TRACES_SAMPLER_ARG` | `1.0` | Proporción de trazas nuevas que conserva el sampler por ratio |

Todos los valores de timeout y de pool deben ser positivos. `DATABASE_RUNTIME_ROLE` es obligatorio
cuando el perfil de migración está activo; la API recibe solo las credenciales
de base de datos de runtime. `SERVER_ADDRESS` vale `127.0.0.1` por defecto en local y el
entorno Compose adyacente lo fija en `0.0.0.0`.

Render ejecuta la API con `SPRING_PROFILES_ACTIVE=production`. Ese perfil elimina
los valores locales de respaldo de las URLs de Servers, Communications y los links de recuperación;
definí `SERVERS_BASE_URL`, `COMMUNICATIONS_BASE_URL` y
`RECOVERY_EMAIL_LINK_BASE_URL` explícitamente. Mantené `CHANNEL_READ_ENABLED` deshabilitado hasta
que el productor de Communications esté deployado y verificado con Notifications. La ruta de solo lectura
`CHANNEL_UNREAD_ENABLED` se puede habilitar de forma independiente una vez que el proveedor de visibilidad de Servers
y la proyección de actividad de canal estén configurados y verificados.
El perfil de producción también habilita la frontera del gateway, así que definí la variable solo de runtime
`GATEWAY_SERVICE_AUTH_CREDENTIAL` con el mismo valor que usa Kong. El tráfico de la API pública
sin ese header se rechaza; las sondas de salud siguen siendo públicas.

## Persistencia y migración

Las seis tablas V1 y sus restricciones con nombre, índices y permisos de runtime
pertenecen a [V1__notification_schema.sql](src/main/resources/db/migration/V1__notification_schema.sql).
La migración aditiva [V2__unread_publication_outbox.sql](src/main/resources/db/migration/V2__unread_publication_outbox.sql)
agrega el outbox duradero de publicación de no leídos. La migración aditiva
[V3__server_deletion_fence.sql](src/main/resources/db/migration/V3__server_deletion_fence.sql)
agrega la barrera terminal de servidor y su outbox estable de confirmaciones.
Aplicá todas las migraciones pendientes antes de iniciar la nueva API; V2 y V3 no modifican V1.
JPA las mapea bajo
[`org.discordia.notifications.model`](src/main/kotlin/org/discordia/notifications/model/).
La API mantiene `ddl-auto: validate`, `open-in-view: false` y Flyway deshabilitado.

Ejecutá la migración antes de la API:

```bash
DATABASE_RUNTIME_ROLE=discordia_notifications_app \
  ./gradlew bootRun --args='--spring.profiles.active=migration'
```

El comando de migración del contenedor es `/app/scripts/render-migrate.sh` y debe ejecutarse
como un job separado de pre-deploy o de migración en Render antes de que arranque la API.

El perfil de migración no es HTTP, usa la identidad de migración, requiere el
nombre del rol de runtime y termina cuando Flyway finaliza. La API no crea ni
repara esquemas al arrancar.

## Eventos y JSON

Los DTOs de eventos están en
[`org.discordia.notifications.contract`](src/main/kotlin/org/discordia/notifications/contract/).
Los nombres de transporte son `snake_case`; los UUIDs son strings canónicos y los timestamps son
strings ISO-8601 en UTC. Se rechazan la coerción de escalares, los timestamps numéricos, las claves duplicadas,
el JSON sobrante al final, los identificadores mal formados y los arrays de un único valor.
Las propiedades desconocidas se siguen aceptando para campos aditivos dentro de una versión. Los cuerpos
de solicitud inválidos devuelven Problem Details HTTP 400 seguros; los media types no soportados devuelven
415 sin exponer detalles internos del parser ni del binding.

El consumer de actividad de canal implementado escucha eventos de mensaje creado en
la topología duradera de RabbitMQ. Las secuencias se transportan como strings decimales
positivos, por ejemplo "7", y siguen siendo valores Long dentro de la aplicación. Solo avanza
channel_activity cuando la secuencia entrante es mayor que la marca máxima de la fila
viva; las entregas duplicadas, más viejas o de canales eliminados no tienen efecto.
Las entregas mal formadas o en conflicto van directamente a la dead-letter queue, mientras que
las fallas transitorias de procesamiento reciben tres reintentos con demoras de 1s, 2s y 4s.

El consumer de eliminación de canales escucha `servers.channel_deleted.v1` en su
cola duradera con la misma ruta de dead-letter y el mismo calendario acotado de reintentos.
Valida el sobre de versión uno, `access_version` positivo, IDs canónicos
y timestamps UTC con `Z`. Antes de confirmar una entrega, hace commit de un tombstone
terminal en `channel_activity` que contiene el ID del evento de origen. Un replay exacto
no tiene efecto; un servidor o evento de eliminación distinto para ese canal va a dead-letter.
El tombstone impide que la actividad tardía de mensajes, el progreso de lectura por canal y
el progreso de marcar todo como leído restauren estado.

Un worker programado elimina como máximo 100 filas de `channel_reads` por transacción.
Recorre los canales bloqueados en páginas acotadas, de modo que una falla transitoria de limpieza
de un canal sigue siendo reintentable sin frenar a otros canales ni a confirmaciones completadas.
Cuando no queda ninguna, la misma transacción borra la secuencia de actividad y el timestamp del
mensaje e inserta una fila pendiente en `channel_deletion_acks`. La columna existente
`received_at` registra la finalización de la limpieza y se convierte en el
`completed_at` de la confirmación; no registra la recepción inicial de la solicitud. El publisher usa
el ID de evento de confirmación almacenado y el ID del evento de eliminación de origen, y marca la
fila como publicada solo después de un confirm acotado de RabbitMQ sin retorno por no enrutable.
Los nacks, los retornos, los timeouts y la incertidumbre de transporte dejan la fila pendiente. Un
crash después de la confirmación del broker pero antes de la actualización de estado puede volver a publicar el
mismo ID de evento, por lo que los consumers de confirmaciones deduplican por ese ID estable. El
tombstone y la confirmación quedan almacenados para que los replays sean seguros; este ciclo de vida
usa el esquema V1 existente y no agrega ninguna migración ni variable de runtime.

El consumer de eliminación de servidores escucha el evento canónico
`servers.server_deleted.v1` de Servers en
`discordia.notifications.server-deletion.v1`. Valida el fixture compartido de DIS-225,
incluido el `access_version` terminal positivo, el solicitante staff y la
hora de solicitud en UTC, y luego hace commit de un tombstone en `server_deletions` antes de confirmar
la entrega al broker. Un replay exacto no tiene efecto. La reutilización del ID de servidor o del
ID de evento de origen con datos inmutables diferentes se rechaza hacia
`discordia.notifications.server-deletion.v1.dlq`.

Cada escritor de actividad, membresía, eliminación de canal, lectura de canal y marcado de todo como leído
toma el mismo advisory lock de servidor con alcance de transacción antes de sus locks más específicos
y verifica el tombstone terminal. Así, un evento que hace commit antes de la
barrera queda habilitada para la limpieza posterior, mientras que un evento que observa la barrera
ya commiteada no puede recrear estado. El publisher de no leídos excluye los servidores con barrera de
los nuevos recorridos de publicación. El tombstone de servidor es intencionalmente permanente; no existe
una operación de restauración.

Un worker programado purga `channel_reads`, las confirmaciones de eliminación de canales,
`channel_activity`, los alcances de membresía y las filas de publicación de no leídos en lotes
seguros respecto de las FK, de como máximo 100 filas por transacción. Nunca accede a la base de datos
de otro servicio. La limpieza de un servidor no bloquea a otro servidor, y el worker
retoma desde PostgreSQL después de un reinicio del proceso. Solo cuando ya no queda ninguna proyección propia
la misma transacción habilita la confirmación estable para su
publicación como `notifications.server_state_deleted.v1`. Su payload contiene
`server_id`, el `source_event_id` exacto de la eliminación y `completed_at`. Los nacks
del publisher, los retornos, los timeouts y la incertidumbre por crash mantienen pendiente el mismo ID de confirmación,
de modo que Servers puede deduplicar la entrega at-least-once.

Los ejemplos canónicos de solicitud y de confirmación son
[server-deleted.json](src/test/resources/contracts/dis-227/server-deleted.json)
y
[server-state-deleted.json](src/test/resources/contracts/dis-227/server-state-deleted.json).
Las decisiones de concurrencia, recuperación, propiedad y despliegue están registradas en
[ADR 0002](docs/adr/0002-server-deletion-purge-es.md).

El consumer de membresía implementado escucha
`servers.membership_changed.v1` en el exchange duradero `discordia.events`
a través de `discordia.notifications.membership.v1`. Las entregas fallidas usan
`discordia.notifications.membership.v1.dlq` a través del exchange de dead-letter
compartido y la routing key de fallas. Las fallas transitorias reciben el mismo calendario acotado de
reintentos de 1s, 2s y 4s.

`access_version` ordena cada proyección de servidor/usuario. Las salidas quedan como
tombstones, y un ID de membresía más nuevo desactiva los alcances anteriores y elimina sus
`channel_reads` en la misma transacción. Los eventos duplicados y desactualizados no tienen efecto;
la reutilización de identidad y las versiones iguales en conflicto se rechazan. Los eventos de presencia no
crean filas por canal y tratan a owners y miembros comunes de la misma manera.

El `access_version` actual de Servers abarca todo el servidor. Un alcance de membresía guarda la
versión del último evento aplicado a ese miembro, por lo que el ingreso de un miembro no relacionado
puede avanzar la versión de Servers sin cambiar este alcance. La versión actual de todo el servidor
se valida cuando Notifications lee la respuesta de Servers, pero no es
un token de identidad de membresía y no tiene por qué ser igual a la versión guardada en una fila de
membresía activa.

## Marcado como leído por canal

`PUT /api/v1/notifications/servers/{server_id}/channels/{channel_id}/read-progress` acepta:

```json
{"sequence":"42"}
```

Los IDs de servidor/canal y la secuencia se validan en la frontera de transporte.
Gateway/Users son dueños de la verificación RS256, la validación de la sesión actual, la revocación
y la inyección de headers del Gateway. Notifications consume solo
`X-Discordia-User-Id`, un header provisorio de fixture de confianza del Gateway, y no
acepta identidad desde el cuerpo de la solicitud.
Una identidad de confianza ausente, mal formada o no canónica devuelve `401`.

Las solicitudes exitosas devuelven `200`:

```json
{"server_id":"00000000-0000-0000-0000-000000000002","channel_id":"00000000-0000-0000-0000-000000000004","read_sequence":"42"}
```

Notifications le consulta a Servers en `/internal/v1/channel-access-decisions` el acceso
actual y la encarnación activa de la membresía, y luego le consulta a Communications en
`/internal/v1/channel-sequence-validations` para confirmar la secuencia exacta
solicitada. La decisión de acceso de Servers sigue siendo un contrato provisorio de fixture para
DIS-150; Communications implementa aquí el contrato exacto de secuencia commiteada.
Las solicitudes salientes usan solo la credencial configurada de autenticación de servicio; no se
reenvían headers bearer del cliente, de sesión, de versión de seguridad ni del Gateway. La
única excepción es `X-Request-ID`, descripto en
[Logs, correlación de solicitudes y trazas](#logs-correlación-de-solicitudes-y-trazas).
Los chequeos externos terminan antes de la transacción de Notifications.

El progreso de lectura está acotado a exactamente un ID de membresía activa de usuario/servidor; una
encarnación de membresía más nueva no puede escribir a través de un ID anterior. Las solicitudes repetidas, iguales o
menores devuelven el `read_sequence` existente más alto sin reescribir
`read_at`. La actualización en la base de datos es condicional, por lo que el progreso nunca retrocede
y un mensaje que llega después del punto de corte visto sigue como no leído. Las respuestas usan
Problem Details sanitizados: una entrada mal formada es `400`, una falla de autenticación/contexto
es `401`, los canales inaccesibles/inexistentes/eliminados son `404`, las secuencias futuras
no commiteadas son `409`, y las fallas de sincronización con upstream o de la proyección local
son `503`.

El `access_version` de Servers abarca todo el servidor, mientras que el alcance local de membresía registra
el último evento aplicado a un miembro; Notifications valida la respuesta de Servers
pero no exige que esas versiones coincidan. La transacción bloquea y exige
exactamente un alcance activo para el mismo usuario y servidor con el ID de membresía
devuelto por Servers, luego toma el advisory lock del canal y bloquea la fila de
actividad viva existente para ese servidor. Permite que una secuencia confirmada por Communications
supere la marca máxima local guiada por eventos mientras esa proyección se pone al día. No
se crea ningún placeholder de actividad cuando la fila todavía no llegó; la solicitud falla
de forma reintentable sin mutación.

Las URLs de Servers y Communications, las rutas de los endpoints, los timeouts acotados, el límite
de respuesta y la credencial de servicio son configuración de runtime. Cuando está habilitado, la
credencial no puede estar en blanco ni contener CR/LF. Las implementaciones de proveedores ausentes o no disponibles
fallan en tiempo de solicitud con `503`; no se agregan a `/readyz`,
y Compose no agrega cadenas de dependencias de arranque. La lectura de canal sigue deshabilitada
hasta que las integraciones de Gateway, DIS-99 y DIS-150 estén deployadas y el productor de
secuencias commiteadas de Communications esté deployado y verificado con Notifications.

Kong sigue siendo la única autoridad de CORS. Este servicio no registra mapeos CORS de MVC
ni emite headers de aprobación CORS para el navegador.

## Email de recuperación de contraseña

Cuando se habilita explícitamente, Notifications consume `users.password_recovery_requested.v1`
a través de la cola duradera `discordia.notifications.recovery-email.v1`. El evento visible
contiene solo IDs, vencimiento y un sobre protegido con AES-256-GCM. El email del destinatario y el
bearer reset token de 32 bytes se autentican y descifran solo en memoria. Notifications
arma un link de cliente en texto plano con los datos de la credencial en el fragmento de la URL, lo envía con un
`Message-ID` estable derivado del evento y registra el intento y el estado terminal del job.

El job se persiste antes de la confirmación a RabbitMQ. La ingesta, la toma y la finalización usan
transacciones cortas separadas; SMTP nunca se ejecuta mientras hay una transacción de base de datos abierta. El vencimiento se
verifica en la ingesta, en la toma e inmediatamente antes de SMTP. Las transiciones terminales borran los datos
protegidos de payload/clave. Las fallas SMTP conocidas como transitorias programan cuatro reintentos gestionados por PostgreSQL después de
1s, 2s, 4s y 8s, nunca en el momento del vencimiento de la solicitud o después, y nunca más allá de cinco intentos en total. Un
worker programado y acotado toma el trabajo vencido y los leases expirados con `FOR UPDATE SKIP LOCKED`.
Los resultados SMTP mal formados, en conflicto, no autenticados, permanentes e inciertos son terminales.
Los resultados terminales detectados durante la llamada original del listener de RabbitMQ van a dead-letter. Una vez que
se persistió un reintento transitorio y se confirmó el mensaje al broker, los resultados terminales posteriores
se conservan en el historial de intentos de PostgreSQL porque ya no queda ninguna entrega viva del broker para rechazar.

Una reentrega exacta del broker observa o retoma el mismo job con huella. Un lease expirado marca
su intento abandonado como `unknown` antes de crear un intento nuevo. Esa recuperación puede duplicar un
mensaje aceptado antes de que un worker se caiga; el `Message-ID` estable ayuda a la deduplicación aguas abajo
pero no garantiza un email exactly-once. `sent` significa aceptación por SMTP y no entrega en la bandeja de entrada.
La hora de PostgreSQL es la autoridad para el vencimiento en la ingesta y antes del envío, los plazos de reintento, el trabajo vencido,
los timestamps de finalización y la propiedad de los leases entre instancias; los workers aportan duraciones de reintento, no
timestamps de reloj.

El texto plano exacto del evento, los bytes de datos autenticados, las transiciones de estado, la propiedad de auth/sesión,
las alternativas y el recorrido del código están registrados en
[ADR 0001](docs/adr/0001-recovery-email-delivery-es.md).

## Snapshot de no leídos por servidor

`GET /api/v1/notifications/servers/{server_id}/unread` devuelve el snapshot
actual del servidor:

```json
{
  "server_id": "00000000-0000-0000-0000-000000000002",
  "has_unread": true,
  "unread_channel_ids": ["00000000-0000-0000-0000-000000000004"]
}
```

Notifications le consulta a Servers los IDs actuales de canales de texto visibles en páginas de
como máximo 100. La solicitud provisoria es `POST
/internal/v1/channel-access-decisions` con `user_id`, `server_id`, `limit: 100`
y un `cursor` opaco opcional; lleva solo la credencial de servicio
configurada. Cada página permitida devuelve `server_id`, un `access_version` positivo,
un `membership_id`, los `text_channel_ids` y un `next_cursor` opcional.
Notifications completa todas las páginas antes de abrir una única transacción local
repeatable-read. Después devuelve solo la actividad viva del servidor correspondiente cuya
última secuencia es mayor que la secuencia de lectura de la membresía actual, tratando una
fila de lectura ausente como cero. Los IDs se ordenan por el string UUID canónico.

Una denegación de Servers devuelve `404`; una identidad de transporte mal formada es `400`/`401`; una respuesta
inutilizable del proveedor, el vencimiento del plazo o una proyección local de membresía inutilizable devuelven `503`. El endpoint está deshabilitado por
defecto. Producción lo habilita solo después de verificar la frontera de identidad del Gateway, el proveedor de
visibilidad de Servers y la proyección de actividad de canal; las escrituras de lectura de canal siguen siendo un
feature gate aparte.

La respuesta no se trunca. Más de 10.000 IDs de canales no leídos o una respuesta
serializada mayor a 512 KiB devuelven Problem Details `503` sanitizados con
`code: "snapshot_scope_too_large"`. El límite de bytes se verifica sobre los bytes JSON
exactos que se devuelven al llamador.

## Publicación de invalidaciones de no leídos en vivo

Notifications registra una invalidación en la misma transacción de PostgreSQL que cada
cambio commiteado en la actividad de canal, el progreso de lectura por canal, un lote de marcado de todo como leído,
la membresía o una barrera por eliminación de canal. Las escrituras sin efecto, desactualizadas o revertidas no
publican señal. El outbox agrupa cada alcance lógico: un cambio más nuevo
avanza su revisión y reemplaza su ID de publicación conservando la
época del alcance. El mensaje lleva solo metadatos de invalidación; no contiene
cuerpo de mensaje, secuencia de lectura ni credencial. El contrato de transmisión completo de la
versión uno y la decisión se mantienen en el
[contrato de notificaciones de no leídos](../discordia-infra/docs/contracts/unread-notifications-v1.md)
y en el [ADR 0006](../discordia-infra/docs/adr/0006-live-unread-notifications-es.md) de Infra.

El publisher envía mensajes persistentes al exchange de tipo topic duradero
`discordia.notifications.unread` usando las routing keys de cambio
y de checkpoint del contrato. Un único proceso de Notifications es dueño de la publicación a la vez
mediante un advisory lock de sesión de PostgreSQL. Un único hilo publisher
publica un alcance pendiente por pasada, fuera de la transacción del escritor, y sigue
mientras haya alcances pendientes. Cuando no hay nada pendiente, duerme hasta que un escritor del
mismo proceso commitee una publicación, o hasta su siguiente paso temporizado: el
checkpoint de dos segundos, o unos 300 ms después de un intento fallido para que el primer
reintento llegue a tiempo. Ya no recorre el outbox cada 250 ms. Un commit hecho por
otro proceso de Notifications no puede despertar al dueño, así que ese alcance espera
el siguiente despertar por checkpoint del dueño, como máximo dos segundos. Una nueva época del publisher
comienza después de que se vuelve a adquirir la propiedad.

El publisher espera hasta dos segundos una confirmación correlacionada de RabbitMQ.
Un ACK sin retorno se considera confirmado; el contrato también permite el retorno exacto
`NO_ROUTE` cuando no hay ninguna cola de Communications enlazada. Los NACKs, los timeouts,
los retornos inesperados y los resultados de transporte inciertos dejan pendiente el alcance cambiado o
el checkpoint.
La confirmación no prueba que Communications haya consumido el mensaje ni que un
cliente haya refrescado su snapshot. Un crash después de la confirmación del broker pero antes de la
actualización de la base de datos puede reenviar el mismo ID de publicación y revisión, así que los consumers
deben tolerar duplicados. El endpoint de snapshot de no leídos sigue siendo la autoridad.

Los plazos de reintento usan 250 ms, 1 s, 4 s, 16 s y luego 30 s con un jitter de ±20% y un
máximo de 30 segundos. Se intenta un checkpoint de origen cada dos segundos a partir de un
snapshot de PostgreSQL. Informa la época del publisher y la secuencia de heartbeat,
si todo el trabajo anterior está al día, y la antigüedad pendiente más vieja con tope en
60 segundos. Mientras siga siendo dueño de esa época del publisher, un reintento conserva el
ID y la secuencia del checkpoint. Después de cinco fallas permanentes de serialización para un
alcance, el worker confirma un checkpoint falso
antes de registrar esa revisión como enviada a dead-letter; no marca esa revisión
como publicada normalmente.

El outbox admite como máximo 100.000 alcances lógicos sin resolver. Una escritura que
crearía un nuevo alcance pendiente al llegar al límite se rechaza de forma atómica: las escrituras HTTP devuelven
un 503 sanitizado, mientras que los consumers de eventos retienen la entrega para un reintento posterior.
Los alcances pendientes existentes todavía pueden agrupar cambios más nuevos. El trabajo pendiente nunca se
purga. Los alcances retirados y resueltos se eliminan en lotes acotados después de 24 horas;
los alcances activos quedan almacenados, y una recreación posterior recibe una nueva época.

Mantené `UNREAD_LIVE_ENABLED=false` hasta que Notifications, el consumer de
Communications y la entrega en Web/Android estén deployados y verificados. Esta variable
controla solo el loop del publisher y los checkpoints; las escrituras al outbox transaccional
siguen activas. Aplicá V2 antes del nuevo runtime. Para frenar la publicación durante un rollback,
apagá el flag y conservá el esquema aditivo V2 y los metadatos pendientes.

## Marcado global de todo como leído

`POST /api/v1/notifications/read-all` marca como leída la actividad proyectada actual en
todos los canales de texto accesibles. No recibe campos en la solicitud y usa solo
el header de confianza canónico del Gateway `X-Discordia-User-Id`. Una solicitud completa
devuelve `204`; una identidad de confianza ausente, mal formada o no canónica devuelve
`401`, y las fallas del proveedor o de la proyección local devuelven Problem
Details `503` sanitizados. El servicio no emite headers de aprobación CORS.

Notifications recorre los alcances activos de membresía local con páginas keyset acotadas.
Para cada servidor primero completa la decisión paginada de visibilidad de Servers, y luego
divide los IDs de canales de texto permitidos en lotes de como máximo 100. Cada lote
bloquea y verifica el único ID de membresía activa para el mismo usuario y servidor,
captura las secuencias positivas de actividad viva del mismo servidor y avanza condicionalmente
los `channel_reads` acotados a la membresía. La actividad que llega después de esa captura
sigue como no leída; las solicitudes iguales, más viejas y repetidas conservan la secuencia más alta
y `read_at`. La respuesta de Servers con un `access_version` positivo y consistente se sigue
validando, pero su valor actual de todo el servidor no tiene por qué ser igual a la versión del evento
guardada en el alcance de este miembro.

Una denegación de Servers saltea ese servidor sin escribir. Cada lote hace commit por separado,
así que una falla posterior del proveedor o de la proyección devuelve `503` mientras que el progreso anterior
queda commiteado para un reintento seguro. La ruta existe solo cuando tanto
`CHANNEL_READ_ENABLED` como `CHANNEL_UNREAD_ENABLED` son true, y reutiliza el
fixture provisorio de visibilidad de Servers y la credencial de servicio configurada. El
proveedor real de Servers y el contrato final de identidad del Gateway siguen pendientes en
DIS-150 y DIS-99.

## Llamadas a proveedores: reintento y circuit breaker

Las tres lecturas a proveedores en tiempo de solicitud pasan por una guarda por proveedor: la
decisión de acceso a canal de Servers, la decisión paginada de visibilidad de Servers y la
validación de secuencia commiteada de Communications. Son solicitudes `POST` que solo
leen, así que enviar una dos veces no cambia nada en el proveedor.

- **Reintento.** Un intento se repite solo después de una falla transitoria: un error de conexión
  u otro error de I/O, la falta de una respuesta completa dentro del timeout del intento, o
  un status 502, 503 o 504. Cualquier otra respuesta, incluidos todos los 4xx y el 500, es
  final y se maneja como antes. Una lectura tiene como máximo
  `CHANNEL_READ_RETRY_MAX_ATTEMPTS` intentos. La espera antes del reintento *n* se elige
  de la mitad superior de `min(CHANNEL_READ_RETRY_MAX_BACKOFF_MS,
  CHANNEL_READ_RETRY_INITIAL_BACKOFF_MS × 2^(n-1))`: 50–100 ms, luego 100–200 ms
  con los valores por defecto.
- **Límite de tiempo.** Los reintentos no extienden ningún límite existente. Para la decisión
  de acceso y la validación de secuencia, todos los intentos y esperas de una lectura comparten
  `CHANNEL_READ_RESPONSE_TIMEOUT_SECONDS`; ahí un reintento solo puede seguir a una
  falla que llegó temprano, como una conexión rechazada o un 503, porque un
  timeout completo no deja tiempo. Para la lectura de visibilidad, todas las páginas, intentos y
  esperas comparten `CHANNEL_UNREAD_DEADLINE_SECONDS` (o el plazo de cuatro segundos de la
  solicitud de historial) y cada intento sigue limitado al timeout
  de respuesta; con los valores por defecto, una página que agotó el timeout se puede volver a intentar. Ningún intento
  ni ninguna espera empieza si superaría el plazo.
- **Circuit breaker.** Servers y Communications tienen un breaker cada uno, compartido
  por todos los adaptadores que llaman a ese proveedor.
  `CHANNEL_READ_BREAKER_FAILURE_THRESHOLD` fallas transitorias seguidas lo abren;
  cada intento cuenta, y una respuesta legible con cualquier otro status reinicia el
  conteo. Mientras está
  abierto, las llamadas se rechazan sin I/O de red durante
  `CHANNEL_READ_BREAKER_OPEN_SECONDS`. Después se deja pasar una llamada de prueba: una
  respuesta cierra el breaker, y una falla transitoria lo vuelve a abrir por el mismo
  tiempo. El estado está en memoria y es por proceso. Cada cambio de estado se loguea en
  `WARN` con el nombre del proveedor.

Una lectura frenada por el límite de intentos, el plazo o un breaker abierto termina en el
mismo `503` sanitizado que producía antes un proveedor no disponible; los clientes no ven ningún status,
cuerpo ni header nuevo, solo una falla más rápida mientras un breaker está abierto. El estado
del breaker no forma parte de `/readyz`. Los emisores FCM y SMTP no cambian: sus
reintentos son los calendarios almacenados descriptos en sus secciones.

## Logs, correlación de solicitudes y trazas

**Logs.** Cada línea en la salida estándar es un objeto JSON, escrito por
`JsonLogFormatter` tanto para eventos de la aplicación como del framework. Sus miembros son
`timestamp` (UTC, ISO-8601, milisegundos), `level` (`DEBUG`, `INFO`, `WARNING`,
`ERROR`), `logger`, `message` y `service` (`notifications`); luego
`request_id`, `trace_id` y `span_id` cuando están vinculados, los campos
estructurados del evento, y `exception` con el stack trace. `LOG_LEVEL` fija el
nivel raíz. Los logs llevan identificadores y resultados, nunca direcciones, tokens,
texto de mensajes ni cuerpos de solicitudes.

Cada solicitud HTTP termina con una línea `HTTP request completed` con los campos
`method`, `route` (la plantilla de ruta que coincidió, no la ruta cruda), `status` y
`duration_ms`. Es `INFO`, `ERROR` para una respuesta 5xx y `DEBUG` para `/livez`
y `/readyz`. Guardar el progreso de lectura, completar el marcado de todo como leído, cambiar el interruptor de push
o un registro de dispositivo y aceptar un email de recuperación se loguean en
`INFO`; una lectura a un proveedor que se abandona se loguea en `WARN` con su motivo,
y cada reintento y cada entrega de evento procesada en `DEBUG`.

**Correlación de solicitudes.** `RequestCorrelationFilter` toma `X-Request-ID` de
la solicitud cuando coincide con `^[A-Za-z0-9._-]{8,128}$` y, si no, genera un
UUID. El id está en cada línea de log de esa solicitud como `request_id`, se devuelve
en el header de respuesta `X-Request-ID` y se envía como `X-Request-ID` en las
llamadas a los proveedores Servers y Communications. Un mensaje publicado mientras hay un id
vinculado lo lleva como la propiedad AMQP `correlation_id`; el sobre JSON del evento
no cambia. Una entrega consumida cuyo `correlation_id` coincide con el mismo
patrón lo vincula como `request_id` para el listener, incluidos sus reintentos.
Los eventos publicados desde el outbox de no leídos y por los workers en segundo plano se envían
fuera de la solicitud y no llevan id.

**Trazas (tracing).** El tracing usa Micrometer Tracing con el SDK de OpenTelemetry y
exporta spans con OTLP sobre HTTP. Está apagado salvo que
`OTEL_EXPORTER_OTLP_ENDPOINT` (o la variable específica de trazas
`OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`) esté definida y `OTEL_SDK_DISABLED` no sea
`true`: sin un endpoint no hay SDK, ni exportador, ni spans, ni
header `traceparent` ni `trace_id` en los logs. Spring Boot mapea por sí mismo las
variables estándar `OTEL_*`; los spans se envían a `/v1/traces` bajo la
URL base. Solo se exportan trazas: los logs quedan en la salida estándar y no se envían
métricas.

Con el tracing encendido, se trazan los siguientes elementos y se unen en una traza por solicitud:

| Frontera | Instrumentación |
| --- | --- |
| HTTP entrante | Observación de servidor de Spring MVC |
| Llamadas a Servers y Communications | Cliente `micrometer-java11` para `java.net.http.HttpClient`; envía `traceparent` |
| PostgreSQL | Proxy `datasource-micrometer`: spans de conexión, consulta y result set; texto SQL sin valores de parámetros |
| RabbitMQ | Observación de Spring AMQP de publicaciones y entregas a listeners |

El cliente FCM no está instrumentado, así que ningún header de traza sale de Discordia. El
sampler por defecto conserva todas las trazas y sigue la decisión del llamador cuando la
solicitud ya pertenece a una traza.

## Workers en segundo plano

Cuatro workers solían consultar sus tablas con una demora fija durante toda la vida del
proceso: la entrega push (500 ms) y los reintentos de email de recuperación, eliminación de canales y
eliminación de servidores (1 s cada uno). Ahora cada uno corre en su propio hilo mediante
`SignalledWorkLoop`:

- Mantiene su cadencia anterior durante 60 segundos después de un motivo para esperar trabajo:
  el arranque del proceso, un consumer de eventos que termina un mensaje (`WorkSignal`) o, para
  push y email de recuperación, una ejecución que hizo algo.
- Fuera de esa ventana duerme hasta la siguiente señal y, si no, revisa cada
  30 segundos. Ese barrido encuentra trabajo encolado por otro proceso de Notifications y
  reintentos cuyo plazo es largo.

Por lo tanto, un reintento cuyo plazo cae fuera de la ventana de 60 segundos puede empezar
hasta 30 segundos tarde, y una limpieza por eliminación que necesita más de 60 segundos
de pasadas acotadas continúa con el barrido de 30 segundos salvo que llegue otro
evento. El vencimiento del historial de notificaciones es retención, no entrega, y sigue
ejecutándose cada 5 segundos. No hay configuración involucrada.

## Salud

`/livez` no depende de ninguna dependencia. `/readyz` devuelve `200 {"status":"ok"}`
solo cuando el proceso está vivo, las versiones 1 a 9 de Flyway se aplicaron con éxito, las quince
tablas de la aplicación, los pares de índices de outbox de no leídos/eliminación de servidores y los índices de limpieza de silenciados/menciones y de push están
presentes, PostgreSQL responde, un handshake nuevo y acotado con RabbitMQ tiene éxito, los
listeners de actividad de canal, eliminación de canales, eliminación de servidores, membresía, menciones, mensajes directos,
llamadas privadas y revocación de sesiones tienen consumers activos, un listener de recuperación habilitado está consumiendo y, cuando el email de recuperación está
habilitado, el intercambio de saludo/quit SMTP tiene éxito. Las fallas de dependencias,
esquema, listeners y plazos devuelven `503 {"status":"unavailable"}`.
Los recursos de la sonda se cierran en todos los casos.

Los chequeos del esquema y de los índices de V2 siguen siendo obligatorios cuando `UNREAD_LIVE_ENABLED` es
false porque todos los escritores registran en el outbox. V3 siempre es obligatorio porque
la barrera terminal de servidor protege a todos los escritores de proyecciones.

Actuator expone solo la funcionalidad de salud. El apagado es ordenado y acotado;
los virtual threads siguen habilitados y las tareas del executor de readiness se esperan durante
el apagado.

## Documentación de la API

SpringDoc genera el documento OpenAPI a partir de los controllers en runtime, con las
rutas por defecto:

| Endpoint | Proceso local | Docker Compose |
| --- | --- | --- |
| Swagger UI | `http://127.0.0.1:8080/swagger-ui/index.html` | `http://127.0.0.1:18005/swagger-ui/index.html` |
| OpenAPI JSON | `http://127.0.0.1:8080/v3/api-docs` | `http://127.0.0.1:18005/v3/api-docs` |

Los contratos asincrónicos de RabbitMQ y de eventos en vivo no forman parte de este documento;
se describen en [Eventos y JSON](#eventos-y-json) y en los
[contratos de Infra](../discordia-infra/docs/contracts/) compartidos.

## Tests

```bash
./gradlew ktfmtCheck test jacocoTestCoverageVerification --no-daemon
./gradlew build --no-daemon
docker build --tag discordia-notifications:local .
```

Para el cambio de publicación de no leídos, ejecutá la cobertura enfocada de base de datos, broker, snapshot,
roles y readiness antes de los chequeos completos del repositorio:

    java -version
    docker info --format '{{.Name}}'
    ./gradlew test --tests '*Unread*' --tests '*MigrationIntegrationTests' --tests '*PostgresRoleIntegrationTests' --tests '*Readiness*IntegrationTests' --no-daemon
    ./gradlew ktfmtCheck test jacocoTestCoverageVerification --no-daemon
    ./gradlew build --no-daemon
    docker build --tag discordia-notifications:local .
    git diff --check

Para la eliminación de servidores, incluí las suites del contrato canónico, reinicio, flujo,
rol de migración y readiness:

    ./gradlew test --tests '*ServerDeletion*' --tests '*MigrationIntegrationTests' --tests '*PostgresRoleIntegrationTests' --tests '*Readiness*IntegrationTests' --no-daemon

Las suites de integración requieren PostgreSQL 17 y RabbitMQ 4 reales; una suite salteada
porque Docker no está disponible no cuenta como verificación completada. El build también
incluye cobertura unitaria, de MVC, de mapeo, de rol de migración y de integración con Docker/Testcontainers.
La suite de integración de actividad de canal usa contenedores reales de PostgreSQL y RabbitMQ.
La cobertura del flujo de recuperación agrega procesamiento AES-GCM real y un servidor SMTP
GreenMail. El repositorio adyacente
[`discordia-infra`](../discordia-infra/README-es.md) es dueño de Compose.

## Silenciado personal de notificaciones

Los miembros actuales autenticados pueden silenciar canales de texto o servidores sin cambiar el estado de no leídos.
Aplicá `V4__notification_mutes.sql` antes de la API; la readiness requiere V1–V4. La tabla aditiva es dueña de
los silenciados acotados a la membresía y de los permisos de runtime. La eliminación de canales borra estas filas en lotes acotados;
la purga de membresía se propaga en cascada a las preferencias. Los cambios de preferencias reutilizan las invalidaciones de no leídos
específicas del destinatario. No se agregan variables de entorno ni dependencias; se reutilizan el feature gate existente
`CHANNEL_UNREAD_ENABLED` y el proveedor Servers.

Consultá el [contrato canónico](../discordia-infra/docs/contracts/notification-muting-v1.md) para
las rutas PUT, la extensión opt-in del snapshot de no leídos, la autorización, los errores, la agrupación en primer plano,
la futura propiedad de push y el rollback. Esta versión no provee entrega push del sistema operativo.

## Menciones de canal pendientes

Aplicá `V5__channel_mentions.sql` antes de iniciar este runtime. Notifications consume el
evento `communications.message_mentions_created.v1`, que conoce la membresía, y mantiene una
marca máxima monotónica de menciones por membresía de origen y canal. El GET autorizado de no leídos agrega secuencias
pendientes solo cuando `include_mentions=true`; las respuestas comunes de no leídos siguen siendo compatibles.
Leer más allá de una mención borra su indicador pendiente, mientras que el silenciado personal lo conserva.
Las invalidaciones de no leídos existentes específicas del destinatario disparan refrescos en los clientes.

El [contrato de menciones de canal](docs/contracts/channel-mentions-v1.md) define las identidades de origen,
el orden de transacciones/locks, los reintentos duraderos por retraso de la proyección, la limpieza acotada del ciclo de vida y el despliegue.
El productor de Communications debe emitir `recipients: [{user_id, membership_id}]`; su payload anterior
solo con usuario es incompatible y se rechaza hacia la DLQ de menciones. Este ajuste del productor
y la presentación en Web/Android son trabajos aparte, de prerrequisito y de cliente.

La readiness requiere V1–V7, `channel_mentions`, su índice de limpieza y el listener de menciones activo,
además del esquema y los índices de preferencias/historial descriptos más abajo.
No se agrega ninguna variable de entorno ni dependencia. Ejecutá la verificación enfocada antes de los chequeos completos:

```bash
./gradlew test --tests '*MessageMentions*' --tests '*UnreadPublicationWorkflowIntegrationTests' --no-daemon
```

Los tests enfocados requieren PostgreSQL 17 y RabbitMQ 4 reales y no consideran que un Docker no disponible
sea una verificación exitosa. El fixture canónico del productor está en
`src/test/resources/contracts/dis-368/message-mentions-created.json`.


## Preferencias personales de notificaciones

Los controles existentes de Notificaciones permiten todos los mensajes, solo menciones o ninguna alerta por
servidor/canal de texto. Los modos explícitos de canal prevalecen sobre los modos de servidor; los canales sin modo heredan.
Los silenciados totales siguen pausando todas las alertas de su alcance, conservando los modos seleccionados y los indicadores de no leídos.
Consultá el [contrato canónico de preferencias](docs/contracts/notification-preferences-v1.md) para las rutas,
ejemplos JSON, propiedad, orden, compatibilidad y despliegue. Aplicá **una migración nueva (V6)**
antes de deployar; la readiness requiere su tabla y su índice. No hay nuevas variables de entorno ni dependencias.

## Historial de menciones recientes

Aplicá **una migración nueva, V7__notification_history.sql**, fuera del arranque de la API. Agrega un registro
sin contenido de usuario/mensaje con índices de usuario/tiempo, de limpieza por servidor/canal y de vencimiento. La readiness requiere
la revisión, la tabla y los tres índices. El runtime recibe solo CRUD. No hay nuevas variables de
entorno, dependencias, eventos ni rutas del Gateway.

El sobre de menciones existente ahora conserva el ID/hora de su evento de origen a través de la misma transacción
de la aplicación. Los hechos recientes sobreviven a la lectura y a la agrupación de marcas máximas; un replay exacto almacenado no
extiende el vencimiento. Se requiere una membresía de origen activa y actual. Las marcas máximas agrupadas existentes no pueden
reconstruir audiencias anteriores, así que no se inventa ningún completado retroactivo de notificaciones.

`GET /api/v1/notifications/history` devuelve metadatos acotados y autorizados de menciones, no texto de mensajes
privados ni receipts de entrega. Reutiliza el feature gate de no leídos y la visibilidad actual de Servers antes de
volver a verificar localmente el estado de membresía/canal/servidor. Una página vacía filtrada todavía puede continuar.
El retiro de una membresía oculta las filas de inmediato; el vencimiento acotado las recupera después. Las purgas de
canal/servidor borran el historial antes de la confirmación de finalización. Conservá la limpieza que conoce V7 en un rollback.

El [contrato canónico de historial](../discordia-infra/docs/contracts/notification-history-v1.md)
define la retención de 30 días, las reglas de cursor/errores, la combinación cronológica de dos dueños en App y el despliegue junto con
Communications 0013. Ejecutá `./gradlew test --tests '*NotificationHistory*' --tests '*MessageMentions*'
--no-daemon`, luego los chequeos completos del repositorio y el build de la imagen de runtime. Las pruebas con PostgreSQL/RabbitMQ reales y
la aceptación en dispositivos instalados son evidencias distintas.

### Señal en vivo para historial nuevo

Cuando una mención inserta una entrada de historial, Notifications publica
`notifications.live_dispatch.v1` en `discordia.events` después de que la transacción
hace commit. Communications la retransmite a las sesiones conectadas de ese usuario como
`notification.history.changed`
(`discordia-infra/docs/contracts/realtime-gateway-v1.md`), y los clientes vuelven a leer el
endpoint de historial en lugar de consultarlo periódicamente. La señal nombra solo a los destinatarios
(como máximo 20 por mensaje) y no lleva ninguna entrada. Una mención reentregada no inserta
nada y no anuncia a nadie. La señal no se guarda en un outbox: no tiene un
consumer duradero, una falla del broker se loguea y nunca hace fallar la mención, y una
señal perdida se repara con la lectura que hacen los clientes cuando el socket de su sesión
se reconecta. Sin migración y sin configuración.

## Notificaciones push

Aplicá **una migración nueva, V8__push_notifications.sql**, fuera del arranque de la API. Agrega
`push_settings` (interruptor de la cuenta, encendido por defecto), `push_devices` (instalación vinculada al usuario, a la sesión del
Gateway y al token de FCM) y `push_deliveries` (una cola de vida corta, no un historial de entregas).
La readiness requiere V8, las tres tablas, sus seis índices y los listeners de mensajes directos y de
revocación de sesiones. El runtime no recibe DDL ni TRUNCATE.

Con `PUSH_NOTIFICATIONS_ENABLED=true`, los clientes autenticados por el Gateway usan
`GET|PUT /api/v1/notifications/push/settings` y
`PUT|DELETE /api/v1/notifications/push/devices/{installation_id}`. Un hecho de mención nuevo o un
evento `communications.direct_message_created.v1` (cola `discordia.notifications.direct-messages.v1`)
encola un aviso sin contenido por cada dispositivo registrado en la transacción de ingesta. Las menciones respetan
los silenciados totales y los modos todos/menciones/ninguno; cada aviso requiere el interruptor de la cuenta y se descarta después de
10 minutos. Un worker programado toma con lease las filas vencidas con `SKIP LOCKED`, vuelve a verificar esa política, envía mediante
FCM HTTP v1 con un token OAuth generado a partir de `FCM_SERVICE_ACCOUNT_BASE64` y reintenta las fallas
transitorias después de 5 s, 30 s y 2 min. `UNREGISTERED`, `INVALID_ARGUMENT` y `SENDER_ID_MISMATCH`
eliminan el registro. `users.session_revoked.v1` (cola
`discordia.notifications.session-revocations.v1`) elimina los dispositivos de la sesión revocada. Ambos
listeners corren mientras push está deshabilitado; en ese caso la ingesta no registra nada.

### Timbre de llamadas privadas

Aplicá **una migración nueva, V9__private_call_push.sql**, fuera del arranque de la API. Permite que
`push_deliveries` contenga los tipos `call` y `call_ended` y agrega las columnas anulables `call_outcome` y
`expires_at`; no agrega tablas, índices ni permisos. A partir de ahí, la readiness también requiere V9 y el
listener de llamadas privadas.

Communications publica `communications.private_call_ringing.v1` y
`communications.private_call_ring_ended.v1`; ambos están enlazados a la única cola
`discordia.notifications.private-calls.v1`, así que los eventos de una llamada normalmente llegan en orden. El timbre
encola un aviso por cada dispositivo registrado del destinatario de la llamada cuando el interruptor de la cuenta está encendido, con clave por dispositivo e
ID de llamada, y la fila se descarta una vez que pasó `ring_deadline`. El fin del timbre **reemplaza** esa fila
con el aviso de finalización, lo que también cancela un timbre que nunca se envió; un evento de timbre que llega
después de su aviso de finalización se ignora. El worker completa o reintenta una fila solo para el intento y el
tipo que tomó, así que una solicitud de timbre todavía en curso no puede eliminar el aviso que la reemplazó.

FCM recibe `Llamada entrante` en el canal de Android `discordia-calls` con una vida de 30 segundos,
luego `Llamada perdida` (cancelada, sin respuesta, quien llamaba se desconectó) o `Llamada finalizada`
(atendida o rechazada en otro dispositivo) en el canal silencioso `discordia-call-status`. Ambos usan el ID de la
llamada como tag, así que el dispositivo reemplaza el aviso de timbre por sí mismo, incluso con la app cerrada. Web recibe
los mismos hechos como mensajes solo de datos. Notifications nunca decide el estado de la llamada y no agrega
variables de entorno; se aplica el feature gate existente `PUSH_NOTIFICATIONS_ENABLED`.

El [contrato de push](../discordia-infra/docs/contracts/push-notifications-v1.md) canónico define
rutas, payloads, formas de los mensajes FCM, política y despliegue. La verificación enfocada usa
PostgreSQL/RabbitMQ reales y un stub loopback de FCM/OAuth:

```bash
./gradlew test --tests '*Push*' --tests '*FcmPushSender*' --no-daemon
```

La aceptación en Android físico y en el navegador con el proyecto real de Firebase es evidencia aparte.
