> Traducción al español de [`README.md`](README.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# discordia-servers

Es dueño de los servidores comunitarios de Discordia, la membresía, los canales, los roles y los permisos.

Consultá la [Arquitectura](docs/architecture-es.md) antes de agregar módulos o contratos
entre servicios.

El [contrato v1 de configuración del servidor](docs/adr/0010-server-settings-contract-es.md) aceptado
define la API de configuración para owner/administradores, los guardados atómicos, las revisiones independientes y la actualización en vivo
de metadatos. Están implementados los guardados atómicos de nombre/ícono/banner, las revisiones de capacidad/admisión
y la publicación de configuración en el outbox. La entrega por socket de la configuración y la
integración con la plataforma siguen pendientes. Consultá la [guía de implementación de configuración](docs/server-settings.md)
para ver los requests soportados, los límites del despliegue gradual y la verificación aislada de Gateway/proveedor.
La migración `0010_server_settings` aporta el almacenamiento de banner/revisiones y las proyecciones.

El [contrato v1 de auditoría de moderación](docs/contracts/moderation-audit-v1.md) define
el catálogo protegido, del más nuevo al más antiguo, y el evento de Communications sin contenido que se usa
para conservar las eliminaciones de mensajes confirmadas por moderadores. Servers sigue siendo la autoridad sobre el
acceso al catálogo y nunca expone motivos, perfiles ni el contenido de mensajes eliminados.

## Comunidades en común del perfil público (DIS-24)

`GET /api/v1/servers/mutual/{target_user_id}?limit=25&cursor=<membership UUID>`
interseca las membresías actuales del observador autenticado con las membresías actuales
del destino explícito. Los límites son 1–50; los resultados contienen solo
`{servers:[{id,name,icon_url}],next_cursor}`. Las comunidades suspendidas/eliminadas quedan
excluidas. Las membresías sin roles siguen siendo elegibles. Un destino desconocido y la ausencia de
comunidades compartidas devuelven ambos una página vacía; esto no revela el estado global
de la cuenta. Users es dueño, por separado, de la admisión de perfiles públicos de destinos activos.

Las páginas se ordenan por `(joined_at,id)` descendente del observador y usan una fila
de anticipación (lookahead). El cursor opcional debe seguir perteneciendo exactamente a este par elegible;
los anclajes ajenos/de quien se fue/no calificados devuelven un 422 seguro. Irse y volver a unirse
no puede revivir el UUID de la membresía anterior. Cada página vuelve a verificar las filas actuales; no es
una concesión de autoridad persistente ni un lease distribuido. Todas las respuestas controladas
son no-store, una falla de dependencia es 503 y se rechazan campos de query adicionales.

Los módulos dedicados de aplicación/SQL/router de `mutual_servers` usan los índices de
membresía existentes y un presupuesto de sentencia SQL de dos segundos, local a la operación, dentro de
una transacción de lectura corta. No leen Users, no enumeran rosters, no copian datos privados de
membresía/owner, no mutan estado ni emiten eventos. Consultá el
[contrato canónico de perfil público](../discordia-infra/docs/contracts/public-profile-v1.md).
Este cambio no agrega migraciones, variables de entorno ni dependencias.

## Requisitos

- Python 3.13
- `uv` 0.12.5 o compatible
- PostgreSQL 17

## Configuración inicial

```bash
cp .env.example .env
uv sync --locked --all-groups
```

La aplicación y la sonda de readiness usan la identidad de runtime configurada mediante
`DATABASE_USER` y `DATABASE_PASSWORD`. Alembic usa la identidad separada
`DATABASE_MIGRATION_USER` y `DATABASE_MIGRATION_PASSWORD`. Ambas comparten
`DATABASE_HOST`, `DATABASE_PORT` y `DATABASE_NAME`. El ejemplo apunta al
puerto de base de datos publicado por `discordia-infra`; Compose inyecta su dirección interna.
`HEALTH_READINESS_TIMEOUT_SECONDS` solo controla el plazo de la sonda de dependencias.

El proveedor interno de acceso a canales usa `INTERNAL_SERVICE_AUTH_HEADER` como
nombre del header HTTP y la `INTERNAL_SERVICE_CREDENTIAL` obligatoria, de una sola línea,
para la autenticación entre servicios. La credencial la comparten solo los servicios de runtime
aprobados a través de `discordia-infra`; reemplazá el placeholder del ejemplo y nunca
hagas commit del valor real.

`POST /internal/v1/channel-access-decisions` es un endpoint montado por separado,
de solo lectura, para Communications y Notifications. Acepta o bien un
request de un solo canal (`user_id`, `channel_id`, `server_id` opcional y
`permission` opcional) o bien una página de visibilidad (`user_id`, `server_id` obligatorio,
`limit`, `cursor` opcional). Los permisos de un solo canal son `view_channels`,
`send_messages`, `connect_voice`, `speak`, `manage_messages`, `add_reactions` y
`voice_participation`, que es solo interno. Este último usa las concesiones de conexión más la ausencia
de un silenciamiento de moderación, independientemente de speak. No es un permiso de rol almacenado.
Los requests de suscripción e historial de Communications omiten `server_id`; Servers lo deriva del canal y, cuando
se envía, exige que coincida. Servers evalúa la membresía actual,
el ownership, las concesiones de roles, el alcance del canal y el estado de moderación temporal en cada
request. Un silenciamiento vigente deniega `send_messages` y `speak`; no deniega
`view_channels`, `connect_voice` ni `add_reactions`.

Communications solicita `permission: "manage_messages"` antes de eliminar un mensaje
de otro autor. Esta decisión requiere un canal de texto y membresía actual.
Los miembros comunes necesitan tanto `view_channels` como `manage_messages`, posiblemente de
distintos roles asignados; no necesitan `send_messages`. Los owners y
administradores actuales omiten las concesiones de roles, pero nunca la membresía, el alcance del servidor ni el tipo
de canal. Los recursos inexistentes y los permisos denegados devuelven la misma
respuesta `404 {"allowed": false}`. Servers decide la autoridad de moderación;
Communications es dueño de la autoría y la eliminación de mensajes.

La autorización de reacciones usa `permission: "add_reactions"` en ese mismo endpoint
interno. Los miembros comunes necesitan membresía actual, `view_channels` y
`add_reactions`, posiblemente de distintos roles asignados, en un canal de texto de un servidor
activo. El permiso de envío no es necesario. Los owners y administradores omiten
las concesiones explícitas, nunca la membresía, el alcance del servidor, la suspensión/eliminación ni el tipo
de canal. Los silenciamientos temporales no restringen reacciones. Las decisiones son snapshots de consulta
actuales, no leases; Communications es dueño del almacenamiento y la entrega de reacciones.

## Observabilidad

### Logs

Cada línea que el proceso escribe en la salida estándar es un objeto JSON. Las líneas de
servidor y de acceso de Uvicorn pasan por el mismo formateador, así que no hay un segundo
formato para parsear.

| Miembro | Presente | Contenido |
| --- | --- | --- |
| `timestamp` | siempre | ISO-8601 UTC con milisegundos, por ejemplo `2026-12-04T10:15:30.123Z` |
| `level` | siempre | `DEBUG`, `INFO`, `WARNING` o `ERROR` |
| `logger` | siempre | Nombre del logger, por ejemplo `app.actions` o `uvicorn.access` |
| `message` | siempre | El mensaje renderizado |
| `service` | siempre | `servers` |
| `request_id` | mientras se procesa un request o una entrega correlacionada | Ver [identificadores de request](#identificadores-de-request) |
| `trace_id`, `span_id` | mientras hay un span activo | Identificadores hexadecimales en minúscula de ese span |
| `exception` | cuando la línea reporta una excepción | El traceback como un único string |

Las líneas pueden llevar miembros adicionales con identificadores y resultados, como
`server_id`, `actor_user_id` o `status`.

`LOG_LEVEL` selecciona el nivel mínimo: `DEBUG`, `INFO` (por defecto), `WARNING` o
`ERROR`, sin distinguir mayúsculas. Un valor vacío significa `INFO`; cualquier otro valor detiene
el arranque con un error de validación. Se lee del entorno del proceso o de
`.env`.

| Nivel | Significado en este servicio |
| --- | --- |
| `ERROR` | Una falla impidió la operación: un error de request no manejado, un evento entrante que no se pudo aplicar y queda pendiente |
| `WARNING` | Una anomalía que no la impidió: un evento entrante rechazado, una lectura fallida de Communications, una publicación que se va a reintentar |
| `INFO` | Una acción iniciada por un usuario o por el sistema tuvo efecto: una línea de `app.actions` por cada cambio confirmado, más las líneas de arranque y de acceso |
| `DEBUG` | Contexto técnico en los límites de integración: decisiones de acceso internas, lecturas de Communications, publicaciones confirmadas, entregas aplicadas, imágenes almacenadas |

`DEBUG` se aplica a los loggers propios `app.*` de este servicio. Las bibliotecas se quedan en `INFO`
porque su salida de debug es detalle a nivel de cable que puede contener payloads o
parámetros de conexión.

Cada cambio completado de servidor, categoría, canal, orden de navegación, rol, invitación,
membresía, moderación, reporte, transferencia de ownership, emoji, palabra prohibida y
configuración escribe una línea `INFO` desde `app.actions` después de que su transacción
se confirma.
Las repeticiones idempotentes y los requests que no cambian nada no escriben ninguna. Los endpoints internos
de decisión de acceso que Communications y Notifications llaman por cada
mensaje loguean solo en `DEBUG`.

Las líneas de log contienen UUIDs, conteos y resultados. Nunca contienen direcciones de e-mail,
tokens ni links de invitación, credenciales, headers de autorización, cuerpos de request,
texto de mensajes, motivos de reportes o de moderación, ni nombres escritos por usuarios. La línea
de acceso conserva el path y descarta el query string, que lleva texto de búsqueda.

### Identificadores de request

El Gateway envía `X-Request-ID` con cada request. Servers acepta un valor
que coincida con `^[A-Za-z0-9._-]{8,128}$`; un valor ausente o distinto se reemplaza por
un UUID generado. El identificador se agrega a cada línea de log de ese request,
se devuelve en el header de respuesta `X-Request-ID` y se reenvía a Communications
en la lectura del destino de un reporte de mensaje. Una entrega de RabbitMQ consumida cuyo
`correlation_id` de AMQP pasa la misma verificación se loguea bajo ese identificador.

Los eventos publicados por Servers no llevan `correlation_id`; consultá
[Observability](docs/architecture.md#observability) en el documento de
arquitectura para conocer el motivo.

### Trazas (tracing)

El tracing usa OpenTelemetry y exporta OTLP sobre HTTP a cualquier colector
compatible. Está **desactivado** salvo que se defina `OTEL_EXPORTER_OTLP_ENDPOINT`: sin esa variable
no se crea ningún exportador, hilo en segundo plano ni parche de bibliotecas, y no se hace
ninguna llamada de red.

| Variable | Valor por defecto | Leída por | Propósito |
| --- | --- | --- | --- |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | sin definir (tracing desactivado) | Servers y el SDK | URL base del colector; los spans se envían a `<endpoint>/v1/traces`. Debe ser `http` o `https` sin credenciales embebidas; de lo contrario, el arranque falla |
| `OTEL_SERVICE_NAME` | `discordia-servers` | Servers | `service.name` de los spans exportados |
| `OTEL_EXPORTER_OTLP_HEADERS` | sin definir | el SDK | Headers de autenticación del colector; es un secreto y nunca se loguea |
| `OTEL_TRACES_SAMPLER`, `OTEL_TRACES_SAMPLER_ARG` | valor por defecto del SDK (`parentbased_always_on`) | el SDK | Política de muestreo |

Estos son los nombres estándar de OpenTelemetry, y el SDK los lee **solo del entorno
del proceso**. No se cargan desde `.env`; exportalos en
la shell o en el entorno del deploy:

```bash
OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318 uv run uvicorn app.main:app --host 127.0.0.1 --port 8002
```

Cuando está activado, un request produce un span de servidor con spans hijos para sus
sentencias de PostgreSQL y su llamada saliente a Communications; las publicaciones
y entregas de RabbitMQ producen sus propios spans. `/livez` y `/readyz`
no se trazan. Los spans registran el texto de las sentencias sin los valores enlazados y el path
del request sin su query string. Los spans se exportan en segundo plano, así que un
colector inaccesible no demora ni hace fallar los requests.

Los gauges diarios de Datadog configurados por `DATADOG_*` son un exportador separado y
no se ven afectados por estas configuraciones.

## Emojis personalizados (DIS-92)

Los miembros leen `GET /api/v1/servers/{server_id}/emojis`; el owner, los administradores
y quienes tienen la nueva concesión `manage_emojis` los suben (`POST`, multipart `name` +
`image` PNG/WebP/GIF de hasta 5 MiB) y los eliminan, hasta 50 por servidor.
Communications verifica las nuevas reacciones personalizadas con
`POST /internal/v1/custom-emoji-decisions`. Consultá el
[contrato de emojis personalizados](docs/contracts/custom-emojis-v1.md). La migración
`0019_custom_emojis` agrega la tabla y el permiso; no se agregan variables de entorno ni
dependencias.

## Decisiones de menciones en canales

`POST /internal/v1/channel-mention-decisions` brinda la autorización autoritativa de menciones
y la resolución de la audiencia de destinatarios para Communications (DIS-366).
Consultá la [API y política v1](docs/contracts/channel-mention-decisions-v1.md).
Recibe el `user_id`, `server_id` y `channel_id` del autor, y entre 1 y 20
destinos de mención (`user`, `role` o `everyone`). Los destinos se deduplican
conservando su primera aparición.

El autor debe ser un miembro actual con capacidad de enviar en el canal de texto
(teniendo en cuenta los overrides del canal y los silenciamientos). El permiso de nivel servidor `mention_everyone`
autoriza tanto las menciones `@role` como `@everyone`; los owners y administradores
omiten esta verificación. Los usuarios destinatarios y los IDs de membresía de origen se resuelven en el mismo snapshot de solo lectura según
la visibilidad del canal (`view_channels`), donde un silenciamiento del destinatario no le quita visibilidad.
Las menciones están sujetas a un tope de 1.000 destinatarios distintos: las menciones individuales tienen prioridad,
las menciones masivas se evalúan en orden de aparición y cualquier mención masiva que haría
que la unión supere los 1.000 usuarios distintos se degrada por completo a `plain_text`.
La expansión en PostgreSQL se limita a 1.001 candidatos por destino masivo para detectar el exceso
sin cargar filas de forma ilimitada.

La migración `0017_mention_everyone` amplía el check constraint de `role_permissions`
y actualiza el catálogo y `/readyz`. El downgrade se niega de forma transaccional a continuar
si queda alguna concesión de `mention_everyone`.

## Selector de menciones en canales

`GET /api/v1/servers/{server_id}/channels/{channel_id}/mention-options` les da a
quienes actualmente pueden escribir en el canal referencias mínimas a usuarios visibles o IDs y nombres
de roles permitidos. Cada página acotada reutiliza la política de envío/visibilidad de menciones; esta
lectura no abre el directorio administrativo ni autoriza un mensaje posterior.
Consultá el [contrato del selector](docs/contracts/channel-mention-options-v1.md) para ver
esquemas, ciclo de vida, fixtures de clientes y el runner aislado con Gateway real.
No se requieren nuevas migraciones, variables de entorno ni dependencias.

## Overrides de roles por canal

Las excepciones por rol pueden permitir o denegar el acceso en un canal sin cambiar el
rol en otros lugares. Consultá la [API y política v1](docs/contracts/channel-role-overrides-v1.md)
y el [registro de decisión breve](docs/adr/0011-channel-role-overrides-es.md). La navegación y
ambas formas del proveedor interno de acceso aplican la misma regla; la entrega de texto existente
también necesita la imagen compatible de Communications. Los editores son trabajo separado de App.

La migración `0012_channel_role_overrides` sigue a la base principal
`0011_add_reactions`. Agrega una tabla de reglas con alcance y una revisión persistente
e independiente de edición de canales. Drená los escritores viejos de Servers antes de migrar; readiness
requiere los nuevos objetos y los checks validados. No se requiere ninguna nueva variable de entorno ni
dependencia. El downgrade se niega si hay reglas retenidas o cualquier revisión de canal
avanzada, incluso después de borrar las reglas: preferí la reparación hacia adelante después de usarla.
El historial de migraciones independiente de métricas en dev debe reconciliarse en la integración
antes del deploy; no borres ninguno de los dos historiales ni trates este branch de trabajo como ese merge.

## Reportes de moderación

Los miembros actuales crean reportes de usuarios o de mensajes accesibles del servidor en
`POST /api/v1/servers/{server_id}/moderation/reports`. Los owners actuales, los administradores
explícitos y los miembros con `ban_members` listan los reportes pendientes y los marcan
`reviewed` o `dismissed` mediante la misma familia de rutas. Ninguna respuesta se
puede cachear. El [contrato v1 de reportes](docs/contracts/moderation-reports-v1.md)
define formas públicas estrictas, identidad de reintento, unicidad de destino pendiente, orden
del cursor, errores seguros, identificadores retenidos y la decisión interna de metadatos
de Communications.

Definí `COMMUNICATIONS_BASE_URL` con el origen interno compatible de Communications para
habilitar los nuevos reportes de mensajes. Servers usa `COMMUNICATIONS_TIMEOUT_SECONDS` y los
existentes `INTERNAL_SERVICE_AUTH_HEADER`/`INTERNAL_SERVICE_CREDENTIAL`; no envía
motivo, identidad de quien reporta, contenido ni afirmaciones de permisos. Si el origen falta o
no está disponible, los reportes de usuarios y la revisión de moderadores siguen operativos mientras que los nuevos
reportes de mensajes fallan en modo cerrado. Los orígenes no locales requieren HTTPS.

## Migraciones

Aplicá las migraciones antes de iniciar el servicio:

```bash
uv run alembic upgrade head
uv run alembic check
```

La migración `0005_category_name_uniqueness` precede a la revisión de suspensión.
Agrega un nombre de categoría normalizado exacto por servidor. La migración se detiene cuando las filas existentes contienen pares
`(server_id, name)` duplicados; deliberadamente no renombra ni elimina esas
filas, así que resolvelas explícitamente antes de reintentar. Hacé rollback de la aplicación
antes de hacer downgrade a `0004_manage_messages`; el downgrade elimina
solo el constraint de nombre de categoría.

La migración `0006_server_suspension` sigue a esa revisión de categorías y agrega el estado
de auditoría de suspensión anulable y el vocabulario de outbox `servers.access_changed.v1`.
`/readyz` requiere esta revisión. Aplicala antes de deployar los endpoints de suspensión
del staff o un publisher de outbox que pueda emitir el nuevo evento. No elimina
contenido de la comunidad ni concede nuevos permisos de rol. Para hacer rollback desde ella, primero
reactivá todos los servidores y manejá los eventos de cambio de acceso retenidos según el
plan de retención del deploy; su downgrade falla intencionalmente mientras quede alguno de los dos.

La migración `0007_member_mutes` sigue a la revisión de suspensión y agrega la
tabla de silenciamientos con alcance de membresía y el índice de decisión actual. `/readyz` requiere esta
revisión. No agrega ninguna variable de configuración ni dependencia; su downgrade elimina
solo el historial de silenciamientos después de que las revisiones de esquema más nuevas siguen en su lugar.

La migración `0008_server_deletion` agrega los campos de auditoría de servidor terminal, las operaciones
`server_deletions` retenidas y el vocabulario de outbox `servers.server_deleted.v1`.
Deployá los consumers de Communications y Notifications antes de habilitar el producer
de Servers, y después aplicá esta migración antes de iniciar la nueva imagen de Servers. Su
downgrade solo está permitido antes de que exista cualquier servidor terminal o evento de eliminación;
después de una eliminación, la recuperación es solo hacia adelante.

La migración `0009_channel_ordering` sigue a la revisión de eliminación de servidores. Agrega un
`servers.order_version` positivo, posiciones de categorías basadas en cero por servidor y
posiciones de canales basadas en cero por `(server_id, category_id)`, tratando null como el
grupo General. Las filas existentes se completan sin pérdida en su orden previo
`(created_at, id)`; la migración no crea una categoría General ni cambia
la categoría de ningún canal. Aplicala antes de deployar código que escriba posiciones, porque
las nuevas columnas pasan a ser non-null y `/readyz` requiere ambos constraints de orden. Su
downgrade conserva cada categoría, canal y ubicación, pero necesariamente descarta
el orden manual y la revisión de concurrencia.

La migración `0010_server_settings` agrega `banner_url` anulable, `settings_version`
bigint positivo con valor por defecto 1 y el vocabulario de outbox `servers.settings_changed.v1`.
Las raíces activas y terminales existentes conservan sus datos previos.
`/readyz` requiere exactamente esta revisión, columnas/valores por defecto de configuración compatibles,
checks validados de configuración/versión y de outbox, y todos los objetos requeridos previamente.
El nuevo tipo de evento se admite en el almacenamiento; los guardados de nombre lo ponen en cola y el
worker existente lo selecciona cuando la configuración del broker está definida. No se requiere ninguna nueva variable
de entorno.

Drená/detené los procesos viejos de Servers antes de aplicar esta migración y después iniciá la
imagen compatible: el binario viejo requiere exactamente `0009_channel_ordering` y
no puede seguir listo contra el nuevo esquema. Entregá la limpieza de referencias de imagen terminales
junto con las proyecciones de esquema/lectura antes de habilitar futuros escritores/clientes de configuración.
Esos escritores también deben esperar a sus consumers de eventos requeridos.

Preferí la reparación hacia adelante después de ediciones de configuración. Antes de un downgrade de esquema, detené
los escritores de configuración y retirá los formularios de edición pendientes. El downgrade se niega ante cualquier
banner no nulo, revisión de configuración mayor a 1 o fila de evento de configuración retenida,
incluidas las filas publicadas/fallidas. Nunca elimina intenciones para que el rollback pase.
Un downgrade permitido elimina solo las nuevas columnas/check y restaura el vocabulario
de eventos previo; los nombres/íconos y los bytes del proveedor se conservan. Consultá el
[contrato de medios/datos](docs/contracts/server-settings-media-v1.md#schema-rollout-and-rollback-owned-by-dis-304).

La migración `0011_add_reactions` sigue a `0010_server_settings` y amplía solo
`ck_role_permissions_permission`. No concede nada a los roles existentes y deja
sin cambios las concesiones base de roles nuevos/bootstrap. `/readyz` requiere exactamente la nueva
revisión y un CHECK de permisos validado con el vocabulario completo de once nombres,
además de los checks de esquema existentes. Un sello de revisión por sí solo no alcanza.
No hay nuevas variables de entorno ni dependencias.

Drená/detené la imagen vieja de Servers antes de migrar y después iniciá la imagen compatible:
el binario viejo requiere exactamente la revisión 0010. Deployá Servers antes de que un consumer
de Communications empiece a solicitar `add_reactions`. Los validadores de roles y miembros de Web/Android
deben aceptar el nuevo nombre antes de concederlo en comunidades usadas por esos clientes;
esa compatibilidad de App es responsabilidad de DIS-322. La UI de administración de roles es aparte.

Para hacer rollback, detené los escritores y eliminá explícitamente cada concesión de `add_reactions` mediante
la API existente de permisos de roles antes de hacer downgrade a `0010_server_settings` e
iniciar la imagen vieja. El downgrade rechaza transaccionalmente las concesiones de reacciones restantes,
sin eliminarlas ni cambiar la revisión. Preferí la reparación hacia adelante después de usarla.

La migración `0015_moderation_reports` sigue al head combinado de métricas/overrides de canal
`0014_merge_channel_overrides`. Agrega almacenamiento vacío de reportes, identidad de reintento
retenida, invariantes validadas de destino/revisión, búsqueda del más nuevo al más antiguo y unicidad
concurrente de destino pendiente. `/readyz` requiere la tabla, los tres índices y los
cinco checks validados. Aplicala antes de iniciar esta imagen; deployá la decisión de metadatos
compatible de Communications antes de habilitar clientes de reportes de mensajes.

La migración no inventa reportes históricos ni copia contenido de mensajes. Su
downgrade solo está permitido antes de que se retenga el primer reporte. Después de usarla, preservá
la evidencia y el esquema, hacé rollback de la exposición a clientes si hace falta y usá reparación
hacia adelante en lugar de un downgrade destructivo. Las nuevas configuraciones de Communications son
solo de runtime y no cambian la identidad de migración ni exponen la credencial interna.

La revisión de integración `0016_merge_reports_words` preserva ambos historiales independientes
`0015_moderation_reports` y `0015_forbidden_words`. Deployá y verificá
este único head combinado; no reescribas ninguna de las migraciones aplicadas para linealizarlas.

La migración `0015_moderation_audit` sigue al historial combinado de overrides de canal y métricas
en `0014_merge_channel_overrides`. Agrega una tabla de auditoría de solo agregado con alcance de servidor,
completa retroactivamente solo las acciones de silenciamiento y ban reconstruibles, y le concede al
rol de runtime un acceso acotado a la tabla. Drená los escritores viejos de Servers antes de migrar para que
cada acción de moderación local posterior y su entrada de auditoría se confirmen juntas. No se requiere ninguna
nueva variable de entorno ni dependencia.

Readiness requiere exactamente la revisión, la forma de la tabla, la unicidad del evento de origen,
los checks de acción/forma de origen y el índice del más nuevo al más antiguo. Deployá el consumer compatible
de Servers antes de habilitar el producer de eliminación de mensajes de Communications. Una vez que existe
algún historial, el downgrade se niega a borrarlo; conservá el esquema y usá reparación
hacia adelante. Las eliminaciones históricas de mensajes intencionalmente no se completan retroactivamente.

La revisión de integración `0018_merge_moderation_audit` preserva el historial independiente
`0015_moderation_audit` junto a `0017_mention_everyone`. `/readyz`
requiere este único head combinado más cada objeto de reportes de moderación y de auditoría.
Drená los escritores viejos de Servers, migrá y después iniciá la imagen compatible; no
reescribas ninguno de los branches para linealizarlo. Un downgrade por debajo del merge debe pasar
las reglas de rechazo propias de ambos branches, así que los reportes o el historial de auditoría retenidos mantienen el
esquema en su lugar y requieren reparación hacia adelante.

La migración `0019_investigation_indexes` sigue a `0018_merge_moderation_audit` y
agrega dos índices aditivos y no únicos para los dossiers del staff:
`(target_user_id, created_at, id)` en `moderation_reports` y
`(target_user_id, occurred_at, id)` en `moderation_audit_entries`. No cambia datos.
Su downgrade elimina solo esos dos índices. No se requiere ninguna nueva variable de entorno ni
dependencia.

La revisión de integración `0020_merge_investigation_indexes` la une con el
historial independiente `0019_custom_emojis` sin reescribir ninguno de los branches. `/readyz`
requiere este único head combinado más ambas definiciones de índices de investigación y los
objetos de emojis personalizados, así que migrá antes de iniciar la imagen compatible. Un downgrade
por debajo del merge debe pasar las reglas propias de ambos branches: los emojis personalizados retenidos o
las concesiones de `manage_emojis` lo rechazan.

La revisión `0021_live_dispatch` agrega `servers.live_seq` (valor por defecto constante `1`, sin
reescritura de la tabla) con su check de positividad, y admite `servers.live_dispatch.v1` en
el check de eventos del outbox. `/readyz` requiere este head, la columna, su check y
el vocabulario ampliado, así que migrá antes de iniciar la imagen compatible. Su
downgrade elimina solo las filas de outbox de live-dispatch no entregadas, que repiten estado
que las tablas ya contienen, y después restaura el check previo y elimina la columna.
No se requiere ninguna nueva variable de entorno ni dependencia.

La revisión `0022_outbox_notify` agrega un trigger `AFTER INSERT` a nivel de sentencia en
`community_outbox` que llama a `pg_notify('community_outbox', '')`. PostgreSQL
lo entrega solo cuando la transacción que inserta se confirma, y una conexión de escucha
dedicada por proceso despierta al publisher, así que un proceso inactivo no emite
ninguna consulta periódica al outbox. `/readyz` requiere este head y el trigger habilitado.
`RABBITMQ_POLL_INTERVAL_SECONDS` conserva su nombre pero ahora define solo el barrido
de seguridad (por defecto 30 segundos); un deploy que todavía lo define en `1` sigue consultando
cada segundo. El downgrade elimina solo el trigger y su función.

Generá una revisión después de agregar o cambiar modelos:

```bash
uv run alembic revision --autogenerate -m "change description"
```

## Ejecución

```bash
uv run uvicorn app.main:app --host 127.0.0.1 --port 8002
```

El entorno de Docker lo administra el repositorio `discordia-infra`.

Crear un servidor confirma un evento de outbox inicial `servers.membership_changed.v1`
para su owner. La migración `0003_owner_membership_backfill` encola la misma entrada
de proyección para los owners de servidores creados antes de que existiera este comportamiento, lo que permite que
Notifications sirva snapshots de no leídos tanto para comunidades viejas como nuevas.

La eliminación de un canal confirma una barrera de acceso inmediata y una fila de outbox durable.
El Compose local provee la configuración `RABBITMQ_*` para que el publisher en segundo plano pueda
enviar `servers.channel_deleted.v1`, `servers.membership_changed.v1`,
`servers.access_changed.v1`, `servers.permissions_changed.v1` y
`servers.server_deleted.v1`, además de `servers.settings_changed.v1`, y Servers pueda
consumir receipts de canal/servidor de ambos dueños de datos más el evento de auditoría estricto
`communications.message_deleted_by_moderator.v1` en su cola de trabajo durable
dedicada. Sin configuración del broker, el outbox queda
pendiente. El worker común mapea y selecciona las filas de cambio de permisos cuando arranca
con configuración de RabbitMQ; una intención puede quedar pendiente mientras el broker está ausente
o no disponible, el reintento/progreso está pendiente, o el ruteo y la confirmación no
se completaron. La respuesta HTTP nunca significa que una proyección downstream o la invalidación
de sesiones ya esté completa. Consultá la
[decisión sobre eventos de eliminación](docs/adr/0002-channel-deletion-events-es.md).

El [contrato de versionado de acceso por roles](docs/adr/0006-role-access-versioning-es.md)
también se aplica a los cambios de permisos de roles. DIS-216 activa la publicación para
los silenciamientos de miembros; DIS-178 agrega el producer de reemplazo y DIS-190 agrega intenciones
de eliminación seleccionadas por el mismo publisher. Los producers de asignaciones y los consumers de
cambios de permisos siguen pendientes.

Aplicar o revocar manualmente un silenciamiento de miembro confirma el estado del silenciamiento, incrementa
el `access_version` del servidor y agrega una fila de outbox `servers.permissions_changed.v1`
en la misma transacción. La publicación al broker se reintenta con un ID de evento
estable. Los consumers deben volver a consultar a Servers; el evento es un aviso de invalidación y no
una autoridad de permisos. La configuración `RABBITMQ_*` existente publica este evento,
así que los producers de silenciamiento, de reemplazo de permisos y de eliminación de roles no agregan
variables de configuración. Los payloads de silenciamiento de miembros pueden llevar `effective_until`;
los eventos de reemplazo y eliminación de roles usan un payload separado con alcance de servidor.

| Endpoint | Proceso local | Docker Compose |
| --- | --- | --- |
| Liveness | `http://127.0.0.1:8002/livez` | `http://127.0.0.1:18002/livez` |
| Readiness | `http://127.0.0.1:8002/readyz` | `http://127.0.0.1:18002/readyz` |
| OpenAPI | `http://127.0.0.1:8002/docs` | `http://127.0.0.1:18002/docs` |

Los clientes usan el path base público protegido
`http://127.0.0.1:18006/api/v1/servers` a través del Gateway. No deben llamar
al puerto directo de Servers ni proveer ellos mismos headers de identidad confiables.
`GET /api/v1/servers` devuelve solo los servidores actuales del usuario autenticado,
con la membresía más nueva primero, en páginas de hasta 100. Pasá el `next_cursor` devuelto
como `cursor` para la página siguiente; un cursor ausente o ajeno se rechaza. Ningún
nombre de servidor ni lista de membresías se cachea en el cliente como autoridad.
La [decisión sobre descubrimiento de servidores del miembro](docs/adr/0013-member-server-discovery-es.md)
explica la paginación, la vida útil del cursor y por qué esta lectura no necesita ningún evento del broker.

### Transferencias de ownership

El owner actual puede proponer transferir un servidor a otra **encarnación de membresía
actual**. Los clientes envían el `membership_id` del destino, en lugar
de solo un ID de usuario estable, para que un usuario que se va y luego vuelve a unirse no pueda aceptar
una propuesta anterior. El Gateway provee el actor autenticado; los cuerpos de request
nunca proveen un owner, usuario de origen, timestamp de auditoría ni identidad confiable.

`POST /api/v1/servers/{server_id}/ownership-transfers` acepta exactamente:

```json
{"target_membership_id":"00000000-0000-4000-8000-000000000211"}
```

Solo el owner actual puede proponer. El destino debe ser otra membresía
actual en el mismo servidor activo. Una nueva propuesta exitosa devuelve `201`;
un reintento exacto de la misma propuesta todavía pendiente devuelve su auditoría retenida con
`200`. Una propuesta pendiente válida para un destino distinto devuelve
`409 {"detail":"Ownership transfer already pending"}`. Apuntar al owner
actual devuelve `422 {"detail":"Ownership transfer target must differ from owner"}`.
Un destino ausente, que se fue o ajeno devuelve `404 {"detail":"Member not found"}`.
No hay endpoint de cancelación manual ni un listado público del historial.

Los participantes reciben esta representación de auditoría sin envoltorio:

```json
{
  "id":"00000000-0000-4000-8000-000000000213",
  "server_id":"00000000-0000-4000-8000-000000000214",
  "from_user_id":"00000000-0000-4000-8000-000000000210",
  "to_user_id":"00000000-0000-4000-8000-000000000211",
  "target_membership_id":"00000000-0000-4000-8000-000000000212",
  "status":"pending",
  "created_at":"2026-10-14T12:00:00Z",
  "resolved_at":null
}
```

Los estados posibles son `pending`, `accepted`, `rejected` y `cancelled`.
`GET /api/v1/servers/{server_id}/ownership-transfers/pending` devuelve la auditoría
pendiente actual solo al owner actual o a la membresía de destino exacta. Los demás
miembros, una propuesta inexistente y los servidores inaccesibles reciben el mismo
`404 {"detail":"Ownership transfer not found"}`, que no revela información. Un intento de
lectura de la pendiente después de que la membresía de destino se fue también devuelve ese `404`; no
expone la auditoría de la transferencia retenida.

Solo el usuario de destino retenido puede pedir resolver una propuesta, y aceptar o
rechazar requiere la membresía de destino actual exacta de ese usuario:

```http
PUT /api/v1/servers/{server_id}/ownership-transfers/{transfer_id}
Content-Type: application/json

{"decision":"accepted"}
```

El cuerpo admite solo `"accepted"` o `"rejected"`. Repetir la misma decisión
terminal devuelve la auditoría retenida sin otra mutación. Una decisión posterior distinta
devuelve `409 {"detail":"Ownership transfer already resolved"}`. Un
destino retenido cuya membresía de destino desapareció hace que la auditoría pendiente
se cancele antes de devolver
`409 {"detail":"Ownership transfer no longer actionable"}`. El mismo destino
retenido recibe ese `409` para una propuesta ya cancelada. Un actor distinto
del destino retenido, o una transferencia ausente o de otro servidor, sigue siendo un
`404` que no revela información.

La aceptación cambia `owner_membership_id` una sola vez. El owner saliente sigue siendo
miembro, conserva (o recupera) la asignación del rol base de jerarquía cero y
pierde solo las asignaciones explícitas de roles superiores; el nuevo owner conserva sus
asignaciones existentes. La misma transacción de PostgreSQL registra la auditoría terminal,
incrementa `Server.access_version` una vez y pone en cola una fila de outbox existente
`servers.permissions_changed.v1`. El rechazo, la cancelación y una repetición
terminal no cambian el owner, la versión de acceso, las asignaciones de roles ni el
outbox. Las respuestas de navegación y de la lista de servidores ahora incluyen el
`owner_membership_id` actual como dato de presentación; los clientes igualmente deben basarse en una
verificación de autorización nueva de Servers para una mutación posterior.

Cualquier propuesta pendiente cuya membresía de destino sea eliminada por un ban del servidor se
cancela en esa misma transacción de eliminación de membresía. El servicio también cancela
una propuesta obsoleta antes de devolver el `409` de no accionable al destino retenido.
Una respuesta de transferencia confirma solo la transacción de Servers confirmada: el publisher
de outbox existente puede entregar la invalidación más tarde, reintentarla o quedar pendiente
mientras RabbitMQ no esté disponible. Todo éxito y toda falla esperada de validación,
autorización y dominio de Servers usa `Cache-Control: no-store`.

Para ejercitar el flujo con sesiones reales de Users, ruteo de Gateway, estado de Servers
y un stack de Compose aislado, ejecutá:

```bash
bash scripts/assert-ownership-transfer-contract.sh \
  /absolute/path/to/discordia-infra/.env.test \
  /absolute/path/to/discordia-infra/compose.test.yaml
```

El runner usa fixtures descartables y elimina solo su propio proyecto temporal de
Compose. Demuestra la propuesta, la visibilidad de los participantes, el rechazo,
la aceptación, el estado idempotente, el rechazo de sesiones y la evidencia del estado confirmado;
no convierte la publicación al broker en una garantía HTTP sincrónica.

### Roles y permisos

El objeto de rol v1 compartido y la política de administración están en
[ADR 0007](docs/adr/0007-role-administration-contract-es.md). Servers es dueño de la
política. La creación de roles, el catálogo de roles, el listado de miembros por rol, la enumeración
de miembros actuales y las lecturas de roles de miembros seleccionados, la selección del rol por defecto, el reemplazo
de permisos, la asignación y remoción de miembros y la eliminación de roles usan el path protegido
del Gateway; los adaptadores de clientes no deben llamar directamente al puerto de Servers ni proveer
headers de identidad confiables.

#### Crear un rol

`POST /api/v1/servers/{server_id}/roles` acepta exactamente un campo:

```json
{"name":"  Support Crew  "}
```

Al nombre se le recortan los espacios imprimibles de los extremos; se conservan las mayúsculas y los
espacios internos. Debe contener entre 1 y 100 caracteres después del recorte. Los nombres
en blanco, los caracteres de control u otros no imprimibles (incluso en cualquiera de los extremos),
los valores que no son string y los campos adicionales se rechazan con `422`. Se permiten
nombres iguales, incluido `Member`; los IDs de rol los distinguen.

Quien llama debe ser un miembro actual de un servidor activo. El owner actual o un
miembro con la concesión explícita `administrator` pueden crear un rol. Un administrador
limitado debe tener `manage_roles` y ya contar con las cinco concesiones iniciales en
la unión actual de sus concesiones explícitas. Ni el nombre de un rol, ni la posición de visualización, ni el ID del creador
ni el estado de staff de la plataforma conceden esta autoridad.

El éxito devuelve `201` y el objeto de rol completo de siete campos, sin envoltorio. El
nuevo rol se agrega después de la posición de jerarquía máxima actual, empieza en la
versión 1 y recibe la base de bootstrap en orden lexicográfico:

```json
{
  "id": "2a7c0df1-5bc3-48d3-94c1-0b771c001002",
  "server_id": "7a4e1543-7718-469d-8a54-28d19950ac71",
  "name": "Support Crew",
  "permissions": [
    "connect_voice",
    "create_invites",
    "send_messages",
    "speak",
    "view_channels"
  ],
  "hierarchy_position": 1,
  "version": 1,
  "is_default": false
}
```

La creación no selecciona el rol como predeterminado ni lo asigna a un miembro; esas son
operaciones separadas. Conserva el rol de bootstrap `Member` y sus
asignaciones existentes. El request de creación no es idempotente: cada POST exitoso crea
un nuevo ID de rol, incluso cuando su nombre coincide con un rol existente. No hay
contrato de ID de request ni de reintento exactamente-una-vez.

#### Listar roles

`GET /api/v1/servers/{server_id}/roles` devuelve `200` con `roles`, el
`access_version` actual como string decimal y `next_cursor`. Un catálogo vacío es
`{"roles": [], "access_version": "1", "next_cursor": null}`.
Todo miembro actual de un servidor activo puede leer el catálogo sin
concesiones de administración de roles. Cada ítem usa el mismo objeto de siete campos mostrado arriba.
Las respuestas contienen metadatos de roles y nombres de concesiones explícitas, no asignaciones
de miembros, perfiles ni datos de auditoría de asignaciones.

`limit` vale 50 por defecto y acepta 1–100. Los resultados se ordenan por
`hierarchy_position` ascendente y luego por UUID de rol. Pasá el UUID del último rol de una página como
`cursor`; `next_cursor` contiene ese UUID solo cuando existe otra página y,
en caso contrario, es `null`. Las páginas reflejan el estado actual de forma independiente, en lugar de un
único snapshot congelado. Si el anclaje es desconocido, fue eliminado o pertenece a otro
servidor, la API devuelve `422 {"detail":"Invalid role list cursor"}`; reiniciá
desde la primera página. Cada página repite la revisión de acceso. Si ese valor
cambia mientras se acumulan páginas, descartá el catálogo parcial y reiniciá;
el reordenamiento o la eliminación de roles puede haber movido el anclaje UUID.

#### Reordenar la jerarquía de roles

`PUT /api/v1/servers/{server_id}/roles/order` acepta exactamente:

```json
{
  "role_id": "2a7c0df1-5bc3-48d3-94c1-0b771c001002",
  "before_role_id": "2a7c0df1-5bc3-48d3-94c1-0b771c001003",
  "access_version": "12"
}
```

El rol objetivo se mueve inmediatamente antes de `before_role_id`; `null` lo mueve a la
posición más débil. Este contrato relativo sigue siendo inequívoco cuando las eliminaciones dejaron
huecos numéricos. La posición `0` es el rol base inmutable y queda fuera de la jerarquía
positiva movible. Entre las posiciones positivas, un número menor es más fuerte.

El owner actual puede reordenar cualquier rol positivo. Quien no es owner debe tener actualmente
`administrator` o `manage_roles`, tener al menos un rol positivo asignado, y
solo puede afectar roles estrictamente por debajo de su rol asignado más fuerte. No puede
mover ese rol techo, un rol más fuerte, ni ubicar otro rol en el techo o por encima de él.
Un administrador sin `administrator` también debe poder delegar las concesiones de servidor
y las capacidades de reglas de canal de cada rol que atraviese.

El `access_version` requerido proviene del catálogo. Un valor obsoleto devuelve
`409 {"detail":"Role order version conflict"}` antes de revelar el objetivo. Un
movimiento real conserva el conjunto existente de posiciones numéricas, incrementa la `version` de cada rol
atravesado, avanza la revisión de acceso del servidor una vez y confirma una intención
`servers.permissions_changed.v1`. Un no-op verificado no cambia ninguno de ellos.
El éxito devuelve el objeto de rol común movido más el `access_version`
confirmado como string decimal; luego los clientes recargan el catálogo para reconciliar cada rol
desplazado.

La jerarquía es autoritativa en dos lugares. Las verificaciones de moderación existentes siguen
exigiendo que el rol positivo más fuerte del actor supere al del objetivo. Para un
permiso de canal, gana el rol asignado más fuerte con un allow o deny explícito;
los roles sin esa regla heredan la siguiente decisión explícita inferior, y
la unión de concesiones de nivel servidor se usa solo cuando ningún rol asignado decide. El
rol base se evalúa después de cada rol positivo. La omisión para owner/administrador,
el tipo de canal, los prerrequisitos de visibilidad y los silenciamientos no cambian.

#### Listar los miembros asignados a un rol

`GET /api/v1/servers/{server_id}/roles/{role_id}/members` devuelve `200` con una
página acotada de asignaciones explícitas actuales. Su `limit` opcional vale por defecto
50 y debe estar entre 1 y 100. Su `cursor` opcional es un UUID de membresía
devuelto como `next_cursor`. Los UUIDs o valores mal formados, y los campos de query desconocidos,
reciben una respuesta `422` segura.

El actor primero debe ser un miembro actual del servidor activo solicitado, y luego
debe ser su owner, tener una concesión explícita `administrator` o tener
`manage_roles`. Esta lectura no aplica el techo de concesiones de mutación: un administrador
limitado puede listar un rol cuyas concesiones superan las propias. La identidad
del actor proviene del Gateway, no de un campo del request. Ni el nombre de un rol ni el estado de staff
de la plataforma conceden autoridad. Un no miembro o un servidor inaccesible o suspendido
recibe `404 {"detail":"Server not found"}`; un miembro actual sin
autoridad de administración de roles recibe `403 {"detail":"Missing required permission"}`.
El servicio verifica la autoridad antes de resolver el rol o el cursor. Un
request autorizado para un rol inexistente o ajeno recibe `404 {"detail":"Role not found"}`.

Solo se devuelven las asignaciones explícitas unidas a membresías actuales en este servidor.
La selección del rol por defecto por sí sola no crea ninguna asignación; un ingreso posterior
recibe el rol por defecto seleccionado como asignación explícita. Si un miembro se va y
vuelve a unirse, el nuevo UUID de membresía no restaura las asignaciones de la encarnación
de membresía anterior.

La respuesta contiene solo referencias a membresías y usuarios. Cada objeto de miembro
tiene exactamente `membership_id` y `user_id`:

```json
{
  "members": [
    {
      "membership_id": "00000000-0000-4000-8000-000000000001",
      "user_id": "00000000-0000-4000-8000-000000000002"
    }
  ],
  "next_cursor": null
}
```

Los miembros se ordenan por UUID de membresía ascendente. El servidor obtiene como máximo
`limit + 1` asignaciones para determinar si existe otra página y devuelve
como máximo `limit` miembros. `next_cursor` es el último UUID de membresía devuelto
solo cuando existe otra fila; en caso contrario es `null`. Un rol existente sin
asignaciones actuales devuelve `{"members":[],"next_cursor":null}`.

El cursor debe seguir identificando una membresía actual y asignada en este servidor
y rol. Un anclaje inexistente, que se fue, sin asignar, de otro servidor o de otro rol
devuelve `422 {"detail":"Invalid role member list cursor"}` después de las verificaciones de actor y
de rol. Reiniciá desde la primera página. Cada página vuelve a verificar la autoridad y lee
las asignaciones actuales de forma independiente; las páginas no forman un snapshot ni un
lease de autorización, así que un cambio puede invalidar un cursor posterior. Los resultados omiten
campos de auditoría de asignaciones, perfiles, email, estado de cuenta y de sesión, contenido
privado y permisos efectivos.

Los éxitos y los errores esperados de identidad, validación y dominio propios de Servers
usan `Cache-Control: no-store`, incluidos los UUIDs de path mal formados. Los errores de
sesión e ingreso del Gateway conservan su contrato existente. Listar no cambia
asignaciones, roles ni el estado del rol por defecto, versiones de acceso ni filas de outbox.

Verificá este flujo mediante el runner de contrato aislado con Gateway real. Definí
`infra_dir` con el path absoluto de tu checkout de `discordia-infra`:

```bash
infra_dir=/absolute/path/to/discordia-infra
bash scripts/assert-member-role-contract.sh \
  "$infra_dir/.env.test.example" \
  "$infra_dir/compose.test.yaml"
```

#### Seleccionar el rol por defecto para futuros miembros

`PUT /api/v1/servers/{server_id}/default-role` acepta exactamente un UUID
obligatorio, `role_id`:

```json
{"role_id":"2a7c0df1-5bc3-48d3-94c1-0b771c001002"}
```

El rol debe pertenecer al servidor solicitado. El owner actual o un miembro
actual con la concesión explícita `administrator` pueden seleccionar cualquier rol, incluso
uno sin concesiones. Un administrador limitado debe tener `manage_roles`, y cada
concesión explícita del rol seleccionado ya debe estar en la unión actual de concesiones
de ese miembro. El servicio verifica la membresía y la autoridad actuales antes de
buscar el objetivo, y repite esas verificaciones después de esperar el lock de mutación
del servidor. Ni los nombres de roles, ni la posición en la jerarquía, ni el ID del creador ni el estado de staff
de la plataforma conceden autoridad.

El éxito devuelve `200` con el objeto de rol existente de siete campos, sin envoltorio, y
`is_default: true`; es la misma representación que usa el catálogo. Seleccionar
el rol que ya es el actual también devuelve `200` después de las mismas verificaciones nuevas.

```json
{
  "id": "2a7c0df1-5bc3-48d3-94c1-0b771c001002",
  "server_id": "7a4e1543-7718-469d-8a54-28d19950ac71",
  "name": "Support Crew",
  "permissions": ["send_messages", "view_channels"],
  "hierarchy_position": 4,
  "version": 1,
  "is_default": true
}
```

La operación cambia solo `Server.default_role_id`. No reescribe
las asignaciones existentes de miembros, no edita concesiones de roles, no incrementa versiones de rol ni
de acceso, ni crea un evento de outbox. Un ingreso posterior por invitación usa el lock compartido
del servidor para recibir una única elección completa de rol por defecto: un ingreso ordenado antes de la
selección obtiene el rol anterior, y uno ordenado después obtiene el rol seleccionado.
La transacción de ingreso confirma juntos la nueva asignación, un incremento de la versión de acceso
y la intención de outbox habitual `servers.membership_changed.v1`. Ese evento
proyecta la presencia de la membresía; no es un evento de cambio de permisos de rol.
Canjear una invitación siendo ya miembro no agrega el nuevo rol por defecto ni
cambia las asignaciones de ese miembro. Consultá la
[decisión sobre el canje](docs/adr/0003-invitation-redemption-es.md).

El constraint diferido existente del mismo servidor `fk_servers_default_role` impide
que el rol seleccionado se elimine al confirmar y sigue siendo una protección final de la base de datos.
Para quitar el rol por defecto actual, primero seleccioná un reemplazo con este
endpoint. La selección cambia solo los ingresos futuros; las asignaciones existentes se mantienen
hasta que se elimina el rol anterior. El request de eliminación luego quita esas
asignaciones junto con el rol anterior. Esta API de selección no agrega ninguna migración de base de datos ni
variable de entorno.

Verificá la selección a través del Gateway real y su posterior ingreso por invitación
con el [runner de contrato de roles](scripts/assert-role-catalog-contract.sh) extendido.

#### Reemplazar los permisos de un rol

`PUT /api/v1/servers/{server_id}/roles/{role_id}/permissions` reemplaza el
conjunto completo de concesiones explícitas del rol. El cuerpo tiene exactamente estos dos campos:

```json
{
  "permissions": ["manage_messages", "view_channels"],
  "version": 7
}
```

`permissions` acepta solo los nombres de la lista permitida: `add_reactions`, `administrator`,
`ban_members`, `connect_voice`, `create_invites`, `manage_channels`,
`manage_messages`, `manage_roles`, `send_messages`, `speak` y
`view_channels`. El array se trata como un conjunto matemático, así que el orden de entrada
y los duplicados no cambian el resultado. Un array vacío quita todas las concesiones.
`version` debe ser la versión actual del rol, positiva y de 64 bits con signo; los strings,
booleanos y números fraccionarios no se convierten. Los nombres desconocidos, los campos faltantes o
adicionales y los valores mal formados devuelven `422`.

El owner actual o un miembro con la concesión explícita `administrator` pueden
reemplazar cualquier conjunto de la lista permitida. Un administrador que se basa en `manage_roles` ya debe
tener tanto cada concesión actual del rol objetivo como cada concesión solicitada en
la unión actual de sus concesiones explícitas. Ni los nombres de roles, ni la jerarquía de visualización ni el estado
global de staff conceden esta autoridad. Un miembro sin autoridad de owner,
administrador o manage_roles, o un administrador limitado que no cumple alguno de los dos
techos de concesiones, recibe `403 {"detail":"Missing required permission"}`.

Si el objetivo actualmente concede `administrator`, quitarlo devuelve
`409 {"detail":"Cannot remove your own administrator permission"}` cuando la
membresía actual del actor tiene asignado ese rol. Esta protección también se aplica al
owner y a un actor que tiene un segundo rol de administrador. No
se aplica a un rol sin asignar ni a uno asignado solo a otros miembros. Un
reemplazo autorizado devuelve `200` con el mismo objeto de rol de siete campos
que usan la creación y las lecturas del catálogo; su array de permisos es único y ordenado.
El rol conserva su ID, nombre, posición, estado de rol por defecto y asignaciones; la
ruta no agrega overrides de canal.
Un objetivo autorizado ausente o de otro servidor devuelve
`404 {"detail":"Role not found"}`; el resultado para un servidor inexistente, inaccesible, suspendido o
del que no se es miembro sigue siendo
`404 {"detail":"Server not found"}`. Una versión obsoleta devuelve
`409 {"detail":"Role version conflict"}`.

Después del lock de mutación del servidor, Servers vuelve a verificar la membresía actual, la autoridad,
el rol y la versión enviada antes de decidir si el conjunto cambió.
Un reemplazo real avanza `Role.version` y el
`Server.access_version` de todo el servidor una vez, y almacena exactamente una
fila de outbox `servers.permissions_changed.v1` de forma atómica con las nuevas concesiones.
Esta invalidación conservadora también se aplica a un rol sin asignar o a un cambio
cuyas concesiones se superponen con otro rol. Un conjunto idéntico conserva el timestamp de edición
del rol, ambas versiones y el outbox; una versión obsoleta genera conflicto incluso cuando el
conjunto solicitado es idéntico.

Cada miembro asignado ve las concesiones confirmadas en su siguiente consulta de acceso
autoritativa a Servers. El proveedor interno existente de acceso a canales lee esas
concesiones actuales, así que esta ruta no enumera a los asignados ni emite un evento por
miembro. El payload del evento de rol contiene solo `server_id`, `access_version`,
`actor_id` y `changed_at`. El publisher de outbox existente lo entrega
de forma asincrónica y puede reintentar el mismo evento; la entrega del broker no promete
el desalojo inmediato del socket, la actualización del cliente ni protección para una decisión de acceso
que ya está en curso. Hacer rollback del código del endpoint no deshace los cambios de concesiones
confirmados ni elimina las filas de outbox pendientes.

Los éxitos de roles y las respuestas esperadas de cuerpo, path, dominio e identidad confiable
usan `Cache-Control: no-store`. Los contratos existentes de errores de sesión e ingreso del Gateway
siguen vigentes; una identidad de usuario confiable inválida devuelve `401`.
El reemplazo de permisos de roles no agrega variables de configuración ni migraciones.
Verificá el contrato aislado con Gateway y Servers reales con:

```bash
bash scripts/assert-role-permissions-contract.sh \
  ../../../discordia-infra/.env.test.example ../../../discordia-infra/compose.test.yaml
```

#### Eliminar un rol que no es el predeterminado

`DELETE /api/v1/servers/{server_id}/roles/{role_id}` requiere un cuerpo JSON con
solo la última versión positiva observada del rol:

```json
{"version":4}
```

Usá la `version` del objeto de rol devuelto por el catálogo. Debe ser un
entero JSON estricto de 1 a 9.223.372.036.854.775.807; los booleanos,
strings, valores faltantes y campos adicionales se rechazan con `422`. El actor
proviene de la identidad del Gateway, nunca del cuerpo del request.

El actor debe ser un miembro actual del servidor activo solicitado. El owner
actual o un miembro con la concesión explícita `administrator` pueden eliminar cualquier
rol que no sea el predeterminado. Un administrador limitado también debe tener `manage_roles`, y cada
concesión explícita del rol objetivo debe estar en la unión actual de concesiones de ese miembro.
Bajo el lock de mutación del servidor, Servers lee la membresía y la autoridad actuales
antes de resolver el rol. Ni los nombres de roles, ni la posición en la
jerarquía, ni el ID del creador ni el estado de staff de la plataforma conceden autoridad.
No hay una prohibición separada para eliminar un rol no predeterminado asignado al actor:
el servicio evalúa la autoridad actual antes de quitar cualquier asignación o
concesión.

El éxito es una respuesta `204` vacía con `Cache-Control: no-store`, enviada solo
después de que la transacción se confirma. La operación quita explícitamente las asignaciones de
membresía y las filas de permisos del rol objetivo antes de eliminar el rol.
Los demás roles, membresías y asignaciones se mantienen. Un permiso también concedido por
otro rol sigue aplicándose, y las posiciones de jerarquía no se compactan.

Después de las verificaciones de membresía actual, autoridad y cualquier techo de concesiones del administrador, un
objetivo que sigue siendo el rol por defecto seleccionado devuelve
`409 {"detail":"Default role cannot be deleted"}`. Seleccioná un reemplazo
primero. La verificación del rol por defecto actual tiene prioridad sobre una versión de rol obsoleta;
un request por lo demás elegible pero obsoleto devuelve
`409 {"detail":"Role version conflict"}`. Un request autorizado para un rol ausente
o de otro servidor devuelve `404 {"detail":"Role not found"}`. Un reintento que
sigue pasando las verificaciones nuevas de membresía y autoridad devuelve el 404 de rol ausente
y no genera un segundo incremento de versión ni una intención de outbox.

Cada eliminación exitosa avanza `Server.access_version` una vez y almacena una
intención de outbox `servers.permissions_changed.v1` en la misma transacción,
incluso para un rol vacío o sin asignar. Su payload contiene exactamente las
cuatro claves requeridas: `server_id`, `access_version`, el `actor_id` autenticado
y `changed_at` en UTC. Una decisión de acceso
nueva de Servers observa la remoción del rol confirmada, mientras que una
concesión superpuesta de otro rol sigue vigente. El worker común mapea
`changed_at` y selecciona las filas de cambio de permisos cuando arranca con configuración
de RabbitMQ. Una intención confirmada puede quedar pendiente mientras el broker está ausente o
no disponible, el reintento/progreso está pendiente, o el ruteo y la confirmación no
se completaron. El estado pendiente refleja el progreso de la publicación; el tipo de evento está
mapeado y seleccionado. La publicación no promete el consumo
downstream, el desalojo proactivo de sockets ni la actualización de no leídos, y una
decisión de acceso en curso puede terminar a partir de su snapshot anterior. La limpieza basada en conjuntos
mantiene a los miembros afectados fuera de Python, pero
PostgreSQL retiene el lock de mutación del servidor mientras elimina las filas hijas.

El [runner de contrato de roles](scripts/assert-role-catalog-contract.sh) extendido
cubre el camino real de eliminación por el Gateway junto con la creación de roles, el catálogo,
la selección del rol por defecto y el comportamiento de ingreso por invitación.

#### Asignar o quitar un rol

Usá `PUT /api/v1/servers/{server_id}/members/{membership_id}/roles/{role_id}` sin cuerpo
para asignar un rol, y `DELETE` en el mismo path para quitarlo. El objetivo es una
encarnación actual de `membership_id` en ese servidor, no un ID de usuario; una membresía
creada después de irse tiene un ID nuevo. Todos los IDs del path son UUIDs. El actor
autenticado proviene del Gateway, no de un campo del request.

Ambas rutas devuelven `200` con la misma forma de respuesta acotada para un cambio real
y para un no-op verificado:

```json
{
  "server_id": "7a4e1543-7718-469d-8a54-28d19950ac71",
  "membership_id": "3f04af9e-073a-4621-a1df-020b70110001",
  "role_id": "2a7c0df1-5bc3-48d3-94c1-0b771c001002",
  "assigned": true,
  "access_version": 13
}
```

Para DELETE, `assigned` es `false`. Un cambio real devuelve el
`access_version` recién confirmado; una concesión ya presente o una asignación ausente devuelve la
versión actual sin reescribir los datos de auditoría de la asignación ni agregar un evento.
La versión es un entero positivo de 64 bits con signo.

El actor debe ser un miembro actual de un servidor activo y debe ser su owner,
tener `administrator` o tener `manage_roles`. Un administrador limitado puede asignar o
quitar solo un rol cuyas concesiones explícitas actuales estén todas en la unión actual de
concesiones propia del administrador. Los owners y administradores omiten ese techo. Ni los nombres de roles,
ni la jerarquía de visualización, ni la identidad del creador ni el estado de staff de la plataforma conceden
autoridad. Servers verifica la autoridad antes de resolver los objetivos, y luego resuelve la
membresía antes que el rol. Un servidor inaccesible o un actor no miembro recibe
`404 {"detail":"Server not found"}`; un actor autorizado recibe
`404 {"detail":"Member not found"}` o `404 {"detail":"Role not found"}`
para un objetivo ausente, ajeno u obsoleto. Una verificación fallida de autoridad o de techo
de concesiones devuelve `403 {"detail":"Missing required permission"}`.

Cada cambio real de par confirma la asignación, un incremento de `Server.access_version`
y una intención de outbox `servers.permissions_changed.v1` en la misma
transacción. El payload de la asignación es exactamente `server_id`, `access_version`,
`actor_id` y `changed_at`. Una respuesta exitosa sigue a esa confirmación. Una consulta
de acceso autoritativa nueva evalúa luego la unión actual de concesiones de roles del miembro,
así que las concesiones que sigue aportando otro rol siguen vigentes. El rol por defecto seleccionado
no es una asignación implícita a los miembros actuales; quitar su asignación explícita
no cambia qué rol está seleccionado.

La intención queda en cola como pendiente al confirmar. Si RabbitMQ está configurado y el
worker de outbox compartido de la base integrada arranca, puede intentar la publicación
más tarde. Esta capacidad se hereda de esa base: DIS-182 no agrega ninguna
implementación de publisher, dependencia, configuración de entorno ni migración. El
éxito HTTP informa solo la confirmación en la base de datos; no promete la confirmación del broker,
la actualización de consumers ni el desalojo de sockets. El éxito y los errores esperados
propios de Servers usan `Cache-Control: no-store`, incluidos los paths con UUIDs anidados
mal formados. Las fallas de sesión e ingreso del Gateway conservan sus contratos
existentes.

El mismo [runner aislado con Gateway](#listar-los-miembros-asignados-a-un-rol) verifica
la asignación, la remoción y el listado de miembros con sesiones reales.

#### Leer los miembros actuales y las asignaciones de roles

Estas lecturas sin cuerpo devuelven `200` con los IDs de membresías actuales o las asignaciones
explícitas de roles de un miembro seleccionado a través del prefijo protegido del Gateway:

- `GET /api/v1/servers/{server_id}/members`
- `GET /api/v1/servers/{server_id}/members/{membership_id}/roles`

Ambas aceptan `limit` (por defecto 50, de 1 a 100) y un `cursor` opaco
opcional de como máximo 512 caracteres. Devuelven como máximo `limit` entradas.
El primer endpoint lista las membresías actuales en orden ascendente `(joined_at,
membership_id)`, incluidos los miembros sin asignaciones de roles. Cada objeto de
miembro contiene exactamente `membership_id` y `user_id`. El endpoint de miembro
seleccionado devuelve los IDs actuales de membresía y de usuario, una página de UUIDs ascendentes
de `assigned_role_ids`, una presentación completa de permisos y
`next_cursor`. Devuelve solo asignaciones explícitas; seleccionar un rol por defecto
no fabrica una asignación para un miembro existente.

La respuesta de descubrimiento contiene exactamente `server_id`, `access_version`
como string, `members` y `next_cursor`. Una respuesta de miembro seleccionado
contiene exactamente `server_id`, `membership_id`, `user_id`, `access_version`
como string, `assigned_role_ids`, `permission_presentation` y
`next_cursor`. Los UUIDs son strings JSON; cada página de array tiene como máximo 100
entradas, y `next_cursor` es un string de como máximo 512 caracteres o `null`.
La presentación contiene exactamente:

| Campo | Significado |
| --- | --- |
| `scope` | Siempre `"server"`. |
| `explicit_grants` | La unión completa, ordenada y sin duplicados de las concesiones de todos los roles asignados, independiente de la página de IDs de rol; como máximo once nombres. |
| `is_owner` | Si esta membresía actual es `owner_membership_id`. |
| `is_administrator` | Si la unión de concesiones explícitas del miembro contiene `administrator`. |
| `eligibility` | Booleanos para `add_reactions`, `ban_members`, `connect_voice`, `create_invites`, `manage_channels`, `manage_messages`, `manage_roles`, `send_messages`, `speak` y `view_channels`. |
| `restricted_permissions` | Restricciones actuales ordenadas; un silenciamiento devuelve `["send_messages","speak"]`. |
| `mute_expires_at` | El vencimiento en UTC del silenciamiento activo, o `null`. |
| `evaluated_at` | El instante UTC de PostgreSQL usado para evaluar el vencimiento del silenciamiento. |

Una página de descubrimiento puede verse así:

```json
{
  "server_id": "7a4e1543-7718-469d-8a54-28d19950ac71",
  "access_version": "13",
  "members": [
    {
      "membership_id": "3f04af9e-073a-4621-a1df-020b70110001",
      "user_id": "c7a34336-8c1f-43fa-a42a-020b70110002"
    }
  ],
  "next_cursor": null
}
```

Este ejemplo de miembro seleccionado tiene dos asignaciones. Ambos roles conceden
`view_channels`; la unión completa informa ese permiso una sola vez:

```json
{
  "server_id": "7a4e1543-7718-469d-8a54-28d19950ac71",
  "membership_id": "3f04af9e-073a-4621-a1df-020b70110001",
  "user_id": "c7a34336-8c1f-43fa-a42a-020b70110002",
  "access_version": "13",
  "assigned_role_ids": [
    "2a7c0df1-5bc3-48d3-94c1-0b771c001002",
    "2a7c0df1-5bc3-48d3-94c1-0b771c001003"
  ],
  "permission_presentation": {
    "scope": "server",
    "explicit_grants": ["send_messages", "view_channels"],
    "is_owner": false,
    "is_administrator": false,
    "eligibility": {
      "add_reactions": false,
      "ban_members": false,
      "connect_voice": false,
      "create_invites": false,
      "manage_channels": false,
      "manage_messages": false,
      "manage_roles": false,
      "send_messages": true,
      "speak": false,
      "view_channels": true
    },
    "restricted_permissions": [],
    "mute_expires_at": null,
    "evaluated_at": "2026-10-08T12:00:00Z"
  },
  "next_cursor": null
}
```

Para un miembro actual sin asignaciones, `assigned_role_ids` y
`explicit_grants` están vacíos y `next_cursor` es `null`; no se infiere ningún rol
por defecto. Si se quita uno de dos roles que conceden ambos `send_messages`, la
concesión se mantiene en la unión completa mientras el otro rol la siga aportando.
Los owners actuales y los administradores explícitos omiten los prerrequisitos de concesiones comunes.
Un silenciamiento vigente igualmente hace que `send_messages` y `speak` no sean elegibles para un owner
o administrador; la presentación expone esas restricciones y el vencimiento.
Para los miembros comunes, `add_reactions`, `send_messages`, `connect_voice`, `speak` y
`manage_messages` también requieren `view_channels`.

La elegibilidad resume los prerrequisitos de concesiones y silenciamientos de nivel servidor. No
decide el acceso a un canal ni aprueba una operación: el tipo de canal, el alcance del
recurso, la jerarquía, los techos de delegación, las versiones optimistas y
las protecciones específicas de cada operación siguen aplicándose. La respuesta no contiene perfil, email,
estado de cuenta, motivo de silenciamiento ni campos de auditoría de asignaciones.

La enumeración del roster admite a un owner actual, un administrador explícito o un miembro
con `manage_roles` o `ban_members`. Un moderador que solo puede banear recibe únicamente las
referencias existentes de membresía y usuario, incluidos los miembros sin asignaciones. No le concede
acceso a los roles ni a la presentación de permisos del miembro seleccionado, ni al listado de miembros
por rol: esas lecturas siguen requiriendo autoridad de owner, administrador o `manage_roles`.
El techo de delegación de mutaciones no restringe estas lecturas. Cada continuación
vuelve a verificar la membresía y la autoridad actuales del actor antes de resolver el cursor o
el objetivo seleccionado. Un servidor inexistente,
inaccesible o suspendido y un actor no miembro devuelven
`404 {"detail":"Server not found"}`; un miembro actual sin autoridad de lectura
devuelve `403 {"detail":"Missing required permission"}`. Después de esas verificaciones,
una membresía seleccionada ausente, ajena, que se fue o de una encarnación anterior devuelve
`404 {"detail":"Member not found"}`. Irse y volver a unirse crea un nuevo
ID de membresía; un ID de objetivo anterior nunca nombra a la membresía de reemplazo.

El cursor acotado es una posición sin firma y versionada, con alcance al tipo de endpoint,
al servidor, a la encarnación de membresía del actor y a la versión de acceso observada. También
contiene el último UUID de membresía o de rol, y los cursores de miembro seleccionado vinculan el
ID de la membresía objetivo. Un cursor no es una credencial de autorización. Un
cursor del mismo alcance con una versión de acceso distinta devuelve
`409 {"detail":"Member read version conflict"}`; descartá los IDs de rol acumulados
y reiniciá en la primera página. Un cursor mal formado, ajeno, reutilizado para otro objetivo
o con anclaje faltante devuelve `422 {"detail":"Invalid member read cursor"}`.
Otras entradas inválidas de query o de path UUID devuelven un `422` seguro.

Las páginas de membresías son enumeraciones actuales, no un único roster congelado entre
requests; ningún lock del roster sobrevive entre páginas. Las verificaciones de revisión detectan
cambios versionados, y un anclaje desaparecido requiere reiniciar. Para las lecturas de roles,
`assigned_role_ids` está completo solo después de que se recibió cada página compatible
hasta `next_cursor: null`. La página terminal contiene solo sus propios
IDs, no los de páginas anteriores. La presentación de permisos está completa en cada página
y es independiente de ese límite de IDs. Usá la última presentación recibida
con éxito; el vencimiento natural de un silenciamiento puede cambiarla mientras `access_version` se mantiene
igual. El paginado completo establece las asignaciones para esa revisión
compatible, no una autorización permanente.

El `access_version` de lectura es un string JSON decimal canónico de `"1"` a
`"9223372036854775807"`. Rechazá el cero, los signos, los ceros a la izquierda, los espacios en blanco,
las fracciones y el desbordamiento en las revisiones del cursor. Mantené estos valores como strings o
enteros sin pérdida; los clientes de App no deben pasarlos por `Number` de
JavaScript. Las versiones existentes de objetos de rol, los payloads de eventos y los acuses de
mutaciones de asignación mantienen su representación numérica actual. Parseá un
acuse existente sin pérdida o rechazá un entero inseguro; nunca compares
un acuse redondeado con una revisión de lectura.

Una mutación de rol exitosa y su lectura posterior son resultados separados. Una
actualización informa el estado que observa un request posterior; una falla o
cancelación de la actualización no deshace una mutación confirmada y no debe disparar un
reintento automático de esa mutación. Reconciliá con una lectura nueva. Para el flujo
del servicio dueño, consultá la [secuencia de lectura y actualización de miembros](docs/architecture.md#member-read-and-refresh-flow).

Los éxitos y los errores esperados de validación, identidad y dominio de Servers usan
`Cache-Control: no-store`. Las fallas de sesión e ingreso del Gateway conservan su
contrato existente. Un `X-Discordia-User-Id` confiable mal formado devuelve
`401 {"detail":"Invalid user identity"}`. El contrato completo de roles y de lectura de miembros
está en [ADR 0007](docs/adr/0007-role-administration-contract-es.md).

#### Denegaciones y cache

Un servidor inexistente, inaccesible o suspendido y un no miembro reciben todos la
misma respuesta `404 {"detail":"Server not found"}`. Un lector sin la autoridad requerida
por el endpoint (la enumeración del roster también admite `ban_members`), o un actor de mutación
que no tiene la autoridad requerida o no cumple su techo de concesiones, recibe
`403 {"detail":"Missing required permission"}`. La autoridad de lectura no usa
el techo de concesiones de mutación. Un request de selección
autorizado para un rol inexistente o ajeno recibe
`404 {"detail":"Role not found"}`. Una entrada inválida de request, path, query o cursor
recibe una respuesta `422` segura. Los éxitos implementados de roles y lectura de miembros y
las respuestas esperadas de cuerpo, path, query, dominio e identidad confiable definen
`Cache-Control: no-store`.
Las fallas de sesión e ingreso del Gateway conservan sus contratos existentes
`invalid_session`, `session_validation_unavailable` e `invalid_gateway`.

La selección del rol por defecto, la asignación y remoción, el reemplazo de permisos,
la eliminación de roles no predeterminados, el listado de miembros por rol, la enumeración de miembros actuales
y las lecturas de roles de miembros seleccionados son operaciones separadas. La creación de roles no
selecciona el rol como predeterminado ni lo asigna a un miembro; usá la ruta correspondiente
de más arriba.

### Listado administrativo de servidores

El staff usa `GET /api/v1/servers/admin` a través del Gateway. El endpoint lista todos
los servidores existentes, incluidas comunidades a las que el usuario del staff nunca se unió. El Gateway
provee el `X-Discordia-Is-Staff` actual a partir de la validación de sesión de Users; los owners de servidores
y los administradores de comunidades sin autoridad global de staff reciben `403`.
Los clientes no deben proveer ellos mismos estos headers confiables. Un header de staff faltante, duplicado
o no canónico se rechaza con `401`. El acceso directo al servicio sigue
requiriendo aislamiento de red o la protección existente `GATEWAY_SERVICE_CREDENTIAL`.

Parámetros de query:

- `q`: prefijo literal opcional del nombre, sin distinguir mayúsculas, con los espacios en blanco
  de los extremos eliminados; un prefijo vacío lista todos los servidores. La longitud máxima es de 100 caracteres.
  Por ejemplo, `q=dis` coincide con `Discordia`, mientras que `q=cord` no. `%`, `_` y la
  barra invertida son caracteres literales, no comodines de búsqueda.
- `limit`: tamaño de página, por defecto 50, mínimo 1 y máximo 100.
- `cursor`: el UUID devuelto como `next_cursor` en la página anterior.

Los resultados se ordenan por fecha de creación y UUID descendentes. Cada resumen de servidor
contiene `id`, `name`, `member_count`, `created_at` y `suspended_at` anulable.

`member_count` incluye al owner y a cada fila de membresía actual, independientemente
de las asignaciones de roles y del estado global de la cuenta del usuario. No se devuelven mensajes privados,
detalles de membresía ni perfiles de usuario. Los metadatos y los conteos comparten un mismo
snapshot de sentencia de base de datos; los requests separados reflejan los cambios confirmados intermedios.
Las respuestas, incluidos los errores administrativos esperados, usan `Cache-Control: no-store`.

Reiniciá desde la primera página al cambiar `q`. Un cursor desconocido, o uno cuyo servidor
fue eliminado o ya no coincide con la búsqueda, devuelve `422`; reiniciá en lugar de reintentar
ese cursor. Una última página tiene `next_cursor: null`, y un resultado vacío tiene `servers: []`.
Los índices existentes soportan la consulta del listado; su campo anulable `suspended_at` requiere
la migración `0006_server_suspension`, pero ninguna nueva variable de entorno.

### Suspensión y reactivación por el staff

El staff usa el contrato de identidad existente protegido por el Gateway para llamar a
`POST /api/v1/servers/{server_id}/suspension` con un `{"reason":"..."}` opcional
de una sola línea (hasta 500 caracteres), y a
`DELETE /api/v1/servers/{server_id}/suspension` para reactivarlo. Ambos comandos
devuelven `server_id`, `suspended`, `access_version` y `acted_at`; repetir el
estado actual es idempotente y no avanza la versión ni crea otro
evento. Devuelven `401` ante un header de staff inválido, `403` para un actor que no es staff
y un `404` que no permite el descubrimiento para un servidor ausente. Todas las respuestas y los errores administrativos
de identidad/validación son `Cache-Control: no-store`.

La suspensión conserva todos los canales, roles, invitaciones y membresías, pero oculta el
servidor de la navegación de los miembros, de las decisiones de canales y de los flujos de invitación. El listado
del staff lo sigue incluyendo y expone su timestamp anulable `suspended_at`.
Cada transición real incrementa atómicamente `access_version` y persiste un
evento de outbox `servers.access_changed.v1`:

```json
{
  "server_id": "uuid",
  "access_version": 12,
  "suspended": true,
  "actor_user_id": "uuid",
  "acted_at": "2026-10-04T18:00:00Z"
}
```

Communications consume este evento al-menos-una-vez para invalidar el estado de sesión del
servidor cuando observa una versión más nueva. Los consumers deben deduplicar por el ID del sobre
del evento y nunca tratar la entrega como reemplazo de una decisión de acceso
nueva de Servers.

Verificá el login real, el paginado, el rechazo de headers falsificados y la pérdida de autoridad de staff con:

```bash
bash scripts/assert-admin-server-list-contract.sh \
  ../discordia-infra/.env.test.example ../discordia-infra/compose.test.yaml
```

El runner construye Users, Gateway y Servers reales en su propio proyecto de Compose, usa
bases de datos efímeras y puertos asignados dinámicamente, y detiene sus propios contenedores
al terminar. Las credenciales de sesión quedan fuera de la salida. La pantalla de Backoffice se entrega
por separado en DIS-242; Web y Android no consumen este endpoint administrativo.

### Dossiers de investigación del staff

El staff lee la parte de Servers de un dossier de investigación a través del Gateway:

- `GET /api/v1/servers/admin/{server_id}/investigation` devuelve el `id`,
  `name`, `created_at`, `suspended_at` anulable, `member_count` actual (owner
  incluido) y `owner_user_id` del servidor, más los 20 reportes más nuevos de cualquier estado y las
  20 entradas de auditoría de moderación más nuevas, cada una con un flag `more_*`.
- `GET /api/v1/servers/admin/users/{user_id}/investigation` devuelve hasta 50 membresías
  actuales (`server_id`, `server_name`, `joined_at`, `is_owner`, `suspended_at`)
  y, a través de todos los servidores, los 20 reportes recibidos más nuevos y las entradas de auditoría que nombran
  al usuario como objetivo. Los reportes cuentan como recibidos cuando el usuario es el usuario reportado o
  el autor del mensaje reportado; las entradas de auditoría también llevan `server_id`.

Ambos usan la identidad de staff del listado administrativo: los headers de staff faltantes/falsificados
devuelven `401`, quien no es staff recibe `403 {"detail": "Platform staff required"}` antes de cualquier
búsqueda, y los UUIDs mal formados `422 {"detail": "Invalid investigation request"}`.
Los servidores suspendidos se incluyen; un servidor eliminado o desconocido devuelve
`404 {"detail": "Server not found"}`. Un usuario desconocido devuelve listas vacías porque
Users es dueño de la existencia de cuentas. Los reportes y las entradas de auditoría reutilizan las formas de moderador,
incluido el motivo del reporte; no hay contenidos de mensajes, perfiles ni emails.
Toda respuesta es `Cache-Control: no-store`. Cada dossier se lee en un único snapshot
repeatable-read de solo lectura. Las listas son resúmenes acotados, no catálogos paginados.
Requiere la migración `0019_investigation_indexes`; la ruta de prefijo existente
`/api/v1/servers` del Gateway cubre ambos paths.

### Eliminación y recuperación de servidores por el owner

La [API de owner v1](docs/adr/0008-server-deletion-events.md#owner-api-v1)
define el `POST /api/v1/servers/{server_id}/deletion` del owner y el `GET` de recuperación,
de solo lectura, en ese path. Solo el ownership actual de un servidor activo y no suspendido
autoriza un nuevo comando del owner,
con la confirmación del nombre y el ownership verificados nuevamente bajo el lock de mutación del servidor.
Los administradores y los administradores de roles no pueden sustituir el ownership con sus concesiones.
El DELETE existente del staff no cambia.

Las respuestas de la nueva operación usan un `access_version` como string decimal; la respuesta
existente del staff y los campos del evento siguen siendo numéricos. Después de la limpieza de membresías, solo
quien hizo el pedido registrado o el staff actual pueden recuperar el estado. La repetición exacta del comando
del owner requiere a quien hizo el pedido y la confirmación del nombre retenido. Una operación
aceptada establece la eliminación terminal local; solo ambos receipts correlacionados de los consumers
establecen la purga remota completada. El contrato incluye matrices de actores,
errores, condiciones de carrera, recuperación ante respuestas perdidas, compatibilidad y rollback solo hacia adelante.
No se requiere ninguna nueva variable de configuración, dependencia ni migración. DIS-303 es dueño
del ciclo de vida compartido de confirmación y limpieza de App; esta documentación no
implementa sus tipos, estado ni UI.

Verificá la aplicación real de sesiones, la aceptación durante una caída del broker, la purga a cargo de los consumers
y la finalización correlacionada en un proyecto de Compose aislado y descartable:

```bash
bash scripts/assert-owner-server-deletion-contract.sh \
  /absolute/path/to/test.env /absolute/path/to/discordia-infra/compose.test.yaml
```

El runner construye este checkout de Servers, registra las revisiones de integración y
elimina solo el stack que generó y los fixtures temporales.

### Eliminación administrativa de servidores

El staff global elimina permanentemente un servidor con
`DELETE /api/v1/servers/{server_id}` a través del Gateway y exactamente este cuerpo JSON:

```json
{"confirm_server_name":"Current server name"}
```

A la confirmación se le recortan los espacios y se compara, distinguiendo mayúsculas, con el nombre actual. El
endpoint reutiliza la validación de `X-Discordia-Is-Staff` y el `StaffRequiredError` de DIS-241;
los owners y administradores de comunidades sin autoridad global de staff reciben `403`.
Los headers confiables faltantes, duplicados o no canónicos reciben `401`, un servidor desconocido
recibe `404` y una confirmación que no coincide recibe `409`. Las respuestas y los
errores esperados usan `Cache-Control: no-store`.

La aceptación devuelve `202` solo después de que una transacción de PostgreSQL vuelve terminal al
servidor y elimina sus canales, categorías, roles, permisos, membresías,
asignaciones, silenciamientos, bans, transferencias de ownership e invitaciones. También limpia las
referencias al ícono y al banner del servidor, pero no elimina los bytes inmutables del proveedor. El listado del staff,
la navegación de miembros, las decisiones de acceso internas, los flujos de invitación y todas las
mutaciones de comunidad soportadas excluyen la raíz de auditoría retenida. La reactivación de una suspensión y una
repetición de un request de creación viejo no pueden restaurarla.

La respuesta expone la operación estable en lugar de afirmar que la limpieza remota
ya está completa:

```json
{
  "server_id": "uuid",
  "deletion_event_id": "uuid",
  "access_version": 9,
  "status": "pending",
  "requested_at": "2026-10-11T16:00:00Z",
  "completed_at": null
}
```

Repetir el comando confirmado devuelve el mismo `deletion_event_id`. Después de que ambos
receipts de los dueños se confirman, el mismo reintento informa `status: "completed"` y un
`completed_at` no nulo; nunca emite un segundo evento de origen. Servers publica el request canónico
`servers.server_deleted.v1`. Communications responde con
`communications.server_history_deleted.v1`, que lleva `deletion_event_id`; Notifications
responde con `notifications.server_state_deleted.v1`, que lleva `source_event_id`.
Ambos receipts incluyen el mismo `server_id`, son idempotentes y no pueden cerrar una
operación de otro evento de origen. Consultá la
[decisión sobre la eliminación terminal](docs/adr/0008-server-deletion-events-es.md) para ver los
ejemplos completos del formato de transmisión, la barrera de concurrencia, el orden de deploy, el comportamiento de dead-letter y
la recuperación solo hacia adelante después de la primera eliminación.

`GET /api/v1/servers/{server_id}` devuelve las categorías y los metadatos actuales de cada canal
solo cuando la unión de concesiones explícitas del miembro incluye `view_channels`,
o el miembro actual es el owner o un administrador. Sin visibilidad,
devuelve 200 con la identidad del servidor, las pistas de administración independientes sin cambios y
`categories` y `channels` vacíos. No se infiere ningún rol por defecto seleccionado.
La decisión de watch protegida por credencial y solo por membresía, y el ciclo de vida de actualización
del WebSocket del cliente, están definidos en el
[contrato compartido de navegación](../discordia-infra/docs/contracts/server-navigation-v1.md).

Para la navegación autorizada, los canales conservan su
`category_id`, `position` basada en cero, `topic` y `version`, para que un cliente pueda
reagrupar la navegación después de recargar. Su `order_version` como string decimal identifica
ese snapshot ordenado completo sin perder la precisión de bigint en JavaScript. La
respuesta también incluye los booleanos `can_delete_channels`, `can_manage_messages`
y `can_ban_members` para el miembro autenticado. La moderación de mensajes
es verdadera para el owner actual, un administrador o un miembro que tiene tanto
`view_channels` como `manage_messages`; el permiso de envío no es necesario, y
las dos concesiones pueden venir de distintos roles asignados. Estas son pistas actuales de UI,
no autorización de mutaciones. Communications vuelve a verificar el acceso al canal y
la autoría/moderación en cada eliminación de mensaje. La eliminación por parte del autor no
requiere la pista de moderación. Las respuestas usan `Cache-Control: no-store`; los cambios de roles
aparecen en la siguiente lectura de navegación. Los clientes que consumen este campo aditivo deben
tratar su ausencia en un backend más viejo como falta de pista de moderación.

Cada canal también lleva un booleano `can_send_messages`, y la respuesta lleva
`mute_expires_at` junto a `can_manage_messages`: el instante UTC en que termina el silenciamiento
actual del miembro, o `null` cuando el miembro no está silenciado. Le permiten a un cliente
deshabilitar su editor de mensajes e indicar el motivo antes de un envío. El flag es la decisión interna
`send_messages` para ese canal, leída con las mismas condiciones SQL en
una sola sentencia para toda la respuesta: omisión para owner y administrador, concesiones
de roles, overrides de roles por canal y el requisito de canal de texto. Es `false`
para los canales de voz y para todos los canales mientras hay un silenciamiento activo, incluso para
el owner. Un miembro silenciado conserva `view_channels`, así que los canales siguen listados.
Ambos campos son un snapshot, no una autorización: Communications igualmente le consulta a Servers
en cada mensaje, y un silenciamiento que termina naturalmente no cambia ninguna revisión. Los clientes
tratan un `can_send_messages` o `mute_expires_at` ausente en un backend más viejo como
"puede escribir" y "no silenciado", y dejan el rechazo al envío en sí.

La capacidad de banear es verdadera para el owner actual, un administrador explícito o un
miembro con `ban_members`, sin requerir `view_channels`. Es una pista de
presentación, no un lease ni una decisión sobre algún objetivo: el comando de ban vuelve a verificar el
permiso actual, la jerarquía y el estado del objetivo. La autoridad de administración de roles por sí sola no
concede esta capacidad. Una lectura nueva refleja los cambios confirmados de concesiones o membresías.
Los clientes tratan un campo `can_ban_members` ausente en un backend más viejo como false.

Verificá la navegación, las pistas específicas de quien llama, el rechazo de identidades falsificadas y la revocación
de concesiones con sesiones reales de Users a través del Gateway:

```bash
bash scripts/assert-navigation-contract.sh \
  ../discordia-infra/.env.test.example ../discordia-infra/compose.test.yaml
```

El runner usa un proyecto de Compose único, puertos de loopback asignados dinámicamente,
bases de datos en tmpfs, claves de firma descartables y estado de sesión privado. Crea y
reordena fixtures a través del Gateway real, verifica el mismo resultado para otro
miembro después de recargar y comprueba las fallas por permisos y por versión obsoleta. Limpia
solo sus propios contenedores e imágenes y no agrega ninguna variable de entorno.

`category_id: null` es el agrupamiento sintético **General**; General no
se almacena como una fila de categoría. Las categorías y los canales se devuelven en sus
posiciones persistidas; los canales de General preceden a los grupos de categorías reales.
Los owners, administradores y miembros con `manage_channels` pueden crear una
categoría con `POST /api/v1/servers/{server_id}/categories`. A los nombres se les recortan los espacios,
deben ser texto imprimible no vacío de como máximo 100 caracteres y son únicos por
servidor. Un nombre duplicado devuelve `409`; un miembro no autorizado recibe
`403 {"detail":"Missing required permission"}`, y un no miembro recibe
`404 {"detail":"Server not found"}`.

Los mismos miembros autorizados pueden enviar
`PATCH /api/v1/servers/{server_id}/channels/{channel_id}` con `name`, `topic`
y/o `category_id` más la última `version` observada. Omitir `category_id`
conserva su ubicación, un UUID de categoría mueve el canal solo cuando esa
categoría pertenece al mismo servidor, y `category_id: null` lo mueve a
General. Un cambio de ubicación lo agrega al final del grupo de destino, cierra el hueco
en el origen, avanza tanto la `version` del canal como el `order_version` del servidor, y devuelve
el canal completo. Una versión obsoleta o un nombre duplicado en el destino devuelve
`409` sin sobrescribir datos. Una categoría inexistente o de otro servidor devuelve
`404`.

El movimiento manual usa
`PATCH /api/v1/servers/{server_id}/navigation-order`. El request estricto mueve
exactamente un recurso y contiene `resource_type` (`category` o `channel`),
`resource_id`, `position` basada en cero y el último `order_version` observado
como string decimal. Los movimientos de canales también requieren un `category_id` de destino explícito;
null apunta a General, mientras que los movimientos de categorías deben omitir ese campo. Las posiciones deben
existir en el grupo de origen actual o ser una posición de inserción válida en un grupo
distinto. Los owners, administradores y miembros con `manage_channels` pueden mover ítems.
Servers serializa todas las escrituras que dependen del orden con la fila del servidor, vuelve a verificar la
autoridad actual después de adquirirla y devuelve `409` a uno de dos requests que usan la
misma revisión. Un movimiento verificado a la misma posición es un no-op y conserva la revisión.
Los owners y los miembros con `manage_channels` o `administrator` pueden crear canales de texto y
de voz con `POST /api/v1/servers/{server_id}/channels`, que devuelve
`201` con el canal creado. Un miembro sin ninguna de las dos concesiones recibe
`403 {"detail":"Missing required permission"}` y no se crea ningún canal. Un
no miembro sigue recibiendo `404 {"detail":"Server not found"}`.
La producción en Render también requiere la `GATEWAY_SERVICE_CREDENTIAL`, solo de runtime;
los requests directos a la API pública sin el header correspondiente de Kong se rechazan, mientras
que las sondas de salud siguen siendo públicas.

## Silenciamientos temporales de miembros

Los owners, administradores y miembros con `ban_members` pueden restringir temporalmente
una membresía de rango inferior. Quienes no son owners no pueden apuntarse a sí mismos, al owner ni a un
miembro de rango igual o superior. Las rutas públicas son:

- `POST /api/v1/servers/{server_id}/members/{membership_id}/mutes` crea un silenciamiento
  y devuelve `201`; un reintento exacto del mismo actor con el mismo `request_id` devuelve el
  resultado retenido con `200`. Un comando distinto con la misma identidad, o un
  comando distinto mientras otro silenciamiento está vigente, devuelve `409`.
- `GET /api/v1/servers/{server_id}/members/{membership_id}/mutes/current` devuelve
  el silenciamiento vigente actual o `404`.
- `DELETE /api/v1/servers/{server_id}/members/{membership_id}/mutes/{mute_id}`
  revoca esa fila retenida y es idempotente para la misma fila.

El cuerpo de creación contiene `request_id`, un `expires_at` futuro con zona horaria y un
motivo opcional de como máximo 500 caracteres. Las respuestas usan el header
`Cache-Control: no-store`. Un silenciamiento pertenece a una encarnación de membresía
y desaparece si esa
membresía se elimina, así que irse y volver a unirse más tarde no permite heredarlo. Nunca
edita concesiones de roles. Las decisiones de acceso actuales lo consideran vigente solo mientras
no está revocado y `expires_at` es posterior a la hora actual de PostgreSQL; no se requiere ningún job
de limpieza al llegar el plazo.

La restricción se aplica solo a `send_messages` de texto y a `speak` de voz.
`view_channels`, `connect_voice` y `add_reactions` siguen siendo decisiones separadas,
lo que permite que un miembro silenciado vea los canales permitidos, escuche en las salas de voz permitidas
y reaccione cuando sus concesiones lo permiten. La publicación
de `servers.permissions_changed.v1` está implementada, pero el consumo por parte de Communications
y la revalidación de conexiones activas corresponden a DIS-217. Los controles de Web y Mobile
corresponden a DIS-218. Consultá la [decisión sobre silenciamientos temporales](docs/adr/0014-temporary-member-mutes-es.md).

## Bans de servidores

Los owners actuales, los administradores explícitos y los miembros con `ban_members` pueden usar
`POST /api/v1/servers/{server_id}/bans` a través del Gateway. El cuerpo estricto contiene
los UUIDs `user_id` y `request_id` más un `reason` opcional de como máximo 500 caracteres.
A los motivos se les recortan los espacios, uno en blanco pasa a ser null y los bytes nulos se rechazan. El Gateway
provee el actor; el cuerpo no puede proveer campos de autoridad ni de identidad confiable.

El objetivo es la membresía y los roles actuales del usuario en el momento en que se ejecuta el comando.
Irse y volver a unirse después de la selección no protege la nueva membresía. Se prohíbe apuntar
a uno mismo y al owner. Los moderadores que no son owners, incluidos los administradores,
deben superar estrictamente al objetivo en rango: las posiciones de rol positivas más bajas son más fuertes,
mientras que la posición cero y los miembros sin asignaciones quedan últimos. El ownership omite solo
la comparación de jerarquía común, nunca la protección contra uno mismo/el owner.

La creación devuelve `201` con `id`, `server_id`, `user_id`, `created_by_user_id`,
`request_id`, `reason` normalizado, `created_at`, `revoked_at` y
`revoked_by_user_id`. Un reintento exacto del mismo actor autorizado actual devuelve
la fila retenida con `200`, aunque la membresía del objetivo se haya eliminado. Un
objetivo/motivo cambiado para esa identidad de request, u otro comando para un ban
activo, devuelve `409 {"detail":"Server ban command conflict"}`. Una fila revocada retenida
sigue siendo el resultado del reintento; la repetición nunca crea un ban de reemplazo.

`GET /api/v1/servers/{server_id}/bans/{user_id}/current` devuelve el ban activo
con `200` después de verificaciones nuevas de membresía en un servidor activo y de capacidad de moderación.
No requiere la membresía del objetivo ni aplica la jerarquía de creación a datos de membresía
eliminados. Los servidores inexistentes o suspendidos, los actores no miembros, los objetivos inexistentes
y la ausencia de bans actuales usan `404 {"detail":"Server ban unavailable"}`; las denegaciones por
capacidad o jerarquía usan `403 {"detail":"Missing required permission"}`.
Las entradas inválidas de cuerpo/path devuelven `422`. Los éxitos y los errores esperados de Servers usan
`Cache-Control: no-store`; el Gateway conserva su contrato existente de sesión/ingreso.

`GET /api/v1/servers/{server_id}/bans` devuelve
`{"server_id": "...", "bans": [...], "next_cursor": null}` con la representación existente
de ban de nueve campos. Incluye solo los bans activos, los más nuevos primero por
`created_at` y luego por `id`. El `limit` de la query vale 50 por defecto y acepta 1–100; pasá el
UUID `next_cursor` devuelto sin cambios como `cursor` para continuar. Los parámetros de query
adicionales se rechazan. Un catálogo vacío tiene `bans: []` y `next_cursor: null`.

Cada página requiere membresía actual en un servidor activo y autoridad de owner, administrador
o `ban_members`, verificada antes de buscar el cursor. Un cursor inexistente o de otro servidor
devuelve `422 {"detail":"Invalid server ban list cursor"}`; las queries mal formadas
devuelven `422`, y las respuestas de permisos/indisponibilidad siguen a la lectura del ban
actual de más arriba. Un anclaje revocado sigue siendo utilizable porque su posición de creación se conserva.
Las páginas son observaciones actuales, no un snapshot congelado: los bans nuevos requieren actualizar
la primera página y las revocaciones pueden quitar filas de páginas posteriores. El catálogo no usa
`access_version` como revisión, no bloquea filas, no cambia la auditoría ni la membresía, ni emite eventos.
Los éxitos y los errores esperados siguen sin poder cachearse.

`DELETE /api/v1/servers/{server_id}/bans/{ban_id}` no lleva cuerpo y devuelve `200`
con la misma representación de ban de nueve campos después de confirmar. Un miembro actual de
un servidor activo con autoridad de owner, `administrator` explícito o `ban_members`
puede revocar cualquier ban retenido, incluido uno creado por otro moderador. La autoridad
del actor se verifica antes de resolver el ban con alcance. La membresía eliminada del usuario
baneado y la jerarquía de roles no son requisitos para la revocación.

La primera revocación escribe `revoked_at` y `revoked_by_user_id` juntos y
conserva toda la auditoría de creación y la identidad del request. Una repetición autorizada devuelve
la misma auditoría, incluso cuando otro moderador la reintenta. Un ban desconocido o
ajeno usa el mismo `404` de más arriba; la falta de capacidad usa `403`, y los UUIDs de path
mal formados usan `422`. Los errores de identidad, validación y dominio siguen sin poder cachearse.
La revocación selecciona el ID del ban y no el ban actual del usuario, así que repetir un
request viejo nunca levanta un ban de reemplazo posterior.

La revocación bloquea el servidor activo antes que el ban retenido y cambia solo la auditoría.
No crea membresía, no restaura asignaciones ni silenciamientos, no consume usos de invitaciones,
no avanza `access_version` ni escribe un evento de outbox. Después de confirmar, una
invitación válida puede crear una nueva membresía con el rol por defecto vigente en ese momento y su
evento de ingreso habitual. Las invitaciones inválidas, vencidas, revocadas o agotadas siguen denegadas.
Un canje ordenado antes de la revocación todavía ve el ban activo y falla sin
consumir un uso; uno ordenado después de la revocación puede ingresar. El request original de creación
del ban sigue devolviendo la fila revocada retenida sin quitar esa nueva
membresía. Una transacción de revocación fallida hace rollback de ambos campos de auditoría.

La transacción que empieza por el servidor confirma el ban retenido, la eliminación de la membresía,
la remoción en cascada de asignaciones/silenciamientos, un incremento de la versión de acceso y una intención existente
`servers.membership_changed.v1` con `present: false`. El canje de invitaciones
usa el mismo lock y la protección existente contra bans activos, así que un canje ordenado después
del ban falla sin consumir un uso de la invitación. Los motivos quedan fuera de los eventos.
Las decisiones actuales de Servers deniegan al miembro eliminado inmediatamente después de confirmar;
el desalojo de sockets de Communications y la proyección de Notifications ocurren de forma asincrónica.
El consumer existente de Communications cierra todos los sockets locales de ese usuario.
La confirmación del broker no prueba que alguno de los consumers haya terminado.

No se requiere ninguna nueva variable de entorno, dependencia ni migración. El rollback del endpoint
no restaura la membresía, no cambia las revocaciones confirmadas ni elimina eventos pendientes.
Hacer rollback del endpoint del catálogo quita la disponibilidad del listado sin cambiar el estado
de los bans. El
[flujo canónico de transacción y entrega de bans](docs/architecture.md#durable-server-bans)
explica el ciclo de vida. Verificá el sistema completo con un entorno de Infra inicializado e ignorado
y Docker Desktop en ejecución:

```bash
bash scripts/assert-server-ban-contract.sh /absolute/path/to/discordia-infra
```

El runner invoca el `local-up.sh` de Infra con una definición temporal de Compose
normalizada: Servers y su servicio de migración se construyen desde este worktree, y los demás
dueños desde la definición de Infra provista. Aísla puertos, tags de imágenes, redes
y volúmenes de datos, usa requests reales de login/invitación/ban y consumers de RabbitMQ,
y elimina solo su propio runtime. Los diagnósticos de fallas se conservan de forma privada.
El mismo runner verifica la revocación sin efectos sobre el acceso, el reingreso por invitación,
la suscripción nueva por WebSocket y la nueva proyección de membresía de Notifications.

## Log de auditoría de moderación

Los owners actuales, los administradores explícitos y los miembros con `ban_members` pueden leer
`GET /api/v1/servers/{server_id}/moderation/audit` a través del Gateway. La respuesta
contiene UUIDs estables de actor/objetivo, acción, timestamp y referencias anulables a canal/mensaje.
Nunca contiene datos de perfil, motivos de moderación, contenido eliminado,
estado de cuenta, IDs de eventos de origen, credenciales ni metadatos del broker.

`limit` vale 50 por defecto y acepta 1–100. Los resultados van del más nuevo al más antiguo por timestamp
y UUID; pasá el `next_cursor` opaco sin cambios para continuar. Cada página repite
la verificación de membresía actual y de autorización de moderación antes de resolver el cursor
con alcance de servidor. Los cursores desconocidos o ajenos devuelven un `422` seguro. Las páginas son
observaciones actuales y no un snapshot congelado, y ninguna respuesta se puede cachear.

Las entradas de creación/revocación manual de silenciamientos y bans comparten la transacción
de moderación existente. El vencimiento natural de un silenciamiento no crea ninguna acción de actor. La eliminación,
por parte de un moderador, del mensaje de otro usuario llega mediante el evento exacto de Communications sin contenido
y se deduplica por su ID de outbox estable. Consultá el
[contrato canónico](docs/contracts/moderation-audit-v1.md) y el
[registro de decisión](docs/adr/0012-moderation-audit-es.md) para ver esquemas, privacidad, comportamiento ante
fallas del broker, completado retroactivo de la migración y orden de despliegue.

## Irse de un servidor

Leé `GET /api/v1/servers/{server_id}/membership` a través del Gateway para obtener tu
`server_id`, `membership_id` e `is_owner` actuales. Confirmá la salida en el cliente,
y después llamá a `DELETE /api/v1/servers/{server_id}/membership/{membership_id}` sin
cuerpo. La identidad siempre proviene del Gateway. La lectura es un snapshot, no una
reserva de permisos ni de ownership.

La salida devuelve un `204` vacío después de confirmar, incluso para objetivos desconocidos, ajenos u
obsoletos. Nunca quita la membresía de otro usuario. Reintentar la misma URL no puede
quitar una nueva membresía obtenida al volver a unirse. Un owner actual recibe `409` con
`Transfer ownership or delete the server before leaving`; una transferencia pendiente no
alcanza. La autolectura mínima devuelve `404` si no hay ninguna membresía disponible.
Ambas operaciones permiten que los miembros suspendidos resuelvan su salida, pero nunca modifican
un servidor terminal. Ningún éxito ni error esperado se puede cachear.

La transacción quita la membresía, sus roles y silenciamientos, cancela su propuesta pendiente
de ownership y confirma el evento versionado de remoción de membresía. Las invitaciones
y el historial de mensajes se conservan. Los consumers existentes aplican el desalojo de sockets y la limpieza
de lectura de forma asincrónica; el `204` no prueba que alguno de los dos haya terminado. Communications
actualmente cierra todos los sockets de ese usuario, incluidos los de otros servidores, sin cerrar
su sesión de login. La entrega del chat puede continuar mientras el evento está demorado.

Consultá el [ADR de salida](docs/adr/0009-voluntary-membership-departure-es.md). La confirmación
y la limpieza de navegación en Web/Android siguen siendo trabajo de los clientes. Esta API no agrega dependencias,
migraciones ni variables de entorno.

## Tests

```bash
uv run ruff check .
uv run ruff format --check .
uv run pytest --cov=app --cov-report=term-missing
```

Ejecutá el test de integración de PostgreSQL después de iniciar el entorno de test desde
`discordia-infra/compose.test.yaml`:

```bash
RUN_POSTGRES_INTEGRATION_TESTS=1 uv run pytest tests/integration
```

## Creación de servidores e íconos opcionales

`POST /api/v1/servers` mantiene su contrato existente de request y respuesta en JSON.
Los clientes también pueden enviar `multipart/form-data` con `name`, `request_id` y un
archivo `icon` opcional; esta forma no acepta una URL de ícono provista por el cliente.
La creación devuelve `201`, y una repetición para el mismo usuario autenticado e
ID de request devuelve `200`. Ambas respuestas incluyen el `icon_url` persistido,
que también aparece en los resultados de listado y de detalle. Un request sin archivo no
necesita un proveedor de imágenes.

Los íconos de servidor aceptan JPEG, PNG o WebP, de hasta 5 MiB y 16 megapíxeles. El
servicio verifica el formato de la imagen decodificada contra el tipo MIME enviado y las
dimensiones de la imagen antes de almacenarla. El validador llama a la verificación de contenedor de Pillow
y luego decodifica la imagen. Los últimos tests focalizados pasaron el caso de rechazo
de PNG truncado. Los requests inválidos devuelven 422; una subida de ícono sin un proveedor
configurado devuelve 503, y las fallas del proveedor devuelven 502. Las fallas del proveedor ocurren
antes de la transacción del servidor, así que no dejan un servidor parcial.

La imagen se sube antes de que la transacción de base de datos cree juntos el servidor, la membresía
del owner, el rol por defecto, los canales por defecto y el evento de outbox de membresía.
Si esa transacción posterior falla, la imagen inmutable puede quedar
sin referencias. Los objetos del proveedor usan nombres únicos y nunca se sobrescriben; este
flujo no elimina objetos huérfanos ni reintenta subidas al proveedor.

Ambos adaptadores de almacenamiento llaman a un helper de worker compartido que conserva el slot
de concurrencia hasta que termina el trabajo sincrónico del proveedor, incluso cuando el request que espera
se cancela. El stream de entrada de Cloudinary permanece abierto hasta entonces. Los últimos
tests focalizados pasaron las regresiones de cancelación/concurrencia para ambos adaptadores.

## Estado de verificación de DIS-265 — Verificación 13

`TEST_DATABASE_ENV_FILE=... VALIDATION_IMAGE=... bash scripts/validate.sh`
se volvió a ejecutar con una base de datos de test aislada de PostgreSQL 17.9 y uv 0.12.5 y
terminó con código 0. Completó las verificaciones de lock y dependencias, Ruff, formato, 366 tests
con cero omitidos y 90,39% de cobertura, el build de Docker y las verificaciones del contenedor.
La imagen de runtime se ejecuta como `app` y no contiene ni pytest ni Ruff.
El runner aislado del flujo de íconos con el Gateway de Infra también terminó con código 0 después de liberar su
retención de aceptación de Android. Pasaron la creación/repetición, el reinicio/lectura del origen, la falla del proveedor
sin filas en la base de datos, la recuperación y las sesiones rechazadas. La aceptación del release de Android
ejercitó la falla del proveedor con conteos sin cambios en las siete
tablas de snapshot y la creación exitosa después de la recuperación. Esta pasada no requirió
ninguna reparación de código fuente, API, configuración ni migraciones de Servers.

Para los runtimes directos de Servers, Cloudinary se selecciona definiendo
`CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY` y
`CLOUDINARY_API_SECRET` juntos; un grupo de Cloudinary parcial hace fallar el arranque.
En entornos que no son de producción, el origen
local puede configurarse con `CDN_UPLOAD_URL`, `CDN_PUBLIC_URL` y
`CDN_UPLOAD_CREDENTIAL`, también como grupo completo. Cloudinary tiene prioridad
cuando está configurado. La configuración del origen local se rechaza en producción. Consultá la
[decisión sobre creación e íconos](docs/adr/0005-server-icon-creation-es.md).

## Links de invitación

Definí `INVITATIONS_LANDING_URL=https://discordia-app.onrender.com/invite` en el entorno
de runtime de Servers. Es una URL de cliente no secreta, que incluye la ruta de aterrizaje;
el desarrollo web local puede usar `http://localhost:5173/invite`. Los query strings,
fragmentos y credenciales existentes son inválidos. El HTTP que no es de loopback debe coincidir exactamente con el
opt-in de testing local `INVITATIONS_ALLOWED_LAN_IPV4`; su valor por defecto vacío mantiene
HTTP solo de loopback. La entrega local de íconos usa el opt-in independiente
`CDN_ALLOWED_LAN_IPV4`. Ambas configuraciones están prohibidas en producción, e
Infra las actualiza antes del arranque en LAN. La configuración se lee al
arrancar, así que reiniciá el servicio después de cambiarla.

Omitir la variable mantiene compatibles los deploys existentes: la creación de invitaciones
devuelve 503, mientras que el listado/revocación y las demás APIs siguen disponibles. El archivo
de ejemplo no configura automáticamente Render ni Compose; definí esta variable en el
entorno de runtime real de Servers antes de habilitar allí la creación. Hacer rollback o
quitar la configuración no elimina ni revoca los links emitidos previamente.

La API devuelve un link una sola vez, con su secreto en el fragmento de la URL. La pantalla
de cliente `/invite` es trabajo aparte. Servers acepta un cuerpo autenticado en
`POST /api/v1/servers/invitations/redeem` que contiene `{"token":"..."}` y
devuelve `server_id`, `membership_id` y `joined`; los miembros existentes reciben 200,
y los nuevos miembros 201. Leé las [decisiones sobre invitaciones](docs/adr/0001-server-invitations-es.md)
y la [decisión sobre el canje](docs/adr/0003-invitation-redemption-es.md) para conocer la validez,
los permisos, el locking y la entrega de eventos.

## Lectura de los roles propios

Un miembro actual puede leer exactamente su propia encarnación de membresía mediante el
endpoint existente de roles de miembro seleccionado sin manage_roles. Las lecturas de roles de otros miembros
y el descubrimiento del roster conservan su política privilegiada existente; las mutaciones no
cambian. El paginado, las revisiones de acceso y la presentación de permisos mantienen el mismo
contrato. Esto no agrega variables de entorno ni migraciones.

## Métricas globales de creación de servidores

El staff lee `GET /api/v1/servers/admin/metrics?start_date=YYYY-MM-DD&end_date=YYYY-MM-DD`
a través del Gateway. La agregación UTC acotada reutiliza el índice de creación existente e
incluye las raíces suspendidas/eliminadas retenidas. La membresía no es un filtro y no se accede a la base de datos
de ningún otro servicio. Los timestamps existentes proveen el historial completo de creación.
No se requiere ninguna migración nueva.

Las variables opcionales, solo de backend, `DATADOG_SITE` / `DATADOG_API_KEY` habilitan una exportación cada cinco minutos de
gauges diarios globales de creación. Una falla del proveedor no bloquea los requests ni la readiness.
Consultá el [contrato compartido de métricas](../discordia-infra/docs/contracts/global-metrics-v1.md)
y la [configuración de Datadog](../discordia-infra/docs/observability/datadog.md) para ver el contrato del
período de 90 días, el dashboard, la configuración y la verificación con el Gateway real.

## Métricas de actividad del servidor

Los owners actuales y los administradores explícitos leen los conteos de membresías por primera vez en
`GET /api/v1/servers/{server_id}/metrics`. Los hechos de primer ingreso comparten las
transacciones de membresía y sobreviven a la salida/reingreso. La navegación expone `can_view_metrics`;
Communications usa la decisión de métricas del servidor protegida por credencial para autorizar
sus propios contadores. El [contrato de métricas del servidor](../discordia-infra/docs/contracts/server-metrics-v1.md)
define fechas, cobertura, historial retenido, errores y el despliegue coordinado. Aplicá
una migración nueva (`0012_server_metrics`); no se necesita ninguna nueva variable de entorno.

## Crecimiento de la membresía

La migración `0013_member_growth` sigue a `0012_server_metrics` y agrega snapshots diarios
del total de membresías más un corte de seguimiento separado. Drená los escritores viejos de Servers,
aplicá la migración y después iniciá esta imagen compatible antes de habilitar los clientes.
`/readyz` requiere la nueva revisión, las columnas tipadas, la cobertura, la clave primaria y
el check de no negatividad validado. Nuevas variables de entorno y dependencias: ninguna.

La respuesta existente de métricas del servidor agrega `total_members`: su conteo es la membresía
en la fecha de fin seleccionada, nunca una suma. Los owners se incluyen. Los días conocidos sin cambios
se arrastran; las fechas anteriores al despliegue (o a la creación de un servidor nuevo) siguen sin estar disponibles.
Los valores del día actual son observaciones hasta el momento. Los escritores cuentan las membresías actuales
dentro de la transacción de operación con lock existente; los reintentos no vuelven a contar y
el rollback quita ambos efectos. La eliminación terminal quita los snapshots propios del servidor.

El historial de snapshots bloquea el downgrade del esquema. Hacé rollback de la presentación en los clientes
conservando Servers y el esquema compatibles; preferí la reparación hacia adelante después de la recolección.
Consultá el [contrato canónico](../discordia-infra/docs/contracts/server-metrics-v1.md#daily-total-membership).


## Expulsar a un miembro del servidor

`DELETE /api/v1/servers/{server_id}/members/{membership_id}` es un comando de moderación sin cuerpo
y autenticado por el Gateway. Se requiere la capacidad actual de owner, administrador o
`ban_members`. Servers vuelve a verificar la autoridad actual y la jerarquía estricta
respecto del objetivo; administrador no omite la protección de igual/superior.
Los objetivos uno mismo y owner están protegidos. El servidor debe estar activo.

El éxito es un `204` vacío que no se puede cachear. Una encarnación autorizada inexistente, de otro servidor o
ya eliminada es un `204` sin cambios; repetir su URL exacta no puede
quitar una nueva membresía después de reingresar. Un servidor o actor actual inexistente/no disponible
devuelve `404 Server member unavailable`; un actor conocido no autorizado o un objetivo
protegido devuelve `403 Missing required permission`; los UUIDs mal formados devuelven `422`.
Los errores esperados tampoco se pueden cachear. Ninguna afirmación de identidad en el cuerpo concede autoridad.

La expulsión no crea ningún ban. El usuario eliminado pierde el acceso nuevo al servidor/canales y
puede volver mediante una invitación válida, con un nuevo ID de membresía. La remoción,
la cascada de roles/silenciamientos, la cancelación de la transferencia de ownership pendiente, la versión de acceso,
el evento de membresía existente y el conteo diario comparten una transacción. El éxito HTTP
confirma el commit; el desalojo asincrónico de sockets existente puede llegar más tarde y no
revoca el login. Consultá el [ciclo de vida canónico](docs/architecture.md#member-expulsion).

Nuevas variables de entorno: ninguna. Nuevas migraciones: 0. Deployá este endpoint aditivo de Servers
antes que sus controles en App. Hacer rollback de la imagen no restaura las membresías
eliminadas; los usuarios deben volver a unirse explícitamente mediante invitaciones.

## Palabras prohibidas

Los owners y administradores pueden administrar una lista versionada por servidor; los servicios
aprobados pueden leerla usando la credencial interna. Consultá las [instrucciones del contrato y
de migración](docs/forbidden-words.md). Aplicar el filtro a los mensajes
y los controles de clientes son integraciones separadas.
