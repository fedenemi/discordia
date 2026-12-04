> Traducción al español de [`c4-model.md`](c4-model.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# C4 model

Los diagramas de arquitectura de Discordia siguen el [C4 model](https://c4model.com): contexto,
contenedores y componentes. Esta página contiene el nivel de contexto y el nivel de componentes
de los cuatro servicios backend. El nivel de contenedores es el diagrama de
[Arquitectura del sistema](system-architecture-es.md).

| Nivel | Pregunta que responde | Dónde |
| --- | --- | --- |
| 1. Contexto | ¿Quién usa Discordia y de qué sistemas externos depende? | [Más abajo](#nivel-1-contexto-del-sistema) |
| 2. Contenedores | ¿Qué partes deployables existen y cómo se comunican? | [Arquitectura del sistema](system-architecture-es.md) |
| 3. Componentes | ¿Qué módulos forman cada servicio backend? | [Users](#users), [Servers](#servers), [Communications](#communications), [Notifications](#notifications) |

Los diagramas describen el código fuente de cada repositorio en `origin/main` al 2026-12-04.
Los nombres de los componentes son los nombres de paquetes o módulos de ese código. La propia
documentación de cada servicio sigue siendo la autoridad sobre sus detalles internos; esta página es el
índice de ellos a nivel de todo el sistema. Las decisiones detrás de la estructura están en [los ADRs](adr/), en particular
[lenguajes y frameworks del backend](adr/0016-backend-languages-and-frameworks-es.md),
[tecnología de base de datos por servicio](adr/0012-database-technology-per-service-es.md),
[consistencia entre servicios](adr/0013-cross-service-consistency-es.md) y
[llamadas internas sincrónicas](adr/0014-synchronous-internal-calls-es.md).

## Nivel 1: contexto del sistema

```mermaid
flowchart TB
  member(["Miembro<br/>Se registra, se une a servidores de comunidad y los administra,<br/>chatea, entra a canales de voz y llamadas privadas"])
  staff(["Staff de la plataforma<br/>Suspende cuentas y servidores, declara incidentes,<br/>lee métricas de uso"])
  peer(["Otros miembros"])

  discordia["Discordia<br/>Cliente web, app de Android y Backoffice<br/>API gateway y cuatro servicios backend<br/>con sus bases de datos y su message broker"]

  google["Identidad de Google<br/>Firma la prueba de un inicio de sesión con Google"]
  smtp["Servidor de correo SMTP<br/>Entrega el email de recuperación de contraseña"]
  fcm["Firebase Cloud Messaging<br/>Entrega los avisos push de Android"]
  cloudinary["Cloudinary<br/>Almacena avatares, imágenes de servidores<br/>y adjuntos de mensajes"]
  datadog["Datadog<br/>Gauges de uso diarios y dashboard"]
  stun["Servidor STUN<br/>Descubrimiento de la dirección pública para WebRTC"]

  member -->|"Clientes web y Android"| discordia
  staff -->|"Backoffice"| discordia
  member <-.->|"Audio, video y pantalla, peer to peer"| peer
  member -.->|"Descubrimiento de direcciones ICE"| stun

  discordia -->|"Verifica pruebas de inicio de sesión con Google"| google
  discordia -->|"Envía el email de recuperación"| smtp
  smtp -.->|"Email"| member
  discordia -.->|"Avisos push sin contenido, opcionales"| fcm
  fcm -.->|"Notificación del sistema operativo"| member
  discordia -->|"Sube, lee y elimina medios, si está configurado"| cloudinary
  discordia -.->|"Gauges diarios, opcional"| datadog
  staff -.->|"Dashboard embebido firmado, opcional"| datadog

  classDef person fill:#e7f0ff,stroke:#3465a4,color:#183153;
  classDef system fill:#e6f4ea,stroke:#287a45,color:#153b24;
  classDef external fill:#f1f1f1,stroke:#6b6b6b,color:#2b2b2b;
  class member,staff,peer person;
  class discordia system;
  class google,smtp,fcm,cloudinary,datadog,stun external;
```

Las aristas sólidas siempre forman parte del flujo que nombran. Las aristas punteadas son opcionales,
están deshabilitadas por defecto o no pasan por un servidor de Discordia.

### Personas

| Persona | Usa | Notas |
| --- | --- | --- |
| Miembro | Cliente web y app de Android | Incluye a los visitantes que se registran, inician sesión, recuperan una contraseña o abren una invitación. Los owners, administradores y moderadores de servidores son miembros con roles en un servidor, no un tipo de cuenta aparte |
| Staff de la plataforma | Backoffice | Una cuenta con el flag global de staff que posee Users. La autoridad del staff es independiente de cualquier rol de servidor |

### Sistemas externos

Solo se listan los sistemas a los que llama el código fuente. La segunda columna nombra cada
contenedor que integra a cada uno.

| Sistema | Integrado por | Qué cruza el límite | Activo cuando |
| --- | --- | --- | --- |
| Identidad de Google | Users (`app/modules/identity/federation/google.py`) | Users obtiene las claves de firma públicas de Google y verifica el ID token que obtuvo un cliente. No se guarda ningún token de Google | El login con Google está configurado |
| Servidor de correo SMTP | Notifications (`integration/SmtpRecoveryEmailSender.kt`) | Email de recuperación de contraseña con un link de restablecimiento | `NOTIFICATIONS_RECOVERY_EMAIL_ENABLED` es true. El Compose local usa Mailpit |
| Firebase Cloud Messaging | Notifications (`integration/FcmPushSender.kt`) | Avisos sin contenido de menciones, mensajes directos y timbre de llamadas privadas, a dispositivos Android registrados | `PUSH_NOTIFICATIONS_ENABLED` es true; por defecto es false |
| Cloudinary | Users (avatares), Servers (íconos, banners, emojis personalizados), Communications (adjuntos de mensajes) | Bytes de imágenes y archivos. Los clientes leen las imágenes públicas directamente; los adjuntos se sirven solo a través de Gateway | El servicio dueño tiene su grupo completo de credenciales de Cloudinary. Si no, el Compose local usa su propio origen de imágenes |
| Datadog | Users, Servers, Communications (`app/integrations/datadog.py`); Backoffice embebe un dashboard | Gauges diarios de uso agregado sin identificadores de usuarios ni de mensajes; un embed firmado por Users para el staff | Opcional; consultá la [configuración de Datadog](observability/datadog.md) |
| Servidor STUN | Clientes web y Android (`discordia-app/packages/shared/src/voice/iceServers.ts`) | Solicitudes ICE para descubrir una dirección pública. Por defecto se usa un servidor STUN público de Google; un valor definido en tiempo de build puede reemplazar la lista | Canales de voz y llamadas privadas |

No aparecen en el diagrama: Mercado Pago y PayPal son los proveedores de pago elegidos
([ADR 0015](adr/0015-payment-providers-es.md)), pero todavía ningún servicio los llama. Las
bases de datos y RabbitMQ son contenedores dentro de Discordia, no sistemas externos; dónde
se alojan es una cuestión de deploy.

## Nivel 2: contenedores

Consultá el diagrama y las reglas de límites en [Arquitectura del sistema](system-architecture-es.md).
Los diagramas de componentes de abajo abren los cuatro contenedores de servicios de ese diagrama.

## Nivel 3: componentes

Todos los diagramas de componentes usan las mismas convenciones: las cajas dentro del límite del servicio
son paquetes o módulos del código fuente; las cajas de afuera son contenedores vecinos o sistemas
externos; las flechas sólidas son llamadas sincrónicas o lecturas y escrituras; las flechas punteadas son
eventos asíncronos.

Gateway, los clientes y el Backoffice documentan su propia estructura:
[Gateway](../../discordia-gateway/docs/architecture-es.md),
[Web](../../discordia-app/apps/web/docs/architecture-es.md),
[Android](../../discordia-app/apps/mobile/docs/architecture-es.md) y
[Backoffice](../../discordia-backoffice/docs/architecture-es.md).

### Users

Python y FastAPI, en `discordia-users/app`. Autoridad sobre los detalles internos:
[arquitectura de Users](../../discordia-users/docs/architecture-es.md).

```mermaid
flowchart TB
  gateway["Kong Gateway"]
  communications["Communications"]

  subgraph users["Users"]
    uCore["core<br/>Composición, configuración, health,<br/>chequeos de credenciales de Gateway e internas"]
    uAccounts["identity/accounts<br/>Registro y directorio de cuentas"]
    uSessions["identity/sessions<br/>Login, refresh, logout,<br/>validación de la sesión actual"]
    uFactors["identity/pin · identity/two_factor ·<br/>identity/federation<br/>PIN, TOTP e inicio de sesión con Google"]
    uRecovery["identity/recovery<br/>Solicitudes de recuperación y restablecimiento de contraseña"]
    uAdmin["identity/administration ·<br/>identity/metrics<br/>Acciones del staff sobre cuentas y métricas de uso"]
    uBlocks["identity/blocks<br/>Bloqueos dirigidos y decisiones de contacto"]
    uProfile["profile<br/>Perfiles, avatares, estado personalizado,<br/>preferencia de actividad"]
    uStatus["platform_status<br/>Incidentes declarados por el staff"]
    uPublishers["Publishers del outbox<br/>recuperación, sesiones, perfil, en vivo"]
    uDb["db<br/>Sesiones y activación del outbox"]
    uIntegrations["integrations<br/>RabbitMQ, almacenamiento de imágenes, Datadog"]
  end

  postgres[("PostgreSQL de Users")]
  broker["RabbitMQ"]
  storage["Cloudinary u<br/>origen de imágenes local"]
  google["Identidad de Google"]

  gateway -->|"Rutas públicas /api/v1"| uCore
  gateway -->|"Validación de sesión"| uSessions
  communications -->|"Existencia de cuentas"| uAccounts
  communications -->|"Decisiones de contacto"| uBlocks
  communications -->|"Preferencias de actividad"| uProfile
  uFactors -->|"Verificar la prueba de inicio de sesión"| google
  uProfile -->|"Subida de avatar"| uIntegrations
  uIntegrations --> storage
  uDb --> postgres
  uPublishers -->|"Reclamar filas del outbox"| uDb
  uPublishers -.->|"Eventos users.*.v1"| uIntegrations
  uIntegrations -.-> broker
```

| Componente | Código fuente | Responsabilidad |
| --- | --- | --- |
| core | `app/core` | Construye la aplicación, carga la configuración, expone health y verifica las credenciales de Gateway y de servicios internos |
| identity/accounts | `app/modules/identity/accounts` | Registro con su primera sesión; la lectura interna de existencia de cuentas |
| identity/sessions | `app/modules/identity/sessions` | Login, refresh, logout, la validación de la sesión actual que llama Gateway y la revocación de sesiones |
| identity/pin, two_factor, federation | `app/modules/identity/pin`, `two_factor`, `federation` | Sesiones con PIN vinculadas al dispositivo, desafíos TOTP y códigos de recuperación, inicio de sesión con Google y vinculación de cuentas |
| identity/recovery | `app/modules/identity/recovery` | Aceptación de solicitudes de recuperación, trabajo de email protegido y restablecimiento de contraseña |
| identity/administration, metrics | `app/modules/identity/administration`, `metrics` | Búsqueda de cuentas, suspensión y reactivación por parte del staff; métricas globales de actividad y el embed firmado de Datadog |
| identity/blocks | `app/modules/identity/blocks` | La lista de bloqueos de quien llama y la decisión interna de contacto |
| profile | `app/modules/profile` | Perfil propio y perfiles públicos, validación de avatares, estado personalizado y la preferencia manual de actividad |
| platform_status | `app/modules/platform_status` | Incidentes que el staff publica y resuelve y que leen los clientes con sesión iniciada |
| Publishers del outbox | `identity/recovery/publisher.py`, `identity/sessions/publisher.py`, `profile/publisher.py`, `app/modules/live` | Publican las filas confirmadas de `identity_outbox`: trabajo de email de recuperación, revocaciones de sesión, cambios de preferencias y señales en vivo |
| db | `app/db` | Engine, sesiones acotadas a cada operación y la conexión `LISTEN` que despierta a los publishers al hacer commit |
| integrations | `app/integrations` | Publisher de RabbitMQ con confirmaciones, adaptadores de almacenamiento de imágenes de Cloudinary y local, exportador opcional de Datadog |

### Servers

Python y FastAPI, en `discordia-servers/app`. El código de negocio es un solo paquete,
`app/modules/community`; los componentes de abajo son grupos de sus módulos. Autoridad
sobre los detalles internos: [arquitectura de Servers](../../discordia-servers/docs/architecture-es.md).

```mermaid
flowchart TB
  gateway["Kong Gateway"]
  communications["Communications"]
  notifications["Notifications"]

  subgraph servers["Servers"]
    sCore["core<br/>Composición, configuración, health,<br/>chequeo de la credencial de Gateway"]
    sCommunity["Servidores y navegación<br/>Creación, configuración, categorías,<br/>canales, ordenamiento"]
    sMembership["Membresía e invitaciones<br/>Ingresos, salidas, lecturas de miembros"]
    sRoles["Roles y permisos<br/>Roles, jerarquía, overrides por canal"]
    sModeration["Moderación<br/>Silenciamientos, expulsiones, bans, reportes,<br/>registro de auditoría, palabras prohibidas"]
    sLifecycle["Propiedad y ciclo de vida<br/>Transferencias, suspensión, eliminación"]
    sStaff["Staff y métricas<br/>Directorio, legajos, métricas de uso"]
    sCatalogs["Menciones y emojis<br/>Opciones de mención, catálogo de emojis"]
    sInternal["Proveedor de decisiones internas<br/>Respuestas de acceso, mención, audiencia, emojis,<br/>métricas y lista de palabras"]
    sEvents["Eventos de comunidad<br/>Publisher del outbox, eventos en vivo,<br/>consumer de receipts y auditoría"]
    sDb["db<br/>Sesiones, alcances de transacción,<br/>activación del outbox"]
    sIntegrations["integrations<br/>RabbitMQ, cliente de Communications,<br/>almacenamiento de imágenes, Datadog"]
  end

  postgres[("PostgreSQL de Servers")]
  broker["RabbitMQ"]
  storage["Cloudinary u<br/>origen de imágenes local"]

  gateway -->|"Rutas públicas /api/v1/servers"| sCore
  communications -->|"Decisiones internas"| sInternal
  notifications -->|"Acceso y visibilidad de canales"| sInternal
  sInternal --> sRoles
  sModeration -->|"Objetivo del reporte"| sIntegrations
  sIntegrations -->|"Objetivo del reporte de mensaje"| communications
  sCommunity -->|"Subida de ícono"| sIntegrations
  sIntegrations --> storage
  sDb --> postgres
  sEvents -->|"Reclamar filas del outbox"| sDb
  sEvents -.->|"Eventos servers.*.v1"| sIntegrations
  sIntegrations -.-> broker
  broker -.->|"Receipts de purga y eliminaciones de moderadores"| sEvents
```

| Componente | Código fuente en `app/modules/community` salvo indicación | Responsabilidad |
| --- | --- | --- |
| core | `app/core` | Construye la aplicación, carga la configuración, expone health y autentica la identidad reenviada por Gateway |
| Servidores y navegación | `router.py`, `service.py`, `repository.py`, `server_icons.py`, `settings*.py`, `ordering*.py` | Creación de servidores con ícono, configuración y medios, categorías, canales de texto y de voz, y su orden manual |
| Membresía e invitaciones | `invitations.py`, `memberships.py`, `membership_*.py`, `member_reads*.py`, `mutual_servers*.py` | Política y canje de invitaciones, salida voluntaria, lecturas de miembros y del roster, comunidades en común |
| Roles y permisos | `roles.py`, `role_repository.py`, `channel_permission*.py`, `access_repository.py` | Catálogo de roles, jerarquía, asignación, overrides por canal y la autoridad actual calculada a partir de ellos |
| Moderación | `moderation*.py`, `kicks_router.py`, `bans_router.py`, `reports*.py`, `forbidden_words*.py` | Silenciamientos temporales, expulsión, bans, reportes y su revisión, el registro de auditoría y la lista de palabras prohibidas |
| Propiedad y ciclo de vida | `ownership_transfers*.py`, `suspension*.py`, `server_deletion*.py` | Propuestas y transiciones de propiedad, suspensión por parte del staff, eliminación terminal y su operación retenida |
| Staff y métricas | `administration*.py`, `investigation*.py`, `metrics*.py`, `server_metrics*.py` | Directorio de servidores y legajos para el staff, conteos globales de creación, métricas de membresía por servidor |
| Menciones y emojis | `mention_options*.py`, `custom_emojis*.py` | Páginas del selector de menciones y el catálogo de emojis personalizados |
| Proveedor de decisiones internas | `internal_router.py` y las rutas internas de `custom_emojis_router.py`, `forbidden_words_router.py`, `server_metrics_router.py` | Las respuestas de solo lectura que piden otros servicios, listadas en el [ADR 0014](adr/0014-synchronous-internal-calls-es.md) |
| Eventos de comunidad | `community_events.py`, `live_events.py` | Publica las filas confirmadas de `community_outbox`, registra los eventos en vivo orientados al cliente y consume los receipts de purga y los eventos de auditoría de eliminaciones de moderadores |
| db | `app/db` | Engine, sesiones, el alcance repeatable-read y la conexión `LISTEN` que despierta al publisher |
| integrations | `app/integrations` | Transporte de RabbitMQ, el cliente de Communications para objetivos de reportes, adaptadores de almacenamiento de imágenes, exportador opcional de Datadog |

### Communications

Python y FastAPI, en `discordia-communications/app`. Autoridad sobre los detalles internos:
[arquitectura de Communications](../../discordia-communications/docs/architecture-es.md).

```mermaid
flowchart TB
  gateway["Kong Gateway"]
  serversSvc["Servers"]
  usersSvc["Users"]
  notifications["Notifications"]

  subgraph comms["Communications"]
    cCore["core<br/>Composición, configuración, health,<br/>chequeos de credenciales de Gateway e internas"]
    cRealtime["realtime<br/>Comandos WebSocket, registro de conexiones,<br/>entrega en vivo"]
    cVoice["realtime/voice · calls<br/>Salas de voz, llamadas privadas,<br/>señalización WebRTC"]
    cRelays["Relays de realtime<br/>Navegación, configuración, feed de no leídos,<br/>socket de sesión, presencia"]
    cMessages["messages<br/>Historial de canales, ediciones, eliminación,<br/>reacciones, búsqueda, menciones, filtro de palabras"]
    cDirect["messages/direct<br/>Conversaciones privadas"]
    cAttachments["attachments<br/>Reserva, subida, descarga, limpieza"]
    cPresence["presence<br/>Leases de sockets y estado visible"]
    cPurge["messages/deletion<br/>Purga de canales y servidores"]
    cOutbox["messages/outbox<br/>Procesador del outbox"]
    cMetrics["messages/metrics<br/>Conteos globales y por servidor"]
    cDb["db<br/>Cliente de MongoDB, migraciones,<br/>activación del outbox"]
    cIntegrations["integrations<br/>Clientes de Servers y Users, publisher,<br/>consumers y fan-out de RabbitMQ"]
  end

  mongo[("MongoDB de Communications")]
  broker["RabbitMQ"]
  storage["Cloudinary u<br/>origen local privado"]

  gateway -->|"Rutas HTTP /api/v1"| cCore
  gateway -->|"/ws"| cRealtime
  notifications -->|"Validación de secuencias"| cMessages
  serversSvc -->|"Objetivo del reporte"| cMessages
  cRealtime --> cMessages
  cRealtime --> cVoice
  cRealtime --> cRelays
  cRelays --> cPresence
  cIntegrations -->|"Decisiones de acceso, mención, audiencia,<br/>emojis y lista de palabras"| serversSvc
  cIntegrations -->|"Contacto, existencia,<br/>preferencia de actividad"| usersSvc
  cAttachments --> storage
  cDb --> mongo
  cOutbox -.->|"Eventos communications.*.v1"| cIntegrations
  cIntegrations -.-> broker
  broker -.->|"Revocaciones, eliminaciones, señales de no leídos,<br/>eventos en vivo, fan-out"| cIntegrations
  cIntegrations -.-> cPurge
  cIntegrations -.-> cRelays
```

| Componente | Código fuente | Responsabilidad |
| --- | --- | --- |
| core | `app/core` | Construye la aplicación y los recursos de su proceso, carga la configuración, expone health, autentica el tráfico de Gateway y a quienes llaman internamente |
| realtime | `app/modules/realtime/router.py`, `manager.py`, `publication.py`, `reactions.py`, `direct.py` | El límite de comandos `/ws`, el registro de sockets y suscripciones locales, y la entrega de mensajes confirmados con una revalidación del acceso actual |
| realtime/voice y calls | `app/modules/realtime/voice.py`, `private_calls.py`, `app/modules/calls` | Admisión a salas de voz y participantes transitorios, la máquina de estados de las llamadas privadas y el relay de la señalización WebRTC. No pasa ningún medio |
| Relays de realtime | `app/modules/realtime/navigation.py`, `settings.py`, `notification_feed.py`, `notification_delivery.py`, `gateway_session.py`, `presence.py` | Invalidaciones de navegación y configuración, controles de no leídos provenientes de Notifications, eventos en vivo construidos por el servicio dueño en el socket de sesión, y observaciones de presencia |
| messages | `app/modules/messages/service.py`, `repository.py`, `router.py`, `history_repository.py`, `reaction_*.py`, `search*.py`, `mentions.py`, `forbidden_words.py`, `internal_router.py` | Mensajes de canal ordenados, páginas de historial, ediciones y tombstones, reacciones, búsqueda, extracción de menciones, el filtro de palabras y los dos endpoints internos de metadatos |
| messages/direct | `app/modules/messages/direct_*.py` | Conversaciones privadas, su historial y la política de participantes |
| attachments | `app/modules/attachments` | Reservas de adjuntos, subida validada, descarga autorizada a través de Gateway y limpieza de objetos inciertos o retirados |
| presence | `app/modules/presence` | Leases de sockets con vencimiento en MongoDB y la regla que convierte preferencia y actividad en un estado visible |
| messages/deletion | `app/modules/messages/deletion.py`, `server_deletion_repository.py`, `stream_guard.py` | Barreras de eliminación, purgas acotadas y sus receipts |
| messages/outbox | `app/modules/messages/outbox.py` | Toma leases de los registros de `message_outbox` y los publica |
| messages/metrics | `app/modules/messages/metrics*.py`, `server_metrics*.py` | Conteos sin contenido de mensajes enviados y de actividad, globales y por servidor |
| db | `app/db` | Cliente de MongoDB, el ejecutor de migraciones versionadas y el listener de commits que despierta al procesador del outbox |
| integrations | `app/integrations` | Clientes HTTP para Servers y Users, el publisher de eventos de RabbitMQ, los consumers de revocaciones, colas de trabajo, no leídos y eventos en vivo, el adaptador de fan-out entre procesos, exportador opcional de Datadog |

### Notifications

Kotlin y Spring Boot, en
`discordia-notifications/src/main/kotlin/org/discordia/notifications`. Los componentes son
sus paquetes. Autoridad sobre los detalles internos:
[README de Notifications](../../discordia-notifications/README-es.md).

```mermaid
flowchart TB
  gateway["Kong Gateway"]
  serversSvc["Servers"]
  communications["Communications"]

  subgraph notif["Notifications"]
    nConfig["config<br/>Propiedades, topología de colas,<br/>filtro de la credencial de Gateway"]
    nController["controller<br/>Progreso de lectura, snapshot de no leídos, historial,<br/>silenciamientos, preferencias, dispositivos push, health"]
    nApplication["application<br/>Casos de uso y workers en segundo plano"]
    nMessaging["messaging<br/>Consumers de eventos, políticas de reintento,<br/>publishers, workers de entrega"]
    nIntegration["integration<br/>Clientes de Servers y Communications,<br/>SMTP, FCM, sobre de recuperación"]
    nPersistence["persistence<br/>Stores de PostgreSQL y barrera de eliminación"]
    nModel["model · contract<br/>Entidades y formas de los eventos"]
    nHealth["health<br/>Indicadores de readiness"]
  end

  postgres[("PostgreSQL de Notifications")]
  broker["RabbitMQ"]
  smtp["Servidor de correo SMTP"]
  fcm["Firebase Cloud Messaging"]

  gateway -->|"/api/v1/notifications"| nController
  nController --> nApplication
  nApplication --> nPersistence
  nApplication --> nIntegration
  nIntegration -->|"Acceso y visibilidad de canales"| serversSvc
  nIntegration -->|"Validación de secuencias"| communications
  nIntegration -->|"Email de recuperación"| smtp
  nIntegration -.->|"Avisos push, opcionales"| fcm
  nPersistence --> postgres
  broker -.->|"Eventos de mensajes, menciones, membresía, eliminación,<br/>recuperación, push y revocación"| nMessaging
  nMessaging --> nApplication
  nMessaging -.->|"Invalidaciones de no leídos, receipts de purga,<br/>señales de historial"| broker
```

| Componente | Paquete | Responsabilidad |
| --- | --- | --- |
| config | `config` | Propiedades tipadas, topología de exchanges y colas de RabbitMQ por consumer, el filtro de la credencial de Gateway, perfil exclusivo para migraciones |
| controller | `controller` | Endpoints HTTP para el progreso de lectura por canal y global, el snapshot de no leídos del servidor, el historial de notificaciones, silenciamientos y preferencias, el registro de dispositivos push y health |
| application | `application` | Casos de uso: proyecciones de actividad de canales y de membresía, progreso de lectura, snapshot de no leídos, menciones, historial, silenciamientos, push, email de recuperación, eliminación de canales y servidores, y el worker de publicación de no leídos |
| messaging | `messaging` | Consumers de RabbitMQ y sus políticas de reintento, workers de reintento y de entrega, y publishers de invalidaciones de no leídos, receipts de purga y señales de historial |
| integration | `integration` | Adaptadores HTTP hacia Servers y Communications, el emisor SMTP, el emisor FCM y el que abre el sobre protegido de recuperación |
| persistence | `persistence` | Un store de PostgreSQL por caso de uso y la barrera de eliminación de servidores |
| model y contract | `model`, `contract` | Entidades JPA; sobres, payloads y codecs de eventos |
| health | `health` | Indicadores de readiness para el esquema, RabbitMQ, SMTP y cada listener |
