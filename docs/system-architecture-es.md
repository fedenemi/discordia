> Traducción al español de [`system-architecture.md`](system-architecture.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# Arquitectura del sistema

Discordia tiene cuatro servicios de negocio detrás de un único API gateway público.
El diagrama de abajo es la vista canónica a nivel de sistema; actualizalo cada vez que
cambie el dueño de un servicio o un camino de comunicación de primer nivel. Es el nivel de contenedores
del [C4 model](c4-model-es.md), que agrega los niveles de contexto y de componentes.
El [ADR 0012](adr/0012-database-technology-per-service-es.md) explica los motivos de la
base de datos de la columna Datos.

| Componente | Responsabilidad | Datos |
| --- | --- | --- |
| Users | Cuentas, autenticación, sesiones, 2FA con TOTP, recuperación, estado global de staff, perfiles e incidentes declarados de la plataforma; los bloqueos son opcionales/diferidos | PostgreSQL |
| Servers | Servidores de comunidad y referencias a íconos, membresía, invitaciones, canales, roles, permisos, moderación y propiedad | PostgreSQL |
| Communications | Historial de mensajes, conexiones en tiempo real, presencia y señalización WebRTC | MongoDB |
| Notifications | Estado de las notificaciones, preferencias, email, entrega push e intentos de entrega | PostgreSQL |

```mermaid
flowchart TB
  subgraph clients["Clientes · adaptadores de no leídos de Web/Android implementados; aceptación en plataformas pendiente"]
    web["Web"]
    mobile["Mobile"]
    backoffice["Backoffice"]
  end
  gateway["Kong · ruteo y<br/>aplicación de sesiones implementados"]
  web -. "Integración HTTP / WebSocket" .-> gateway
  mobile -. "Integración HTTP / WebSocket" .-> gateway
  backoffice -. "Integración HTTP" .-> gateway

  subgraph services["Servicios de negocio · persistencia y health implementados"]
    users["Users<br/>Sesiones, 2FA con TOTP, suspensión administrativa<br/>y recuperación de contraseña implementadas; otros flujos de identidad pendientes"]
    servers["Servers<br/>Comunidades y acceso"]
    communications["Communications · 2 instancias locales<br/>Mensajes, señalización y feed de no leídos"]
    notifications["Notifications<br/>Proyecciones de actividad de canales, membresía y lectura,<br/>email de recuperación y publicación opcional de invalidaciones de no leídos implementados"]
    usersDb[("PostgreSQL de Users<br/>16 tablas")]
    serversDb[("PostgreSQL de Servers<br/>17 tablas")]
    communicationsDb[("MongoDB de Communications<br/>Historial de canales y privado")]
    notificationsDb[("PostgreSQL de Notifications<br/>15 tablas")]
    users --> usersDb
    servers --> serversDb
    communications --> communicationsDb
    notifications --> notificationsDb
  end
  gateway -->|Rutas HTTP| users
  gateway -->|Validación de la sesión actual en cada<br/>solicitud protegida / handshake de WebSocket| users
  gateway -->|Rutas HTTP| servers
  gateway -->|Rutas HTTP / WebSocket| communications
  gateway -->|Rutas HTTP| notifications

  broker["RabbitMQ · un broker local existente"]
  unreadBus["discordia.notifications.unread<br/>topic exchange durable"]
  users -->|Trabajo de email de recuperación de contraseña| broker
  users -->|Eventos de revocación de sesión| broker
  users -. "Otros eventos de seguridad" .-> broker
  servers -->|Ingresos de membresía confirmados| broker
  servers -->|Invalidación por cambio de permisos| broker
  servers -->|Solicitud de eliminación de canal / servidor| broker
  communications -->|Actividad de mensajes, mensaje directo creado,<br/>timbre de llamada privada, receipt de purga de historial| broker
  notifications -->|Receipt de purga del estado de canales| broker
  broker -->|Actividad de canal por mensaje creado| notifications
  communications <-->|Fan-out transitorio en tiempo real de canales/personal| broker
  notifications -->|Invalidaciones de alcance de no leídos y checkpoints confirmados<br/>publisher opcional| unreadBus
  unreadBus -->|Cola exclusiva por proceso activo| communications
  communications -->|Controles de no leídos sobre el /ws existente| gateway
  gateway -->|Ruta /ws existente; controles de no leídos| web
  gateway -->|Ruta /ws existente; controles de no leídos| mobile
  servers -. "Eventos de live dispatch<br/>planificados, realtime gateway v1" .-> broker
  users -. "Eventos de live dispatch · planificados" .-> broker
  notifications -. "Eventos de live dispatch · planificados" .-> broker
  broker -. "Cola en vivo exclusiva por proceso · planificada" .-> communications
  communications -. "Dispatch de payloads en el socket de sesión<br/>sobre el /ws existente · planificado" .-> gateway
  broker -->|Proyección de acceso por membresía| notifications
  broker -->|Trabajo de email de recuperación de contraseña| notifications
  broker -->|Solicitud de eliminación de canal / servidor| notifications
  broker -->|Solicitud de eliminación de canal / servidor| communications
  broker -->|Eventos de revocación de sesión| communications
  broker -->|Menciones, mensajes directos, timbre de llamadas privadas,<br/>revocaciones de sesión para push| notifications
  broker -->|Receipts de purga| servers
  broker -->|Invalidación durable por cambio de permisos| communications

  subgraph imageStorage["Almacenamiento de objetos · elegido por cada servicio dueño"]
    cloudinary["Cloudinary<br/>Avatares/íconos públicos y adjuntos de mensajes autenticados"]
    localCdn["Origen de imágenes local<br/>Origen de Compose: avatares/íconos públicos y adjuntos de mensajes privados"]
  end
  subgraph pending["Otras integraciones externas y de tiempo real · pendientes"]
    smtp["Entrega de email<br/>Mailpit aprovisionado localmente; proveedor de producción a definir"]
    observability["Datadog<br/>Gauges de uso diarios opcionales implementados;<br/>logs/trazas operativos pendientes"]
    voice["Audio WebRTC entre clientes peer<br/>Hasta 7 participantes; sin medios en el backend"]
    traversal["STUN / TURN si hace falta<br/>Proveedor a definir"]
    payments["Mercado Pago (ARS) y PayPal (USD)<br/>Proveedores elegidos; integración del dueño pendiente;<br/>mocks locales opcionales en Compose"]
  end
  notifications -->|Entrega local del email de recuperación| smtp
  fcm["Firebase Cloud Messaging<br/>Push de Android · opcional"]
  notifications -. "Avisos push sin contenido<br/>compuerta desactivada por defecto" .-> fcm
  fcm -. "Notificación del SO" .-> mobile
  communications -->|Decisiones de acceso a canales y a métricas de servidores| servers
  servers -->|Metadatos exactos del mensaje objetivo del reporte| communications
  communications -->|Booleano de existencia interna del destinatario| users
  notifications -. "Decisiones de páginas de visibilidad de no leídos;<br/>compuerta del snapshot desactivada por defecto" .-> servers
  notifications -->|POST de decisión exacta de secuencia confirmada| communications
  users -->|Subidas de avatares inmutables si está configurado| cloudinary
  servers -->|Subidas de íconos de servidor inmutables si está configurado| cloudinary
  users -->|Subidas locales autenticadas de avatares| localCdn
  servers -->|Subidas locales autenticadas de íconos| localCdn
  communications -->|Subida/lectura/eliminación autenticada de adjuntos| cloudinary
  communications -->|Subida/lectura/eliminación privada con credenciales de adjuntos| localCdn
  web -->|Lecturas de imágenes públicas| cloudinary
  mobile -->|Lecturas de imágenes públicas| cloudinary
  web -->|Lecturas de imágenes locales públicas si son alcanzables| localCdn
  mobile -->|Lecturas de imágenes locales públicas si son alcanzables| localCdn
  users -. "Gauges diarios opcionales de usuarios activos" .-> observability
  servers -. "Gauges diarios opcionales de creación" .-> observability
  communications -. "Gauges diarios opcionales de mensajes enviados" .-> observability
  backoffice -. "Embed seguro firmado para el staff;<br/>controles de tiempo del gráfico separados" .-> observability
  localMetrics["Emulador local de Datadog<br/>Perfil de Compose opcional solo para desarrollo;<br/>cache de agregados descartable"]
  users -. "Gauges diarios locales si se habilita" .-> localMetrics
  servers -. "Gauges diarios locales si se habilita" .-> localMetrics
  communications -. "Gauges diarios locales si se habilita" .-> localMetrics
  backoffice -. "Iframe firmado solo para desarrollo" .-> localMetrics
  services -. "Logs / métricas / trazas" .-> observability
  gateway -. "Telemetría operativa" .-> observability
  web -. "Medios peer" .-> voice
  mobile -. "Medios peer" .-> voice
  voice -. "Soporte de conectividad" .-> traversal
  services -. "Checkout, suscripciones y webhooks firmados;<br/>servicio dueño a definir" .-> payments

  classDef foundation fill:#e6f4ea,stroke:#287a45,color:#153b24;
  classDef database fill:#e7f0ff,stroke:#3465a4,color:#183153;
  classDef planned fill:#fff4d6,stroke:#b7791f,color:#553c13;
  classDef imageStorage fill:#f2f0ff,stroke:#6b5b95,color:#352b4d;
  class gateway,users,servers,communications,notifications,broker,unreadBus foundation;
  class usersDb,serversDb,communicationsDb,notificationsDb database;
  class cloudinary,localCdn imageStorage;
  class web,mobile,backoffice,smtp,observability,voice,traversal,fcm,payments planned;
```

Las aristas sólidas muestran integraciones implementadas; las aristas punteadas marcan integraciones opcionales,
deshabilitadas o todavía pendientes, según su etiqueta. Un nodo de proveedor no
significa que todos los runtimes tengan sus credenciales: cada servicio usa Cloudinary solo cuando
su grupo completo de credenciales está definido, mientras que Compose provee el origen de imágenes
local compartido como alternativa. Los conteos de las bases de datos excluyen el historial de migraciones. Los medios
peer son una actividad de los clientes, no un servidor; las aristas de almacenamiento de imágenes muestran la propiedad y
la entrega de URLs, no el aprovisionamiento de producción.

Kong reparte en round-robin las nuevas solicitudes HTTP y los handshakes de WebSocket de Communications entre
dos destinos locales. Un WebSocket establecido se queda en el proceso elegido. RabbitMQ
copia los eventos de canal en vivo ya persistidos a los procesos con destinatarios activos;
sus colas transitorias no son historial de mensajes, y la recuperación tras una reconexión lee de MongoDB.

Gateway verifica los datos inmutables del access token con la clave pública de Users y luego
llama, sin cache, al endpoint de validación de la sesión actual de Users antes de cada
solicitud HTTP protegida o handshake de WebSocket. Consultá la
[decisión de aplicación de sesiones](../../discordia-gateway/docs/adr/0002-session-enforcement-es.md) de Gateway,
el
[registro de decisión de autenticación](../../discordia-users/docs/adr/0001-authentication-and-session-identity-es.md)
y el [registro de decisión del ciclo de vida de sesiones](../../discordia-users/docs/adr/0002-session-validation-refresh-and-revocation-es.md) de Users,
además del
[modelo de datos global](persistence/data-model.md) para tablas, colecciones y referencias.

## Límites

El [contrato de navegación autorizada](contracts/server-navigation-v1.md) une
la visibilidad HTTP que posee Servers con las suscripciones de Communications autorizadas por membresía.
Web y Android refrescan la navegación después de invalidaciones de roles sin contenido en el
`/ws` existente de Gateway; los miembros sin roles conservan el descubrimiento y la admisión a las suscripciones.
Reutiliza las colas de revocación durables por instancia existentes sin involucrar a
Notifications ni agregar un broker o una ruta de Gateway.

- Los clientes se comunican con los servicios backend solo a través del gateway.
- Cada servicio es dueño de sus datos. Otro servicio no debe consultar su base de datos ni
  importar su código interno.
- Users contiene las capacidades de perfil porque los datos de la cuenta y del perfil comparten un
  ciclo de vida de identidad.
- Users es dueño de las referencias a avatares, mientras que Servers es dueño de la validación de íconos de servidor y
  del `icon_url` guardado con su registro de servidor. Cada servicio sube archivos solo a través de
  su adaptador de almacenamiento configurado; ninguno importa la implementación del otro.
- Communications contiene la mensajería y la coordinación de voz porque ambas usan
  conexiones en tiempo real autenticadas y el acceso a canales. Nunca transporta
  medios de audio/video entre peers.
- Servers es la fuente de verdad de la membresía de las comunidades, los roles, los canales y
  los permisos, incluidos los silenciamientos temporales acotados a la membresía. Communications
  pide a Servers las decisiones actuales sobre el canal antes de admitir una conexión
  y vuelve a verificar ese acceso antes de la entrega en vivo. Notifications verifica la
  visibilidad actual a través del mismo proveedor antes de devolver snapshots de no leídos.
- Notifications reacciona a eventos de negocio y consume la identidad confiable de Gateway;
  no se convierte en la fuente de verdad de la operación de negocio que produjo
  un evento.
- El gateway es dueño del ruteo y de la política en el edge, no de la autorización del dominio ni de la
  agregación de respuestas.

## Perfiles públicos autenticados

Users es dueño de la proyección mínima de identidad/descripción pública de las cuentas activas;
Servers es dueño de la intersección actual de membresía entre quien mira y el usuario objetivo; Communications
sigue siendo dueño de la presencia efectiva. App combina estos caminos existentes de Gateway
sin una llamada entre servicios dueños, una proyección copiada ni un socket nuevo. El
[contrato y la secuencia canónicos de perfiles públicos](contracts/public-profile-v1.md)
registran la privacidad, la paridad ante objetivos no disponibles, los cursores actuales y el rollout. Esto
no agrega migraciones, variables de entorno de producción ni dependencias en ningún servicio dueño.

## Comunicación

- Usá HTTP sincrónico solo cuando hace falta una decisión o un resultado inmediato orientado
  al usuario. La validación de sesión de Gateway a Users es un salto aprobado porque
  provee semántica inmediata de logout/suspensión. Evitá cadenas sincrónicas más largas.
  El [ADR 0014](adr/0014-synchronous-internal-calls-es.md) lista cada llamada interna con
  su motivo, y el [ADR 0013](adr/0013-cross-service-consistency-es.md) registra cómo
  se mantienen consistentes los flujos asíncronos.
- Communications llama al contrato
  `POST /internal/v1/channel-access-decisions`, propiedad de Servers, para decisiones
  sobre un solo canal. Notifications usa su forma paginada para la visibilidad de canales de texto;
  ambas llamadas llevan la credencial de servicio compartida exclusiva del runtime, y el
  endpoint entrante de secuencias de Communications usa esa misma credencial y header.
  Notifications verifica el acceso del usuario en Servers antes de preguntarle a Communications
  si el mensaje exacto está confirmado.
- Antes de guardar una reacción con un emoji personalizado, Communications llama a
  `POST /internal/v1/custom-emoji-decisions`, propiedad de Servers, con el servidor identificado por la
  decisión `add_reactions` previa. Servers es dueño del catálogo de emojis y solo
  responde la disponibilidad; Communications guarda el nombre inmutable devuelto junto con
  la reacción, así que eliminar un emoji nunca reescribe el historial.
- Servers llama a
  `POST /internal/v1/message-report-target-decisions` de Communications solo después de verificar la
  membresía actual de quien reporta y la visibilidad del canal. Communications devuelve
  identificadores estables de servidor, canal, mensaje, autor y creación, sin contenido;
  Servers sigue siendo el dueño del reporte y persiste el motivo, el límite de duplicados y la
  decisión del moderador. La llamada usa la credencial interna existente exclusiva del runtime,
  y una falla del proveedor bloquea solo los reportes de mensajes nuevos. Consultá la
  [guía de deploy de reportes de moderación](moderation-reports-deployment.md).
- Las lecturas sincrónicas idempotentes que hacen Communications y Notifications
  reintentan las fallas transitorias con backoff detrás de un circuit breaker por
  dependencia, y aun así fallan de forma cerrada. Consultá el
  [ADR 0009](adr/0009-resilience-of-synchronous-calls-es.md).
- RabbitMQ transporta los eventos de negocio asíncronos. Los consumers deben tolerar
  duplicados, reintentos y entregas fuera de orden.
- Users escribe una fila de outbox `users.session_revoked.v1` en la misma transacción que
  revoca una sesión, incluida la suspensión de cuentas por parte del staff. Su publisher envía el
  evento a Communications al menos una vez; Communications desaloja el socket
  ya abierto correspondiente de forma idempotente. La validación sin cache de Gateway contra Users rechaza nuevas
  solicitudes protegidas y handshakes después de la transición confirmada, mientras que una caída
  del broker puede demorar el desalojo de un socket que ya estaba establecido.
- Servers publica las eliminaciones de canales confirmadas desde su outbox. Communications
  y Notifications consumen colas de solicitudes durables separadas, purgan sus datos
  propios y publican receipts separados. Servers acepta un receipt solo para su
  evento de eliminación correspondiente y retiene el tombstone después de que llegan ambos. El
  Compose local inicia ambos consumers antes de que Servers publique; consultá la
  [decisión de eventos de eliminación](../../discordia-servers/docs/adr/0002-channel-deletion-events-es.md).
- El contrato versionado de eliminación terminal de servidores sigue el mismo límite
  de propiedad. Servers hace inaccesible la comunidad y publica un único evento de
  eliminación estable. Communications cerca el stream de su servidor antes de la eliminación acotada
  de mensajes y proyecciones de canales; Notifications elimina solo sus propias
  proyecciones. Cada servicio publica un receipt durable correlacionado con el evento
  de origen, y ningún consumer elimina datos de otro servicio ni restaura el servidor.
  Cada instancia de Communications también consume el evento en la cola de su proceso para
  retirar los recursos de texto, voz y no leídos correspondientes, preservando los alcances
  de servidores no relacionados.
- Servers también confirma los ingresos por invitación con una fila de outbox `servers.membership_changed.v1`.
  Su worker publica el evento después de que la membresía es autoritativa;
  Notifications la proyecta más tarde. Consultá la
  [decisión de canje](../../discordia-servers/docs/adr/0003-invitation-redemption-es.md).
- Servers confirma la creación y la revocación manual de silenciamientos con un incremento de la versión de acceso
  y una fila de outbox `servers.permissions_changed.v1`. El payload nombra la
  membresía/el usuario afectado, `send_messages` y `speak`, el estado de la restricción,
  el plazo efectivo opcional, el actor y el momento del cambio. Es un evento de invalidación:
  los consumers deben tolerar duplicados y volver a consultar a Servers. El vencimiento natural no emite
  un evento puntual, y `access_version` no es un lease de autorización. Communications
  consume el evento con una cola durable por instancia, valida su sobre y
  vuelve a verificar con Servers los participantes de voz locales afectados. Una decisión actual
  `voice_participation` denegada retira solo la participación de voz; una denegación de `speak`
  solo por rol mantiene a los clientes compatibles escuchando con el micrófono deshabilitado.
  Estas decisiones de voz no cierran el socket autenticado ni deciden el acceso al texto. Consultá la
  [decisión de silenciamientos temporales](../../discordia-servers/docs/adr/0014-temporary-member-mutes-es.md) de Servers.
- Notifications consume el evento `communications.message_created.v1`, propiedad de
  Communications, con una marca de nivel máximo monotónica de la actividad del canal,
  y el evento `servers.membership_changed.v1`, propiedad de Servers,
  para alcances de lectura versionados por acceso. El progreso de lectura por canal y el de
  marcar todo como leído global consumen la identidad de usuario confiable de Gateway; el marcado global reutiliza
  páginas completas de visibilidad de Servers y la actividad proyectada localmente,
  mientras que el progreso de lectura por canal llama al endpoint autenticado de Communications
  `POST /internal/v1/channel-sequence-validations`. Un resultado positivo
  refleja un snapshot de una transacción primaria de MongoDB y no es un lease frente a una
  eliminación posterior. El progreso de lectura por canal y el snapshot de no leídos del servidor conservan
  sus propios switches de funcionalidad y prerrequisitos de Gateway/proveedor; esas rutas están
  separadas del flag de publicación de no leídos en vivo.
- Communications es dueño de la conexión WebSocket autenticada que se usa para la mensajería
  y la señalización WebRTC.
- Los medios de audio, video y pantalla viajan directamente entre los clientes mediante
  WebRTC peer-to-peer. No pasan por el gateway ni por un servicio backend.
- Los contratos HTTP públicos están versionados. OpenAPI es la fuente prevista para los tipos
  de los clientes una vez que esos contratos se estabilicen.

## Capacidades de la plataforma

El único gateway local mantiene los contadores de rate limit en la memoria local del nodo; se
reinician al reiniciar y no se comparten entre réplicas. El login está limitado a 10
intentos por minuto por IP; las políticas compartidas/por cuenta y de recuperación siguen
pendientes de sus contratos exactos. Datadog provee
analítica operativa y observabilidad; Discordia no tiene un servicio
de Analytics propio. Los bytes de avatares e íconos de servidor van en el almacenamiento de imágenes configurado, mientras que
Users y Servers conservan solo sus propios metadatos de perfil o de servidor y las URLs de las imágenes.
Communications conserva los metadatos de los adjuntos de mensajes en MongoDB y es dueño del acceso autenticado
de subida/descarga/eliminación a Cloudinary o al origen local privado. Solo Gateway
sirve las descargas de adjuntos a los clientes; las URLs del proveedor quedan dentro de Communications.
Consultá el [contrato de adjuntos](../../discordia-communications/docs/message-attachments.md).

Las compras de puntos y las suscripciones Premium usan Mercado Pago en ARS para los usuarios facturados en
Argentina y PayPal en USD para el resto de los usuarios ([ADR 0015](adr/0015-payment-providers-es.md)).
Ningún servicio los integra todavía; el servicio dueño, su selección de proveedor,
los datos de habilitaciones y las rutas públicas de webhooks en Gateway se deciden con las historias de
Monetización. El Compose local ofrece sustitutos opcionales en memoria para ambos proveedores detrás del
perfil `payments` que entregan webhooks firmados; los servicios dueños igualmente deben volver a leer el pago,
la orden o la suscripción después de cada webhook. Consultá la [guía de pagos](payments.md).

Users es dueño de las semillas TOTP, los digests de los códigos de recuperación, los desafíos del primer factor y la
creación final de la sesión. Infra mapea la clave de cifrado TOTP dedicada solo a Users después de
su migración aditiva; Gateway expone la ruta exacta de finalización del desafío y
aplica límites en el edge sin recibir esa clave ni decidir la validez del factor. Deshabilitar
la capacidad en Users nunca autoriza una alternativa de solo contraseña para una cuenta con
2FA activo. Consultá la [guía de deploy de 2FA](two-factor-deployment.md).

Los indicadores de negocio de Backoffice provienen de los servicios de Discordia a través del gateway.
El dashboard aprobado de uso global de Datadog puede embeberse de forma segura como una
superficie externa opcional de solo lectura; las credenciales de Datadog nunca van en el build de un cliente.
Un emulador local opcional en Compose recibe los mismos gauges diarios y valida
el mismo formato de login con HMAC. Sus gráficos, accesibles solo por loopback, usan datos en cache descartables;
no es dueño de ningún historial de negocio. Todos los backends rechazan habilitarlo fuera de desarrollo,
y los builds de producción de Backoffice rechazan su URL de iframe HTTP. Consultá la
[configuración local de Datadog](observability/datadog.md#local-development-emulator).

Producción corre en Render con PostgreSQL, MongoDB, RabbitMQ, SMTP y
almacenamiento de imágenes gestionados; el [ADR 0011](adr/0011-cloud-deployment-es.md) registra la elección y la
[guía de deploy](deployment-es.md), el flujo de release, las variables y el rollback. Cualquier
proveedor STUN/TURN que haga falta sigue siendo una decisión diferida explícita. Los adaptadores de Cloudinary
están disponibles cuando se configuran; el origen de imágenes local es exclusivo de Compose.
El fan-out local en tiempo real con RabbitMQ está implementado. Los contratos de
[autenticación](../../discordia-users/docs/adr/0001-authentication-and-session-identity-es.md)
y de [ciclo de vida de sesiones](../../discordia-users/docs/adr/0002-session-validation-refresh-and-revocation-es.md)
de Users están implementados en el servicio dueño; Gateway los aplica en el edge.

Los cambios de perfil/avatar de Users bajo DIS-109 usan Cloudinary para objetos de imagen
inmutables. El Compose local mapea las tres credenciales `USERS_CLOUDINARY_*` solo dentro de
Users. Son opcionales en conjunto; los tests las dejan vacías y usan un stub
del proveedor aislado. Users es dueño de la validación y de las transacciones de referencias del perfil. Los commits
fallidos pueden dejar objetos sin referencias, pero no pueden sobrescribir un avatar existente.
La retención en el proveedor sigue sin resolverse. Consultá la
[decisión de actualización de perfiles](../../discordia-users/docs/adr/0008-profile-updates-and-avatar-storage-es.md) de Users
y la [configuración local](../README.md#image-storage).

Servers acepta un ícono opcional al crear un servidor. Valida el contenido
decodificado y las dimensiones, busca un replay antes del almacenamiento y confirma el
`icon_url` del servidor junto con su owner, el rol por defecto, los canales y el evento de outbox
de membresía. La subida de la imagen precede a esa transacción de base de datos, así que un commit
fallido puede retener un objeto sin referencias sin dejar un servidor parcial.
El Compose local mapea los tres valores `SERVERS_CLOUDINARY_*` solo dentro de Servers;
cuando están vacíos, Servers usa el origen de imágenes local autenticado compartido.
Consultá la [decisión de creación](../../discordia-servers/docs/adr/0005-server-icon-creation-es.md) de Servers
y la [configuración local](../README.md#image-storage).

Notifications registra los cambios confirmados de alcance de no leídos en su outbox de PostgreSQL y
publica invalidaciones y checkpoints de origen en el exchange durable de no leídos
cuando `UNREAD_LIVE_ENABLED` es true; por defecto es false. La escritura en el outbox sigue
formando parte de las transacciones que afectan a los no leídos cuando la publicación está deshabilitada. El publisher
emite solo metadatos de alcance, y los snapshots siguen siendo el estado autoritativo de no leídos.
Communications consume a través de una cola exclusiva por proceso y envía
controles de notificación sobre su conexión `/ws` existente de Gateway. Los adaptadores de Web y
Android usan las APIs de snapshot existentes para reconciliar el estado. Estas integraciones
de código fuente están presentes en las revisiones seleccionadas de DIS-269/270/271, y este
worktree agrega el cableado local. La aceptación integrada de runtime, navegador y Android de DIS-273
sigue pendiente de Verificación. Con la compuerta en vivo desactivada, se detienen las nuevas
invalidaciones y checkpoints de origen, así que un cliente conectado no puede tratar
el feed en vivo como sano.
El contrato versionado del protocolo y la decisión de recuperación están documentados en el
[contrato de notificaciones de no leídos en vivo](contracts/unread-notifications-v1.md) y el
[ADR 0006](adr/0006-live-unread-notifications-es.md). La evidencia local de runtime y de plataformas
se registra en el [recorrido de no leídos en vivo](live-unread-walkthrough.md).

El Compose local también provee un origen de imágenes persistente, de solo creación, para probar
avatares e íconos de servidor en el navegador sin credenciales de Cloudinary. Users y Servers
le envían subidas autenticadas; los clientes leen la URL devuelta. Sustituye
solo el almacenamiento y la entrega locales, no el cache en el edge ni las transformaciones de Cloudinary.
Las credenciales completas de Cloudinary seleccionan el proveedor externo para su servicio dueño.

El [contrato de escucha en voz](contracts/voice-listening-v1.md) distingue la capacidad de hablar que da un rol de la admisión por moderación y define el rollout coordinado de backend/clientes.

Los indicadores de uso global siguen el [contrato de métricas globales v1](contracts/global-metrics-v1.md).
Users es dueño de la actividad validada distinta y de los inicios de sesión, Servers lee las raíces de creación
retenidas, y Communications confirma conteos de envíos sin contenido junto con la creación de mensajes.
Backoffice compone sus lecturas autorizadas para el staff a través de rutas existentes de Gateway;
no se introduce ningún servicio de Analytics ni base de datos compartida. Los gauges diarios de Datadog y el
embed seguro firmado por Users son opcionales; los totales exactos por período siguen siendo propiedad de los servicios.

Las métricas de administración de servidores usan gráficos nativos en Web/Android. Servers es dueño de los primeros
ingresos y de las decisiones actuales de administrador; Communications es dueño de la actividad y de los
conteos transaccionales de envíos. Los clientes combinan lecturas independientes de Gateway. El
[contrato de métricas de servidores](contracts/server-metrics-v1.md) es dueño del flujo, la cobertura
y el rollout; Datadog sigue siendo opcional para los gráficos globales del staff.

Los envíos privados de Communications usan el endpoint autenticado de Users
`POST /internal/v1/account-existence` antes de crear el par de forma durable. Users devuelve
solo la existencia; la autoridad de bloqueo/contacto se mantiene aparte. El primer mensaje, la conversación
privada, la secuencia y el conteo global de envíos se confirman en una única transacción de MongoDB.
Las rutas personales `dm.user.<UUID>` en el exchange de tiempo real existente copian el estado confirmado
a cada instancia con sesiones de ese usuario; el historial HTTP en MongoDB repara
las pérdidas transitorias. La revocación de sesión elimina los mismos recursos personales. Infra
mapea `COMMUNICATIONS_USERS_BASE_URL` a la variable de runtime `USERS_BASE_URL`, reutiliza la credencial
de servicio interna y otorga find/insert/update sobre las dos colecciones privadas.
Consultá el [contrato de mensajería privada](../../discordia-communications/docs/direct-messages.md).

Las llamadas privadas reutilizan la membresía de los mensajes directos, la decisión de contacto de Users y el socket/broker
existente de Gateway. Communications es dueño de los metadatos compartidos de control de llamadas en
MongoDB; RabbitMQ transmite pistas de estado personales y la negociación transitoria entre
instancias. Los medios siguen siendo WebRTC entre clientes. El
[flujo y contrato de llamadas privadas](../../discordia-communications/docs/private-calls.md)
y la [decisión de coordinación](../../discordia-communications/docs/adr/0006-private-call-coordination-es.md) del servicio
definen el ciclo de vida separado, sin servicio ni ruta de Gateway nuevos.

Users confirma las preferencias manuales de actividad con eventos de outbox durables. Cada
proceso de Communications consume `users.activity_preference_changed.v1` solo como una pista:
ignora una revisión que ya aplicó, vuelve a leer la elección actual a través de
`POST /internal/v1/activity-preferences`, propiedad de Users, y deriva la presencia efectiva
de esa respuesta y de sus leases de sockets en MongoDB. El valor del evento nunca se publica,
y cuando no se puede leer Users o MongoDB, el observador recibe
`presence.unavailable.v1` en lugar de un estado supuesto. El
[contrato de preferencia de actividad](contracts/activity-preference-v1.md) define el
límite del servicio, el manejo de duplicados y el rollout; el
[contrato de presencia](contracts/presence-v1.md) define qué reciben los observadores.

El [contrato de historial reciente de notificaciones](contracts/notification-history-v1.md) define el
centro sin contenido. Notifications conserva los hechos autorizados de creación de menciones; Communications
provee una lectura indexada de metadatos privados exclusiva para el destinatario. App Shared combina las páginas acotadas
a través de rutas existentes de Gateway. El texto privado se queda en Communications; no se introduce ningún evento nuevo,
base de datos compartida ni agregación en Gateway.

Las notificaciones push siguen el [contrato de push](contracts/push-notifications-v1.md). Notifications es dueño de
los registros de dispositivos, el switch de push de la cuenta y la entrega por FCM; reutiliza el hecho de mención que ya
proyecta, consume un nuevo evento de outbox sin contenido `communications.direct_message_created.v1` y
retira los registros ante el `users.session_revoked.v1` existente. App registra los tokens de FCM de Web/Android
a través del prefijo existente de Gateway y suprime los avisos del SO en primer plano. Gateway,
Users y Servers no cambian. La compuerta `PUSH_NOTIFICATIONS_ENABLED` está desactivada por defecto.
Communications también prepara los eventos de outbox sin contenido `communications.private_call_ringing.v1` y
`communications.private_call_ring_ended.v1` con cada transición de llamada; Notifications
los convierte en un aviso de timbre y su reemplazo para los dispositivos de quien recibe la llamada, así una llamada puede sonar
mientras la app está oculta o cerrada. El estado de la llamada, la admisión y los medios se quedan en Communications.

## Estado declarado de la plataforma

Users es dueño de un módulo de incidentes separado; Backoffice publica/resuelve con el permiso actual de
staff, y los clientes autenticados de Web/Android hacen polling a través de Gateway. El
[contrato](contracts/platform-status-v1.md) es dueño del flujo entre clientes y del rollout.
La [decisión](adr/0007-platform-status-ownership-and-polling-es.md) explica la propiedad,
el polling y la limitación durante caídas de Users/Gateway.

## Actualizaciones en vivo

Planificado, todavía no implementado: el [contrato de realtime gateway](contracts/realtime-gateway-v1.md)
y el [ADR 0008](adr/0008-payload-dispatch-live-updates-es.md) reemplazan la entrega de pista más relectura,
las lecturas disparadas por el foco, los controles de refresco manual y el polling del estado de la plataforma
por eventos con payload. Servers, Users y Notifications escriben cada uno un evento de outbox
`<owner>.live_dispatch.v1` que lleva el payload para el cliente y nombra su
audiencia. Cada proceso de Communications lo consume en su propia cola exclusiva,
resuelve la audiencia a sockets locales (consultando a Servers por las audiencias de permisos y de
canales) y lo transmite en un socket de sesión sobre el `/ws` existente de Gateway.
Los clientes actualizan su estado local; HTTP sigue siendo la primera carga y la reparación después de una
reconexión. No se agrega ningún servicio, broker, ruta de Gateway ni variable de entorno.
Los contratos de navegación, no leídos y estado de la plataforma siguen vigentes hasta que se publique la
fase de DIS-385 que reemplaza a cada uno.
