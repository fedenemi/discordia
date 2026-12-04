> Traducción al español de [`architecture.md`](architecture.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# Arquitectura de Notifications

Notifications es dueño del estado de lectura de cada usuario y de la entrega de emails y avisos
push. Concretamente, es dueño de:

- la proyección de no leídos por canal (la última secuencia de mensaje por canal y el
  progreso de lectura por membresía), las menciones pendientes y el historial de menciones
  recientes;
- los silenciados personales de notificaciones y las preferencias todos/menciones/ninguno;
- la entrega del email de recuperación de contraseña;
- los avisos push de Firebase Cloud Messaging (FCM) para menciones, mensajes directos y
  llamadas privadas que están sonando, además de los registros de dispositivos a los que se envían;
- la publicación de invalidaciones de no leídos en vivo y de las confirmaciones que
  le avisan a Servers que el estado de notificaciones de un canal o servidor eliminado ya no existe.

Notifications no es dueño de la identidad ni de las sesiones (Gateway y Users verifican al
llamador), de la membresía ni de los permisos de canal (le consulta a Servers en tiempo de solicitud),
del contenido de los mensajes, el historial ni el estado de las llamadas (Communications), de la entrega por WebSocket a los
clientes (Communications retransmite sus eventos) ni de CORS (Kong). Guarda los identificadores de otros
servicios como columnas UUID simples y nunca lee la base de datos de otro servicio.
El [README](../README-es.md) describe en detalle el comportamiento de cada funcionalidad;
este documento es el mapa.

## Fronteras de la aplicación

El servicio es un único proceso Spring Boot escrito en Kotlin. Sus paquetes están
bajo
[`src/main/kotlin/org/discordia/notifications`](../src/main/kotlin/org/discordia/notifications/):

- [`controller`](../src/main/kotlin/org/discordia/notifications/controller/)
  es la frontera HTTP: las rutas públicas y las dos sondas de salud. Valida
  la entrada de ruta, headers y cuerpo y mapea las fallas a Problem
  Details sanitizados.
- [`messaging`](../src/main/kotlin/org/discordia/notifications/messaging/)
  contiene los listeners de RabbitMQ, los publishers de RabbitMQ, las políticas de reintento
  de los listeners y los loops de los workers en segundo plano.
- [`application`](../src/main/kotlin/org/discordia/notifications/application/)
  contiene los casos de uso y los puertos (interfaces) que necesitan para almacenamiento,
  proveedores y publicación. De los otros paquetes del servicio importa solo
  `contract`.
- [`persistence`](../src/main/kotlin/org/discordia/notifications/persistence/)
  implementa los puertos de almacenamiento con `NamedParameterJdbcTemplate` y
  SQL escrito a mano contra PostgreSQL.
- [`integration`](../src/main/kotlin/org/discordia/notifications/integration/)
  implementa los puertos de proveedores: los clientes HTTP para Servers y
  Communications, el emisor SMTP, el emisor FCM y el abridor AES-GCM para
  el sobre protegido de recuperación.
- [`contract`](../src/main/kotlin/org/discordia/notifications/contract/)
  define el sobre de eventos, los nombres de tipos de eventos, los DTOs de payload y el
  codec estricto de las publicaciones de no leídos.
- [`config`](../src/main/kotlin/org/discordia/notifications/config/) conecta los
  beans, declara la topología de RabbitMQ, enlaza y valida las propiedades de
  configuración y contiene el filtro de credencial del Gateway.
- [`health`](../src/main/kotlin/org/discordia/notifications/health/) contiene
  los indicadores de readiness.
- [`model`](../src/main/kotlin/org/discordia/notifications/model/) contiene los mapeos
  de entidades JPA de las seis tablas V1. Ningún otro paquete los importa;
  Hibernate los valida contra el esquema cuando arranca la API
  (`ddl-auto: validate`).

```mermaid
flowchart LR
  kong["Kong Gateway"]
  broker[("RabbitMQ")]
  db[("PostgreSQL")]
  servers["Servers"]
  comms["Communications"]
  smtp["SMTP server"]
  fcm["FCM"]

  subgraph notifications["Notifications process"]
    controller["controller<br/>HTTP routes and probes"]
    messaging["messaging<br/>listeners, workers, publishers"]
    application["application<br/>use cases and ports"]
    persistence["persistence<br/>JDBC stores"]
    integration["integration<br/>HTTP, SMTP and FCM adapters"]
    health["health<br/>readiness indicators"]
  end

  kong -->|"/api/v1/notifications"| controller
  broker -->|"domain events"| messaging
  controller --> application
  messaging --> application
  persistence -.->|"implements ports"| application
  integration -.->|"implements ports"| application
  messaging -->|"publications"| broker
  persistence --> db
  integration -->|"access decisions"| servers
  integration -->|"sequence validation"| comms
  integration --> smtp
  integration --> fcm
  health --> db
  health --> broker
  health --> smtp
```

El mismo jar corre en dos modos. Sin el perfil `migration` es el proceso de API
y de workers. Con él, el proceso no tiene servidor web, ejecuta Flyway con
la identidad de migración y termina
([`NotificationsApplication.kt`](../src/main/kotlin/org/discordia/notifications/NotificationsApplication.kt),
[`application-migration.yaml`](../src/main/resources/application-migration.yaml),
[`scripts/render-migrate.sh`](../scripts/render-migrate.sh)).

## Datos propios

Una base de datos PostgreSQL, creada solo por las migraciones de Flyway en
[`src/main/resources/db/migration`](../src/main/resources/db/migration/). La
API corre con Flyway deshabilitado y nunca crea ni repara el esquema
([`application.yaml`](../src/main/resources/application.yaml)). Las migraciones
que crean tablas también le otorgan al rol de runtime sus privilegios sobre ellas, mediante
el placeholder `runtime_role`.

| Tabla | Migración | Propósito |
| --- | --- | --- |
| `channel_activity` | V1 | Última secuencia de mensaje por canal, y el tombstone que deja la eliminación de un canal |
| `membership_read_scopes` | V1 | Una fila por encarnación de membresía: servidor, usuario, último `access_version` aplicado, activa o removida |
| `channel_reads` | V1 | Secuencia de lectura por membresía y canal |
| `recovery_email_jobs` | V1 | Un job por evento de recuperación: payload protegido hasta el estado terminal, estado, cantidad de intentos, lease |
| `email_delivery_attempts` | V1 | Historial de intentos de cada job de recuperación |
| `channel_deletion_acks` | V1 | Confirmación a publicar una vez que se limpia el estado de un canal eliminado |
| `unread_publication_outbox` | V2 | Invalidaciones de no leídos agrupadas que esperan publicación, con metadatos de reintento y dead-letter |
| `server_deletions` | V3 | Barrera permanente para un servidor eliminado y el estado de su confirmación |
| `notification_mutes` | V4 | Silenciado de servidor o canal por membresía |
| `channel_mentions` | V5 | Secuencia de mención pendiente más alta por membresía y canal |
| `notification_preferences` | V6 | `all`, `mentions` o `none` por membresía y servidor o canal |
| `notification_history` | V7 | Registro de menciones sin contenido por usuario y mensaje, con hora de vencimiento |
| `push_settings` | V8 | Interruptor de push a nivel de cuenta |
| `push_devices` | V8 | Instalación vinculada a un usuario, a la sesión que la registró, a una plataforma (`android` o `web`) y a un token de FCM |
| `push_deliveries` | V8, V9 | Cola de vida corta de avisos a enviar; V9 agrega los tipos `call` y `call_ended` |

Las reglas de ciclo de vida de estas tablas (orden de los advisory locks, bloqueos, limpieza
acotada) están en las secciones del README
[Eventos y JSON](../README.md#events-and-json) y
[Publicación de invalidaciones de no leídos en vivo](../README.md#live-unread-invalidation-publication),
y en el [ADR 0002](adr/0002-server-deletion-purge-es.md).

## Eventos consumidos

Toda la entrada desde otros servicios llega por RabbitMQ. Notifications declara
el exchange duradero de tipo topic `discordia.events` y el exchange duradero de tipo direct
`discordia.dead-letter`
([`AmqpConfiguration.kt`](../src/main/kotlin/org/discordia/notifications/config/AmqpConfiguration.kt)),
y una cola duradera por proyección. La routing key es igual al tipo de evento;
el prefijo del tipo indica el servicio que publica.

| Tipo de evento y routing key | Cola | Efecto |
| --- | --- | --- |
| `communications.message_created.v1` | `discordia.notifications.channel-activity.v1` | Avanza `channel_activity` |
| `servers.membership_changed.v1` | `discordia.notifications.membership.v1` | Mantiene `membership_read_scopes` |
| `servers.channel_deleted.v1` | `discordia.notifications.channel-deletion.v1` | Bloquea el canal y luego limpia su estado |
| `servers.server_deleted.v1` | `discordia.notifications.server-deletion.v1` | Bloquea el servidor y luego purga su estado |
| `communications.message_mentions_created.v1` | `discordia.notifications.message-mentions.v1` | Registra menciones pendientes e historial, encola avisos push |
| `communications.direct_message_created.v1` | `discordia.notifications.direct-messages.v1` | Encola avisos push |
| `communications.private_call_ringing.v1`, `communications.private_call_ring_ended.v1` | `discordia.notifications.private-calls.v1` | Encola o reemplaza el aviso push de timbre |
| `users.session_revoked.v1` | `discordia.notifications.session-revocations.v1` | Elimina los dispositivos push de la sesión revocada |
| `users.password_recovery_requested.v1` | `discordia.notifications.recovery-email.v1` | Guarda un job de email de recuperación |

Cada cola envía a dead-letter hacia `discordia.dead-letter` con la routing key
`<queue>.failed`, que está enlazada a la cola duradera `<queue>.dlq`. Los listeners
confirman una entrega solo después de que su handler retorna. La cola de recuperación y
su listener existen solo mientras `RECOVERY_EMAIL_ENABLED` es true; los otros ocho
listeners corren siempre, y la ingesta de mensajes directos y de llamadas privadas no registra
nada mientras push está deshabilitado. Los nombres de colas y los bindings se declaran en los
archivos `*MessagingConfiguration.kt` de
[`config`](../src/main/kotlin/org/discordia/notifications/config/); los
listeners están en
[`messaging`](../src/main/kotlin/org/discordia/notifications/messaging/); los
nombres de tipos están en
[`EventEnvelope.kt`](../src/main/kotlin/org/discordia/notifications/contract/EventEnvelope.kt).
Los calendarios de reintento y el manejo de duplicados se describen en las secciones del README
[Eventos y JSON](../README.md#events-and-json),
[Email de recuperación de contraseña](../README.md#password-recovery-email) y
[Notificaciones push](../README.md#push-notifications).

## Eventos publicados

| Tipo de evento y routing key | Exchange | Cómo se envía |
| --- | --- | --- |
| `notifications.unread.changed.v1`, `notifications.unread.checkpoint.v1` | `discordia.notifications.unread` (topic duradero, declarado acá) | Persistente, desde `unread_publication_outbox`, por un único hilo publisher; solo mientras `UNREAD_LIVE_ENABLED` es true |
| `notifications.channel_state_deleted.v1` | `discordia.events` | Desde `channel_deletion_acks`, después de que se limpia el estado del canal |
| `notifications.server_state_deleted.v1` | `discordia.events` | Desde `server_deletions`, después de que ya no queda ninguna proyección propia del servidor |
| `notifications.live_dispatch.v1` | `discordia.events` | Señal no persistente enviada después de que la transacción de la mención hace commit; sin outbox, como máximo 20 destinatarios por mensaje |

Las publicaciones respaldadas por outbox se marcan como publicadas solo después de una confirmación
del publisher de RabbitMQ, así que un crash puede reenviar el mismo ID de evento almacenado y
los consumers tienen que deduplicar. En `origin/main` los consumers son Communications
para el exchange de no leídos y la señal en vivo (`app/integrations/unread.py` y
`app/integrations/live_events.py` en `discordia-communications`) y Servers
para las dos confirmaciones (`app/modules/community/community_events.py` en
`discordia-servers`). Publishers:
[`RabbitUnreadPublicationPublisher.kt`](../src/main/kotlin/org/discordia/notifications/messaging/RabbitUnreadPublicationPublisher.kt),
[`RabbitChannelStateDeletedPublisher.kt`](../src/main/kotlin/org/discordia/notifications/messaging/RabbitChannelStateDeletedPublisher.kt),
[`RabbitServerStateDeletedPublisher.kt`](../src/main/kotlin/org/discordia/notifications/messaging/RabbitServerStateDeletedPublisher.kt)
y
[`RabbitHistoryLiveCues.kt`](../src/main/kotlin/org/discordia/notifications/messaging/RabbitHistoryLiveCues.kt).

## Endpoints HTTP

### Rutas públicas

Los clientes llegan a estas rutas solo a través de Kong, que enruta
`/api/v1/notifications` a este servicio (`config/kong.yaml` en
`discordia-gateway`). Cada ruta existe solo mientras su feature gate es true
(`@ConditionalOnProperty` en su controller).

| Método y ruta | Feature gate | Sección del README |
| --- | --- | --- |
| `PUT /api/v1/notifications/servers/{server_id}/channels/{channel_id}/read-progress` | `CHANNEL_READ_ENABLED` | [Marcado como leído por canal](../README.md#per-channel-mark-read) |
| `POST /api/v1/notifications/read-all` | `CHANNEL_READ_ENABLED` y `CHANNEL_UNREAD_ENABLED` | [Marcado global de todo como leído](../README.md#global-mark-all-read) |
| `GET /api/v1/notifications/servers/{server_id}/unread` | `CHANNEL_UNREAD_ENABLED` | [Snapshot de no leídos por servidor](../README.md#per-server-unread-snapshot) |
| `PUT /api/v1/notifications/servers/{server_id}/mute`, `PUT /api/v1/notifications/servers/{server_id}/channels/{channel_id}/mute` | `CHANNEL_UNREAD_ENABLED` | [Silenciado personal de notificaciones](../README.md#personal-notification-muting) |
| `PUT /api/v1/notifications/servers/{server_id}/preference`, `PUT /api/v1/notifications/servers/{server_id}/channels/{channel_id}/preference` | `CHANNEL_UNREAD_ENABLED` | [Preferencias personales de notificaciones](../README.md#personal-notification-preferences) |
| `GET /api/v1/notifications/history` | `CHANNEL_UNREAD_ENABLED` | [Historial de menciones recientes](../README.md#recent-mention-history) |
| `GET /api/v1/notifications/push/settings`, `PUT /api/v1/notifications/push/settings` | `PUSH_NOTIFICATIONS_ENABLED` | [Notificaciones push](../README.md#push-notifications) |
| `PUT /api/v1/notifications/push/devices/{installation_id}`, `DELETE /api/v1/notifications/push/devices/{installation_id}` | `PUSH_NOTIFICATIONS_ENABLED` | [Notificaciones push](../README.md#push-notifications) |

Dos chequeos las protegen
([`GatewayServiceAuthFilter.kt`](../src/main/kotlin/org/discordia/notifications/config/GatewayServiceAuthFilter.kt)
y los controllers):

1. Cuando la frontera del Gateway está habilitada, toda solicitud bajo `/api/v1/` tiene que
   llevar la credencial del Gateway en el header configurado (nombre por defecto
   `X-Discordia-Gateway-Authorization`). La comparación es de tiempo constante y una
   discrepancia devuelve `401` con el código `invalid_gateway`. El perfil `production`
   habilita la frontera; está apagada por defecto.
2. El llamador es el UUID canónico en `X-Discordia-User-Id`, que Kong
   inyecta después de que Users validó la sesión. El registro de dispositivos también
   requiere `X-Discordia-Session-Id`. Un valor ausente o mal formado devuelve
   `401`. Ninguna ruta lee la identidad desde el cuerpo ni desde la ruta.

### Rutas internas

Notifications no expone ninguna ruta `/internal`. Los otros servicios llegan a él solo
mediante los eventos anteriores.

### Llamadas salientes

| Destino | Llamada | Usada por |
| --- | --- | --- |
| Servers | `POST` a `SERVERS_BASE_URL` + `SERVERS_CHANNEL_ACCESS_PATH` (por defecto `/internal/v1/channel-access-decisions`) | Marcado como leído (un canal) y, paginada, el snapshot de no leídos, el marcado de todo como leído, el historial, los silenciados y las preferencias |
| Communications | `POST` a `COMMUNICATIONS_BASE_URL` + `COMMUNICATIONS_COMMITTED_SEQUENCE_PATH` (por defecto `/internal/v1/channel-sequence-validations`) | Marcado como leído, para confirmar la secuencia exacta |
| FCM | Solicitud de token OAuth a la URI de tokens de la cuenta de servicio, luego `POST .../v1/projects/{project_id}/messages:send` | Worker de entrega push |
| Servidor SMTP | Un mensaje por intento de job de recuperación | Email de recuperación |

Las llamadas a Servers y Communications llevan solo la credencial de servicio, en el
header indicado por `CHANNEL_READ_SERVICE_AUTH_HEADER` (por defecto
`X-Service-Authorization`); no se reenvía ningún header del cliente. Usan timeouts acotados
de conexión y de respuesta y un tamaño de respuesta acotado, y cada llamada
termina antes de que empiece el trabajo de base de datos que depende de ella. Una falla del proveedor
es un `503` para esa solicitud y no forma parte de la readiness
([`ChannelReadHttpAdapters.kt`](../src/main/kotlin/org/discordia/notifications/integration/ChannelReadHttpAdapters.kt),
[`ChannelReadProperties.kt`](../src/main/kotlin/org/discordia/notifications/config/ChannelReadProperties.kt),
[`FcmPushSender.kt`](../src/main/kotlin/org/discordia/notifications/integration/FcmPushSender.kt),
[`SmtpRecoveryEmailSender.kt`](../src/main/kotlin/org/discordia/notifications/integration/SmtpRecoveryEmailSender.kt)).

## Trabajo en segundo plano

- El publisher de no leídos es un único hilo daemon, que se inicia solo mientras
  `UNREAD_LIVE_ENABLED` es true
  ([`UnreadPublicationConfiguration.kt`](../src/main/kotlin/org/discordia/notifications/config/UnreadPublicationConfiguration.kt)).
  Los escritores registran en el outbox corra o no.
- La entrega push, el reintento del email de recuperación, la limpieza por eliminación de canales y la
  limpieza por eliminación de servidores corren cada uno en su propio hilo mediante
  [`SignalledWorkLoop.kt`](../src/main/kotlin/org/discordia/notifications/messaging/SignalledWorkLoop.kt):
  una cadencia corta durante 60 segundos después de un motivo para esperar trabajo, y luego una espera de
  la siguiente señal con un barrido cada 30 segundos. Los workers de push y de recuperación
  existen solo mientras su funcionalidad está habilitada.
- El vencimiento del historial es una tarea `@Scheduled` con una demora fija de cinco segundos
  ([`NotificationHistoryExpiry.kt`](../src/main/kotlin/org/discordia/notifications/application/NotificationHistoryExpiry.kt)).

Las tablas de la base de datos son el registro del trabajo pendiente, así que cada worker retoma
después de un reinicio. Consultá [Workers en segundo plano](../README.md#background-workers).

## Salud y readiness

[`HealthController.kt`](../src/main/kotlin/org/discordia/notifications/controller/HealthController.kt)
sirve dos sondas públicas que devuelven `200 {"status":"ok"}` o
`503 {"status":"unavailable"}`:

- `GET /livez` informa el grupo de liveness de Actuator y no verifica ninguna dependencia.
- `GET /readyz` evalúa el grupo de readiness de Actuator dentro de
  `HEALTH_READINESS_TIMEOUT_SECONDS`; un timeout es `503`.

El grupo de readiness está listado en
[`application.yaml`](../src/main/resources/application.yaml) e implementado en
[`health`](../src/main/kotlin/org/discordia/notifications/health/):

- `schema`: PostgreSQL responde, las versiones 1 a 9 de Flyway se aplicaron con éxito, y
  existen las quince tablas anteriores y los índices requeridos.
- `rabbit`: se abre una conexión nueva, acotada y autenticada a RabbitMQ.
- `mail`: un intercambio SMTP de saludo y quit tiene éxito. Se informa como activo mientras
  el email de recuperación está deshabilitado.
- Ocho indicadores de listeners (actividad de canal, eliminación de canales, eliminación de
  servidores, membresía, menciones, mensajes directos, llamadas privadas, revocación de
  sesiones): cada listener está corriendo con al menos un consumer activo.
- `recoveryEmailListener`: el mismo chequeo mientras el email de recuperación está habilitado;
  se informa como activo mientras está deshabilitado.

Servers, Communications y FCM no están en el grupo de readiness. El apagado es
ordenado. Consultá [Salud](../README.md#health).

## Configuración

[`application.yaml`](../src/main/resources/application.yaml) es la lista completa
de variables de entorno; [`.env.example`](../.env.example) cubre un
subconjunto. Los valores por defecto y sus significados están en la tabla
[Configuración](../README.md#configuration) del README. Las variables marcadas como *secret*
se proveen solo en runtime y no tienen ningún valor utilizable commiteado.

| Área | Variables |
| --- | --- |
| Servidor HTTP | `SERVER_ADDRESS`, `SERVER_PORT` (el entrypoint del contenedor usa `PORT` como respaldo), `SPRING_PROFILES_ACTIVE` |
| Frontera del Gateway | `GATEWAY_SERVICE_AUTH_ENABLED`, `GATEWAY_SERVICE_AUTH_HEADER`, `GATEWAY_SERVICE_AUTH_CREDENTIAL` (*secret*) |
| PostgreSQL de runtime | `DATABASE_HOST`, `DATABASE_PORT`, `DATABASE_NAME`, `DATABASE_USER`, `DATABASE_PASSWORD` (*secret*), `DATABASE_CONNECT_TIMEOUT_SECONDS`, `DATABASE_SOCKET_TIMEOUT_SECONDS`, `DATABASE_POOL_CONNECTION_TIMEOUT_MS`, `DATABASE_POOL_VALIDATION_TIMEOUT_MS`, `DATABASE_POOL_MAX_SIZE` |
| PostgreSQL de migración | `DATABASE_MIGRATION_USER`, `DATABASE_MIGRATION_PASSWORD` (*secret*), `DATABASE_RUNTIME_ROLE` |
| RabbitMQ | `RABBITMQ_HOST`, `RABBITMQ_PORT`, `RABBITMQ_USER`, `RABBITMQ_PASSWORD` (*secret*), `RABBITMQ_VIRTUAL_HOST`, `RABBITMQ_CONNECTION_TIMEOUT_SECONDS`, `RABBITMQ_HANDSHAKE_TIMEOUT_SECONDS`, `SPRING_RABBITMQ_SSL_ENABLED` |
| SMTP | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD` (*secret*), `SMTP_CONNECTION_TIMEOUT_MS`, `SMTP_READ_TIMEOUT_MS`, `SMTP_WRITE_TIMEOUT_MS` |
| Progreso de lectura y no leídos | `CHANNEL_READ_ENABLED`, `CHANNEL_UNREAD_ENABLED`, `CHANNEL_UNREAD_DEADLINE_SECONDS`, `SERVERS_BASE_URL`, `SERVERS_CHANNEL_ACCESS_PATH`, `COMMUNICATIONS_BASE_URL`, `COMMUNICATIONS_COMMITTED_SEQUENCE_PATH`, `CHANNEL_READ_CONNECT_TIMEOUT_SECONDS`, `CHANNEL_READ_RESPONSE_TIMEOUT_SECONDS`, `CHANNEL_READ_MAX_RESPONSE_BYTES`, `CHANNEL_READ_SERVICE_AUTH_HEADER`, `CHANNEL_READ_SERVICE_CREDENTIAL` (*secret*) |
| Publicación de no leídos en vivo | `UNREAD_LIVE_ENABLED` |
| Email de recuperación | `RECOVERY_EMAIL_ENABLED`, `RECOVERY_EMAIL_FROM`, `RECOVERY_EMAIL_LINK_BASE_URL`, `RECOVERY_ENVELOPE_KEY_ID`, `RECOVERY_ENVELOPE_KEY` (*secret*), `RECOVERY_EMAIL_LEASE_SECONDS` |
| Push | `PUSH_NOTIFICATIONS_ENABLED`, `FCM_SERVICE_ACCOUNT_BASE64` (*secret*) |
| Salud | `HEALTH_READINESS_TIMEOUT_SECONDS` |

El perfil `production`
([`application-production.yaml`](../src/main/resources/application-production.yaml))
habilita la frontera del Gateway y elimina los valores locales por defecto de
`SERVERS_BASE_URL`, `COMMUNICATIONS_BASE_URL` y
`RECOVERY_EMAIL_LINK_BASE_URL`, así que esas tres y
`GATEWAY_SERVICE_AUTH_CREDENTIAL` tienen que estar definidas. Las combinaciones inválidas fallan en
el arranque a través de las clases de propiedades validadas en
[`config`](../src/main/kotlin/org/discordia/notifications/config/).

## Decisiones y contratos

- [ADR 0001](adr/0001-recovery-email-delivery-es.md): entrega protegida del email de recuperación
  de contraseña.
- [ADR 0002](adr/0002-server-deletion-purge-es.md): purga duradera ante la eliminación terminal
  de un servidor.
- [Menciones de canal v1](contracts/channel-mentions-v1.md) y
  [preferencias de notificaciones v1](contracts/notification-preferences-v1.md),
  propiedad de este repositorio.
- Contratos propiedad de Infra:
  [notificaciones de no leídos](../../discordia-infra/docs/contracts/unread-notifications-v1.md)
  con el [ADR 0006](../../discordia-infra/docs/adr/0006-live-unread-notifications-es.md),
  [silenciado de notificaciones](../../discordia-infra/docs/contracts/notification-muting-v1.md),
  [historial de notificaciones](../../discordia-infra/docs/contracts/notification-history-v1.md),
  [notificaciones push](../../discordia-infra/docs/contracts/push-notifications-v1.md)
  y el
  [gateway en tiempo real](../../discordia-infra/docs/contracts/realtime-gateway-v1.md)
  que retransmite la señal en vivo.
- Los ejemplos canónicos de eventos que usan los tests están en
  [`src/test/resources/contracts`](../src/test/resources/contracts/).
