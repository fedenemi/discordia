> Traducción al español de [`architecture.md`](architecture.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# Arquitectura de Servers

Servers es dueño de los servidores de la comunidad y de sus referencias de ícono/banner, las membresías,
las invitaciones, las categorías, los canales de texto y de voz, los roles, los permisos, la moderación
y las transferencias de propiedad. Es la fuente de verdad sobre si un usuario puede acceder
a un recurso de la comunidad.

Users es dueño de la identidad y del estado global de la cuenta. Communications es dueño del historial
de mensajes, las conexiones en tiempo real y la señalización de voz. Notifications es dueño de la entrega.
Esos servicios deben usar contratos explícitos en lugar de leer directamente los datos
de Servers.

## Límites de la aplicación

- `app/main.py` es el punto de entrada del proceso y expone la aplicación creada por
  la factory.
- `app/core` es dueño de la configuración, la composición de la aplicación, el comportamiento de salud y
  la política técnica compartida por los módulos concretos, incluidos el formato de logs,
  la correlación de requests y las trazas descriptas en [Observabilidad](#observabilidad).
- `app/db` es dueño del engine de SQLAlchemy, las sesiones con alcance de operación, la metadata
  declarativa de los modelos y el ciclo de vida de la base de datos.
- `app/integrations` contiene adaptadores para servicios externos y para el transporte de eventos
  cuando un caso de uso concreto los requiere.
- `app/modules/<capability>` es dueño de una capacidad de negocio vertical. Los routers manejan
  el transporte, los servicios coordinan casos de uso, los repositorios implementan la persistencia,
  los schemas definen los datos de transporte y los modelos definen el estado propio en la base de datos.

Las decisiones de permisos quedan dentro de Servers. No dupliques la verdad sobre permisos en
el gateway ni en otro servicio solo para evitar un contrato.

La representación compartida de roles, las reglas de administración y el límite de los datos de miembros
están registrados en el [contrato de administración de roles](adr/0007-role-administration-contract-es.md).
Servers sigue siendo el dueño de los datos y de la política; los futuros adaptadores de App Web y Mobile
consumen las APIs de roles a través de Gateway. La creación de roles, el catálogo, el listado de miembros
por rol, la enumeración de miembros actuales, las lecturas de miembros seleccionados, la selección del default,
el reemplazo de permisos, la asignación y remoción de miembros, y la eliminación de roles están
implementados en el documento OpenAPI vigente.

## Contrato con Gateway

Los clientes acceden a Servers solo a través del path público versionado `/api/v1/servers`.
Gateway valida la sesión actual, quita los headers de identidad reservados
enviados por el cliente e inyecta `X-Discordia-User-Id`. Servers acepta ese header
como la identidad del usuario autenticado y sigue siendo dueño de las decisiones de membresía y permisos
para cada recurso solicitado.

Las llamadas directas al servicio se limitan a salud, OpenAPI, tests aislados y diagnósticos
locales de confianza. No son un camino alternativo de integración para clientes.

`GET /api/v1/servers` lee las filas de membresía actuales para devolver resúmenes de navegación
acotados. Usa el índice existente `(user_id, joined_at, id)` para páginas por keyset;
el cursor es una posición, no un permiso. Cada página vuelve a verificar la membresía, así que un
miembro removido no puede seguir descubriendo un servidor a partir de una respuesta de listado anterior.

### Comunidades en común del perfil público (DIS-24)

`GET /api/v1/servers/mutual/{target_user_id}?limit=25&cursor=<membership UUID>`
intersecta las membresías actuales del viewer autenticado con las membresías actuales del
target explícito. Los límites son 1–50; los resultados contienen solo
`{servers:[{id,name,icon_url}],next_cursor}`. Las comunidades suspendidas/eliminadas quedan
excluidas. Las membresías sin roles siguen siendo elegibles. Un target desconocido y la ausencia de
comunidades compartidas producen ambos una página vacía; esto no revela el estado global
de la cuenta. Users es dueño por separado de la admisión del perfil público del target activo.

Las páginas se ordenan por `(joined_at,id)` descendente del viewer y usan una fila
de lookahead. El cursor opcional tiene que seguir perteneciendo a este mismo par elegible;
los anchors ajenos/de miembros que se fueron/no calificados devuelven un 422 seguro. Salir y volver a unirse
no puede revivir el UUID de membresía anterior. Cada página vuelve a verificar las filas actuales; no es
una concesión de autoridad persistente ni un lease distribuido. Todas las respuestas controladas
son no-store, una falla de dependencia es 503 y se rechazan los campos de query extra.

Los módulos dedicados de aplicación/SQL/router `mutual_servers` usan los índices de membresía
existentes y un presupuesto de sentencia SQL local a la operación de dos segundos dentro de
una transacción de lectura corta. No leen Users, no enumeran rosters, no copian datos privados
de membresía/owner, no mutan estado ni emiten eventos. Ver el
[contrato canónico del perfil público](../../discordia-infra/docs/contracts/public-profile-v1.md).
Este cambio agrega cero migraciones, variables de entorno y dependencias.

### Descubrimiento para el staff de la plataforma

`GET /api/v1/servers/admin` es una capacidad de lectura global separada, no un modo más amplio
de la navegación de miembros. Gateway ya quita los headers de identidad del cliente e
inyecta `X-Discordia-Is-Staff` confirmado por Users en cada request protegido. Servers
valida exactamente un header canónico `true` o `false` dentro de su ingreso de confianza
existente y luego autoriza al staff en `community/administration.py` antes de cualquier búsqueda
en la base de datos. La propiedad y los grants de roles de la comunidad no otorgan autoridad de staff de la plataforma.
No se requiere ninguna llamada adicional a Users ni ningún cambio de ruteo en Gateway.

`community/administration_repository.py` implementa el contrato de persistencia acotado
del servicio. Selecciona hasta `limit + 1` servidores antes de hacer el join y contar las filas de
membresía actuales en la misma sentencia de SQLAlchemy. Esto evita queries por servidor,
conteos totales no acotados y conteos inflados por joins con roles/canales. Los conteos incluyen
a los owners y no dependen del estado de la cuenta de usuario de otro servicio. El snapshot de la sentencia
es consistente para esa respuesta; no congela la plataforma entre páginas.

La query usa matching literal por prefijo en minúsculas y el índice existente de prefijo de nombre.
PostgreSQL pasa a minúsculas tanto el nombre como el patrón de búsqueda con la collation de la base de datos,
lo que evita diferencias con el manejo de mayúsculas Unicode de Python. Los caracteres comodín y de escape en
el prefijo del usuario se escapan antes de agregar el comodín final. El orden de creación usa
el índice existente `(created_at, id)`, descendente, y el índice de membresía sostiene los conteos de la página.
Un cursor es un UUID de servidor existente resuelto bajo la misma búsqueda, no una capacidad
de autorización. Los anchors inválidos o removidos requieren una primera página nueva con `422`.

La ruta se declara antes de la ruta de detalle por UUID. Los errores de dominio se mapean globalmente
a respuestas seguras `403`/`422`; los errores de identidad administrativa y de query tampoco son
cacheables. Las respuestas exponen solo IDs, nombres, conteos de miembros actuales, timestamps de creación y
de suspensión (nullable), y la continuación. Ver [el contrato administrativo](../README.md#administrative-server-listing)
para parámetros, ejemplos y el runner aislado de integración con Gateway. Backoffice
consume esta capacidad; no se introduce ninguna UI administrativa ni un nuevo límite de servicio.

`GET /api/v1/servers/{server_id}` devuelve un contrato de navegación propiedad de Servers:
la membresía activa actual preserva la identidad del servidor incluso sin roles. Las colecciones de canales
y categorías se cargan bajo los grants de rol y las excepciones actuales por canal. Un allow solo de canal puede
restaurar una entrada; un deny explícito remueve solo ese canal para los miembros comunes.
Los owners y los administradores explícitos conservan su bypass. Las pistas de gestión independientes mantienen sus propias políticas.
La decisión interna de navegación solo por membresía permite a los clientes sin roles
estar atentos a que se restaure la visibilidad sin autorizar ningún canal. Ver el
[contrato compartido de navegación](../../discordia-infra/docs/contracts/server-navigation-v1.md).

Para la navegación autorizada, la respuesta contiene `categories` más canales que
llevan cada uno `category_id`, `position` con base cero,
el `topic` actual y la `version` optimista, además de un `order_version` como string decimal
y `can_delete_channels`, `can_manage_messages` y
`can_ban_members` para el miembro actual. Una única transacción repeatable-read de solo lectura
proyecta la revisión del servidor, las categorías, los canales y las pistas actuales, así que una recarga
no puede combinar dos layouts commiteados. General es sintética y no una
fila de `categories`: `category_id: null` ubica un canal ahí. Los canales de General se
devuelven primero; las categorías y canales reales usan sus posiciones persistidas.
Servers deriva la pista de eliminación
de canales a partir de la propiedad, `manage_channels` o `administrator`; las
mutaciones de canales vuelven a verificar la regla porque la membresía y los roles pueden cambiar después de
que se carga la navegación. La respuesta es `Cache-Control: no-store` porque tanto
la visibilidad de los canales como estas pistas de UI son específicas del miembro actual.

La pista de moderación de mensajes reutiliza la misma lectura de grants efectivos. Es verdadera
para el owner o para un miembro con `administrator`, o para un miembro común con
`view_channels` y `manage_messages`, incluidos grants aportados por distintos
roles asignados. El permiso de envío no es necesario. Esta pista a nivel de servidor es solo
para presentación: Communications verifica la visibilidad actual del canal y la autoría
persistida en cada eliminación, y después usa la decisión interna de moderación existente
para un mensaje ajeno. Los clientes pueden exponer la eliminación por parte del autor independientemente de
la pista. Un cambio de permisos posterior aparece en la siguiente lectura de navegación; una pista
verdadera anterior nunca autoriza una mutación. Los clientes más viejos ignoran el campo aditivo,
y los clientes más nuevos deben tratar su ausencia en un servidor más viejo como la falta de pista de moderación.

La pista `can_send_messages` por canal y el `mute_expires_at` de la respuesta
no se derivan de esa lectura de grants. `access_repository._channel_operation_conditions`
es la única definición de una operación de canal (bypass de owner/administrador,
reglas de canal ordenadas por jerarquía sobre la unión de grants del servidor, la barrera del mute y
el tipo de canal). `find_internal_channel_access`, que Communications llama
antes de guardar un mensaje, y `find_navigation_send_access` construyen ambos su
sentencia a partir de ella, así que la pista no puede seguir una regla distinta a la del rechazo.
La lectura de navegación evalúa cada canal en una sola sentencia con outer join dentro
de la misma transacción repeatable-read: un miembro silenciado, que no puede escribir en ningún lado,
igual produce una fila que lleva la fecha límite. La fecha límite usa las propias condiciones
de la barrera del mute y es el instante en que esa barrera se levanta. Un mute y su revocación
manual ya anuncian `server.member.mute_updated`, y el vencimiento natural
publica el mismo evento en la fecha límite; ninguno de ellos cambia una revisión, así que
los clientes vuelven a leer la navegación ante ese evento para su propio usuario o cuando
pasa la fecha límite. La ausencia de los campos en un servidor más viejo significa "puede escribir".

La pista de ban usa esa misma lectura de grants efectivos: owner actual, administrador
explícito o `ban_members` alcanza, sin `view_channels`. No
decide la jerarquía ni el estado del target y no puede autorizar un comando. El servicio de ban
vuelve a verificar esos hechos en el momento de la ejecución; la autoridad de gestión de roles por sí sola
no da capacidad de ban. Una navegación nueva vuelve a verificar la membresía y los grants.

### Expedientes de investigación del staff

`community/investigation.py` es dueño de la parte de Servers de los expedientes de investigación
de Backoffice para un usuario o un servidor. Reutiliza el actor de staff de la plataforma descripto arriba,
autoriza antes de cualquier búsqueda y nunca consulta los roles de la comunidad. Users (cuenta,
actividad, acciones de la plataforma) y Communications (actividad de mensajes del servidor) atienden
sus propias lecturas de staff; Backoffice compone las tres respuestas de Gateway. Ningún servicio
llama a otro para armar un expediente y Gateway no agrega.

`community/investigation_repository.py` lee todas las listas de un expediente dentro de
`read_only_repeatable_read`, así que un reporte resuelto a mitad del request no puede aparecer dos veces ni
desaparecer entre listas. Cada lista selecciona `limit + 1` filas, de la más nueva a la más vieja, para exponer un
flag `more_*` en lugar de un cursor. Las búsquedas de usuario entre servidores usan el
índice de reportes `(target_user_id, created_at, id)` y el
índice de auditoría `(target_user_id, occurred_at, id)` de `0019_investigation_indexes`;
las búsquedas por servidor reutilizan los índices existentes que empiezan por servidor. Los servidores eliminados
no aparecen porque la eliminación terminal ya purgó sus reportes y filas de auditoría;
los servidores suspendidos siguen visibles. Los motivos de los reportes se exponen al staff exactamente igual que a
los moderadores, mientras que el contenido de los mensajes, los perfiles y el estado de la cuenta quedan con sus
dueños. Ver el [contrato administrativo](../README.md#staff-investigation-dossiers).

### Lecturas de configuración y guardados atómicos de medios

`community/settings_router.py` es dueño del parseo estricto de JSON keep/remove y del parseo multipart
keep/replace/remove, de las lecturas acotadas y de la limpieza de uploads temporales. Ambas
imágenes se validan antes de que el servicio pueda subir cualquiera de ellas. Los banners comparten el
decodificador y el valor inmutable del ícono, con reglas adicionales de dimensiones finales en píxeles. La
[guía de implementación](server-settings.md) describe la disponibilidad y la verificación;
el [contrato canónico de configuración](adr/0010-server-settings-contract-es.md) sigue siendo el
target HTTP/en vivo y el diagrama de guardado-hasta-refresco; el perfil de medios contiene la
secuencia canónica de prechequeo/upload/barrera final.

`community/settings.py` autoriza las lecturas del owner/administrador actual dentro del
alcance repeatable-read de solo lectura existente. Los guardados reutilizan el lock de servidor activo
del repositorio de ordenamiento y refrescan antes de los chequeos de membresía actual, owner/grants y
revisión. Esta barrera raíz se serializa con los escritores de roles, la aceptación de propiedad,
la salida/ban, la suspensión y la eliminación. La autorización precede a los chequeos de revisión,
que preceden al reconocimiento de no-ops. Una pista cacheada o un hecho del ORM anterior a la espera no es un lease.

Los reemplazos primero adquieren esa misma barrera y verifican autoridad/revisión/desborde,
y después hacen rollback de la transacción de lectura/chequeo para liberar su conexión. El adaptador
de almacenamiento existente sube el ícono y después el banner sin una transacción de base de datos abierta.
La transacción final vuelve a adquirir y refrescar la barrera y repite todos los chequeos;
ningún hecho previo al upload autoriza esa escritura posterior. Los guardados solo de keep/remove necesitan
únicamente la transacción final. El almacenamiento conserva su propiedad acotada de workers, segura ante cancelaciones.

`community/settings_repository.py` prepara cada referencia de nombre/imagen modificada, el timestamp, un incremento
de la revisión de configuración y un intent mínimo `servers.settings_changed.v1`. El
servicio hace commit una sola vez antes de devolver la configuración completa. Los no-ops verificados no escriben
nada; un flush/commit fallido confirmado hace rollback de los datos y del intent juntos.
La pérdida del acuse de commit requiere una reconciliación basada en lectura. Las revisiones de acceso/orden
no cambian. Los uploads inmutables completados pueden quedar sin referencia después de
una falla del proveedor, del chequeo final o de la base de datos; no se intenta ninguna compensación ni reintento.
La columna de acceso del outbox conserva la
revisión de acceso actual; solo su payload versiona la configuración.

La navegación calcula `can_manage_server_settings` a partir del mismo snapshot actual de owner/admin,
independientemente de la visibilidad de los canales y de los mutes. La admisión interna de navegación
solo por membresía selecciona su revisión de configuración en la misma sentencia que la
membresía y la revisión de acceso. El parser de compatibilidad de Communications acepta este
campo aditivo sin cambiar la autoridad ni los controles de navegación.

El publisher común selecciona los intents de configuración con tiempo solo de envelope e identidad
de reintento estable. El éxito HTTP informa únicamente el commit local. Los consumers completos de configuración
y el soporte de medios/clientes siguen siendo prerrequisitos del rollout; la compatibilidad del parser
no es entrega de la configuración. Reutilizá el diagrama canónico en lugar de duplicarlo.

### Suspensión por parte del staff

`POST /api/v1/servers/{server_id}/suspension` y
`DELETE /api/v1/servers/{server_id}/suspension` reutilizan exactamente la política de
`AdministrativeActor` y `StaffRequiredError` del descubrimiento para la plataforma; no
introducen un segundo guard de staff ni contactan a Users. El prefijo protegido de Servers
ya está ruteado por Gateway, así que no se requiere ningún cambio de rutas en Gateway. Solo el staff
global puede usar estos comandos: la propiedad de la comunidad y `administrator` siguen siendo
insuficientes.

`community/suspension.py` autoriza antes de la persistencia. Después, su adaptador de SQLAlchemy
bloquea la fila del servidor y conserva todas las membresías, roles, canales e invitaciones.
En una transición de estado real escribe `suspended_at`, `suspended_by_user_id` y un
motivo normalizado opcional, incrementa `access_version` y prepara una fila de outbox
`servers.access_changed.v1` en la misma transacción. Repetir el estado actual
no cambia ninguno de esos valores y no prepara ningún evento. Una reactivación limpia solo
los campos de auditoría de la suspensión activa; no recrea ni elimina datos de la comunidad.

La navegación de miembros, las páginas de servidores de miembros, las decisiones de acceso a canales, la visibilidad
de canales de texto y las operaciones de invitación filtran todas por `Server.suspended_at IS NULL`.
El lock de invitación que empieza por el servidor participa en la misma barrera, lo que impide que
un canje que empezó antes del comando haga commit después de una suspensión. Un
servidor suspendido no es descubrible para los miembros ni para quienes llaman a las invitaciones, mientras que el descubrimiento
del staff lo sigue mostrando con `suspended_at`.

El payload versionado del evento es `{server_id, access_version, suspended,
actor_user_id, acted_at}`. El publisher del outbox rutea su tipo de evento a través del
topic exchange existente con entrega at-least-once. Communications es dueño de la invalidación
local de sesiones: debe conservar la versión más alta que haya observado para un servidor,
deduplicar los IDs de envelope y revalidar con Servers para obtener una nueva decisión de acceso. No hay
ningún consumer de Communications implementado en este repositorio; su contrato es este
evento más el proveedor interno de acceso existente.

### Eliminación de servidores por parte del staff y del owner

`DELETE /api/v1/servers/{server_id}` reutiliza los mismos `AdministrativeActor` y
`StaffRequiredError` que el descubrimiento y la suspensión del staff. El body debe confirmar
exactamente el nombre actual del servidor. El servicio autoriza al staff antes de la persistencia y después
el repositorio bloquea la raíz del servidor activo. Esa fila es la barrera de mutación compartida:
los escritores de canales, categorías, roles, moderación, invitaciones y membresías o bien
hacen commit antes de la eliminación y quedan incluidos en su limpieza, o bien se reanudan después de la eliminación
y fallan el predicado de servidor activo.

La transacción que acepta avanza `access_version`, setea los campos de auditoría terminales,
limpia el ícono/banner y las referencias de owner/default, elimina todos los hijos operativos
propiedad de Servers y conserva solo la raíz del servidor no restaurable, una operación de `server_deletions`
y una fila de outbox `servers.server_deleted.v1`. Las lecturas activas y del staff,
las decisiones internas de acceso, la suspensión, los flujos de invitación y el replay de creación
excluyen todos las raíces terminales. Ningún camino de código limpia los campos terminales ni reconstruye el
grafo eliminado.

La operación y el evento comparten un UUID de evento de eliminación estable. Un reintento HTTP exacto
devuelve ese UUID y el estado actual `pending` o `completed` sin repetir la
limpieza ni la publicación. Communications acusa recibo con
`communications.server_history_deleted.v1`; Notifications acusa recibo con
`notifications.server_state_deleted.v1`. La cola durable común de receipts valida
tanto el UUID del servidor como el UUID del evento original, preserva el primer timestamp de cada
dueño y cierra la operación solo después de que ambos receipts hacen commit. Ninguno de los handlers de receipts
lee ni elimina datos propiedad del servicio que acusa recibo.

El comando del owner y la lectura de estado de la siguiente secuencia están implementados.
El POST del owner requiere la propiedad actual
de un servidor no suspendido y no terminal bajo el mismo lock de mutación; los grants de roles
y la condición de staff no lo saltean. El GET recupera solo la operación del solicitante registrado o
del staff actual después de la remoción de la membresía. Las nuevas proyecciones de la operación usan
una versión de acceso como string decimal; la respuesta existente del staff sigue siendo numérica.
La [decisión sobre la API del owner](adr/0008-server-deletion-events.md#owner-api-v1)
define los errores exactos, la confirmación, el replay terminal y la compatibilidad. DIS-303
es dueño del contrato del ciclo de vida en App. Los campos de auditoría existentes alcanzan; no se requiere
ninguna migración, evento, cola, dependencia ni variable de entorno nueva.

```mermaid
sequenceDiagram
    actor Owner
    actor Staff
    participant Gateway
    participant Servers
    participant DB as Servers PostgreSQL
    participant Broker as RabbitMQ
    participant Communications
    participant Notifications
    alt Implemented staff command
        Staff->>Gateway: DELETE server with exact name
        Gateway->>Servers: Trusted user and staff headers
        Servers->>Servers: Require current platform staff
        Servers->>DB: Lock nonterminal root
    else Current owner command
        Owner->>Gateway: POST server/deletion with exact name
        Gateway->>Servers: Trusted user identity
        Servers->>DB: Lock nonterminal root and refresh current state
        Servers->>Servers: Require active server and current owner under lock
    end
    Servers->>DB: Confirm name and fence/purge owned graph under lock
    Servers->>DB: Retain operation and stable outbox event
    DB-->>Servers: Commit
    Servers-->>Gateway: 202 stable operation after commit
    Servers->>Broker: servers.server_deleted.v1 (retryable)
    par Consumer-owned cleanup
        Broker->>Communications: Stable deletion event
        Communications->>Broker: communications.server_history_deleted.v1
    and
        Broker->>Notifications: Stable deletion event
        Notifications->>Broker: notifications.server_state_deleted.v1
    end
    Broker->>Servers: At-least-once owner receipts
    Servers->>DB: Correlate and record idempotently
    Note over Servers,DB: completed only after both owner receipts
    opt Read-only recovery
        Owner->>Gateway: GET server/deletion after lost response
        Gateway->>Servers: Current user and staff identity
        Servers->>DB: Read retained operation for requester or current staff
        Servers-->>Gateway: 200 pending/completed, or non-disclosing 404
    end
```

Los consumers y sus colas durables deben estar deployados antes de habilitar el producer
de Servers. Una falla del broker deja la fila de outbox pendiente para reintento; los receipts inválidos
usan el camino de dead-letter existente, mientras que las fallas transitorias de la base de datos vuelven a encolarse. Una vez que
existe el estado terminal, la recuperación es solo hacia adelante. La API completa, los ejemplos de wire,
el argumento de concurrencia y las reglas de recuperación están registrados en
[ADR 0008](adr/0008-server-deletion-events-es.md).

`POST /api/v1/servers/{server_id}/categories` crea un nombre de visualización normalizado
para un owner o un miembro con `manage_channels` o `administrator`.
La membresía se verifica antes del nombre de la categoría, lo que preserva la respuesta
`404` habitual para quienes no son miembros. Los nombres de categoría son únicos dentro de un servidor: el
servicio informa los duplicados conocidos y la restricción de la base de datos traduce una
carrera de creación concurrente a `409`.

`PATCH /api/v1/servers/{server_id}/channels/{channel_id}` cambia `name`,
`topic` y, opcionalmente, la ubicación, sin cambiar el tipo de canal. Omitir
`category_id` preserva la ubicación; un UUID debe identificar una categoría del mismo
servidor, mientras que un `null` explícito mueve el canal a General. El servicio verifica
el nombre final y el alcance de la categoría antes de que el repositorio aplique todos los cambios
solicitados mediante una única actualización versionada. Esa actualización incrementa la versión, así que un
cambio concurrente de metadata o de ubicación devuelve `409` en lugar de ser sobrescrito
silenciosamente. Mover un canal por esta ruta de metadata lo agrega al final del
grupo de destino, cierra su hueco anterior y avanza la revisión de orden del servidor,
que es independiente. Los nombres de canal siguen siendo únicos en `(server_id, category_id)` y la
restricción de la base de datos cierra las carreras después del chequeo a nivel de servicio.

`PATCH /api/v1/servers/{server_id}/navigation-order` es dueño del movimiento explícito de categorías y
canales. El request lleva un recurso, un destino con base cero y
el último `order_version` observado; los requests de canales seleccionan explícitamente una categoría
real o el grupo General null. La aplicación primero bloquea la fila del servidor activo
y después vuelve a verificar la membresía y la autoridad `manage_channels`/`administrator`. Esa fila
es la única barrera de mutación para crear, mover, actualizar la ubicación y eliminar.
Las restricciones únicas diferidas permiten desplazamientos de posiciones basados en conjuntos dentro de la transacción
y, aun así, rechazan un layout commiteado no único. Un movimiento visible exitoso
incrementa `order_version` una vez; un movimiento a la misma posición lo conserva. Quienes esperan refrescan
el servidor bloqueado y rechazan una revisión desactualizada con `409`, así que los clientes concurrentes
no pueden hacer commit ambos a partir del mismo snapshot.

`POST /api/v1/servers/{server_id}/channels` crea la metadata de un canal de texto o de voz
para el owner actual o un miembro con `manage_channels` o
`administrator`. El servicio verifica primero la membresía, así que quienes no son miembros siguen recibiendo
`404 {"detail":"Server not found"}` y no pueden descubrir el servidor a través de
este endpoint. Verifica los grants de permisos actuales antes de las búsquedas de categoría o de nombre
y antes de escribir; un miembro sin ninguno de los dos grants recibe
`403 {"detail":"Missing required permission"}` sin que se persista ningún canal.
Los datos de navegación no autorizan esta mutación: Servers vuelve a verificar la membresía
y los grants actuales cuando se procesa el request.

## Creación de servidores y almacenamiento de íconos

El [contrato de configuración del servidor v1](adr/0010-server-settings-contract-es.md) define
la política de configuración, HTTP y el límite de metadata en vivo multi-servidor. Los guardados de nombre reutilizan
esta propiedad del almacenamiento y esta barrera de mutación con una revisión independiente. Los guardados de
medios y la entrega de configuración a Communications/App siguen pendientes. El contrato es
la secuencia canónica de guardado-hasta-refresco y nombra a cada dueño de la implementación.

Los acuses de creación, los ítems de la lista de servidores del miembro y el objeto de servidor anidado del detalle
incluyen `banner_url` nullable y `settings_version` como string decimal junto a
`icon_url`. La base de datos aporta la revisión 1 y ningún banner tanto para las raíces heredadas como para las
nuevas. El replay lee los valores persistidos actuales sin restaurar imágenes anteriores
ni resetear revisiones. Las entradas de creación existentes, los acuses de bootstrap,
los envelopes de navegación y la visibilidad de canales sin roles no cambian. Las formas de descubrimiento
del staff y de membresía/roles no ganan campos de imagen/configuración.

La revisión de configuración independiente nunca reemplaza a `access_version` ni a
`order_version`. La eliminación terminal limpia ambas referencias de imagen guardadas en su
transacción con barrera existente, sin eliminación en el proveedor ni reseteo de la revisión de
configuración. La restricción ampliada del outbox admite `servers.settings_changed.v1`; los guardados de nombre
lo preparan y el worker existente lo selecciona. Los dueños de la entrega en vivo y los requisitos
del rollout en producción siguen siendo los que nombra el contrato de configuración.

`POST /api/v1/servers` acepta el body JSON existente y un formulario multipart opcional
que contiene `name`, `request_id` y un archivo de ícono. El formulario multipart
no puede aportar un `icon_url`. El router valida la imagen antes del almacenamiento;
el servicio y el repositorio de la comunidad siguen siendo dueños de la transacción de bootstrap y
persisten la URL inmutable devuelta en la columna `icon_url` existente de Servers.

Solo se llama a un proveedor de upload cuando un request multipart contiene un ícono.
Servers puede usar Cloudinary o el origen local de imágenes de desarrollo a través del
límite `ServerIconStorage`. El upload al proveedor precede al commit de la base de datos;
el servidor, la membresía del owner, el rol default, los canales y el evento de outbox de membresía
siguen siendo atómicos dentro de PostgreSQL. Un upload externo exitoso seguido de una
transacción de base de datos fallida puede dejar un objeto sin referencia. Los nombres de objeto
únicos evitan sobrescribir íconos guardados; la limpieza automática de huérfanos no forma parte de
este límite. Ver la [decisión de creación e íconos](adr/0005-server-icon-creation-es.md)
para la validación, el replay, la selección del proveedor y la semántica de fallas.

## Moderación temporal de miembros

Las tres rutas `/api/v1/servers/{server_id}/members/{membership_id}/mutes`
delegan la autorización, la jerarquía, la identidad de reintento, el vencimiento y la política de commit a
`community/moderation.py`. `community/moderation_repository.py` es dueño de las
sentencias de PostgreSQL y de los locks de filas. Las dependencias HTTP traducen solo las fallas estables
`403`, `404` no descubrible, `409` y `422`.

Los owners, los administradores y los miembros con `ban_members` pueden silenciar una membresía de rango
estrictamente inferior. Quien no es owner no puede apuntarse a sí mismo, al owner ni a un
miembro de rango igual o superior. Las mutaciones bloquean el servidor antes que las filas del target y del
mute. Ese orden compartido serializa la regla dependiente del tiempo según la cual solo un mute
puede estar vigente a la vez; un reintento exacto de actor/request devuelve su fila
original, mientras que un comando en conflicto se rechaza.

`member_mutes` conserva el actor, la identidad del request, el motivo opcional, el vencimiento y
los campos de auditoría de revocación. Su clave foránea compuesta `(server_id, membership_id)`
vincula la restricción a una encarnación de la membresía y se propaga en cascada con la eliminación de la
membresía. Aplicar o revocar manualmente un mute incrementa `Server.access_version`
e inserta una fila de outbox `servers.permissions_changed.v1` en la misma transacción.
Los grants de roles subyacentes nunca se editan. Ver la
[decisión sobre mutes temporales de miembros](adr/0014-temporary-member-mutes-es.md).

`GET /api/v1/servers/{server_id}/moderation/members` expone una proyección de control
acotada y no cacheable. Repite la misma autorización de owner,
administrador o `ban_members` actual y la jerarquía estricta de targets que usan
los comandos de mute. Cada miembro contiene solo `membership_id`, `user_id` y un
mute vigente opcional con `id` y `expires_at`; el actor, el motivo y la auditoría
de revocación siguen siendo privados. La página también identifica su `server_id` y el
`access_version` actual, mientras que su cursor keyset por UUID es solo una posición y nunca un
lease de autorización. Cada continuación vuelve a verificar la autoridad actual y la elegibilidad
del target, y los clientes igual deben dejar que cada mutación vuelva a autorizar de forma independiente.

## Reportes de moderación

`community/reports.py` es dueño de la creación de reportes, la identidad de reintento, la deduplicación
de targets pendientes, las lecturas de moderadores y la política de revisión terminal. Los modelos HTTP estrictos
viven en `community/report_schemas.py`; `community/report_repository.py` es dueño de los
locks de PostgreSQL y de las lecturas por keyset. Los reportes conservan IDs de usuario y metadata de mensajes sin contenido
independientemente de las membresías y los mensajes, así que una remoción posterior no reescribe la
evidencia de la revisión. La eliminación terminal del servidor igual purga este agregado propiedad del servidor.

La creación requiere una membresía activa actual. Los reportes de usuarios resuelven a otro miembro actual
del mismo servidor bajo la barrera de mutación del servidor. Los reportes de mensajes tienen un límite
en dos fases: Servers primero prueba la membresía actual y la visibilidad del canal de texto en una
transacción de solo lectura, le hace rollback y después le pide a Communications el autor y la hora de creación
exactos del mensaje. A continuación, Servers bloquea el servidor y repite
cada chequeo local antes de insertar. Nunca mantiene una transacción de PostgreSQL abierta durante la
llamada de red, y Communications nunca recibe el motivo, la identidad de quien reporta ni un
reclamo de permisos aportado por el cliente. Una falla del proveedor no crea ningún reporte parcial.

La decisión externa sobre el mensaje es un snapshot actual, no un lease. Un mensaje puede ser
eliminado después de la confirmación mientras sus IDs estables quedan en el reporte. Un reintento
de un `request_id` commiteado se recupera antes de otra llamada al proveedor, incluso después de que el target
desaparece, pero quien reporta igual tiene que ser un miembro actual. Una entrada distinta bajo
esa identidad genera conflicto. Los índices únicos parciales garantizan un solo reporte pendiente por cada
`(server, reporter, exact target)` ante escritores concurrentes o no cooperativos.

Las páginas del listado van de la más nueva a la más vieja por `(created_at, id)` y contienen solo reportes pendientes.
El cursor de UUID de reporte conservado tiene alcance de servidor y es posicional, no un snapshot ni un
lease de autoridad; la capacidad actual de owner, administrador o `ban_members` se
vuelve a verificar en cada página y mutación. Una resolución guarda el primer revisor,
el timestamp y el resultado `reviewed` o `dismissed`. No realiza otra
acción de moderación ni avanza el estado de acceso. Los registros públicos excluyen el contenido,
los adjuntos, los perfiles, los emails, el estado de la cuenta y las credenciales internas. El
[contrato público e interno](contracts/moderation-reports-v1.md) exacto define las formas,
las fallas seguras y el rollout.

```mermaid
sequenceDiagram
    actor Member
    actor Moderator
    participant Gateway
    participant Servers
    participant DB as PostgreSQL
    participant Communications
    Member->>Gateway: POST report with request ID, target, and reason
    Gateway->>Servers: Trusted current user identity
    Servers->>DB: Read-only membership and channel preflight
    Servers->>DB: Roll back before remote I/O
    Servers->>Communications: Exact server/channel/message metadata decision
    Communications-->>Servers: Stable author and message time, or neutral denial
    Servers->>DB: Lock server; recheck actor, scope, retry, and pending duplicate
    Servers->>DB: Commit one content-free report
    Servers-->>Member: 201 new report or 200 exact retry
    Moderator->>Gateway: GET pending page / PATCH terminal state
    Gateway->>Servers: Trusted current moderator identity
    Servers->>DB: Recheck owner/admin/ban_members and read or resolve
    Servers-->>Moderator: Non-cacheable retained report state
```

## Expulsión de miembros

`community/kicks_router.py` expone el
`DELETE /api/v1/servers/{server_id}/members/{membership_id}` sin body a través del prefijo
existente de Gateway. `deps.get_kick_service` mapea los errores de política privados no-store;
`ModerationService.kick_member` es dueño de la autorización, la jerarquía y el commit.

Se bloquea primero el servidor activo, se vuelve a verificar la capacidad actual de owner/administrador/
`ban_members` del actor y después se bloquea la membresía exacta del mismo servidor. Los guards de sí mismo/owner
y de jerarquía estricta se comparten con la creación de mutes/bans; las posiciones de rol positivas más chicas
son más fuertes, las posiciones base/sin asignar quedan últimas en el ranking y administrator
nunca saltea la jerarquía. Los cambios de roles, el canje de invitaciones, la transferencia de propiedad,
la suspensión y la remoción se serializan a través de la misma barrera de la base de datos.

Una encarnación ausente autorizada hace commit de un no-op sin cambios. La autorización igual
precede a esa búsqueda, y el servicio nunca resuelve otra membresía actual por
ID de usuario. Así, un reintento viejo no puede expulsar una reincorporación posterior. No se requiere ningún request ID, fila
de expulsión conservada, ban ni migración nueva. Una invitación válida puede crear una nueva
encarnación con la semántica de unión existente.

`SqlAlchemyModerationRepository.remove_member_with_event` es la transacción compartida de ban/expulsión:
cancela una transferencia pendiente que apunte a esa encarnación, la elimina con las cascadas de
roles/mutes, incrementa access_version una vez, prepara el payload de remoción
`servers.membership_changed.v1` sin cambios y actualiza el conteo diario de
membresías. La creación de un ban además inserta su fila de ban durable; la expulsión no.
El rollback cubre estos efectos juntos. El ID de la membresía removida queda en el
outbox en lugar de ser una clave foránea a la fila eliminada.

Las decisiones autoritativas nuevas de navegación/canales niegan el acceso después del commit. El
publisher y los consumers existentes realizan el desalojo eventual; un HTTP 204 no
prueba la entrega. Communications actualmente cierra todos los sockets del usuario,
incluidos los de otras comunidades, sin revocar el login de Users; una remoción demorada puede
cerrar un socket abierto después de la reincorporación, pero no puede revocar esa nueva membresía.
Notifications desactiva el alcance de lectura removido bajo las reglas de versión existentes.
No se agrega ninguna llamada sincrónica downstream, ningún evento/routing key nuevo ni ningún cambio en los consumers.
La [decisión sobre la salida](adr/0009-voluntary-membership-departure-es.md) existente
registra esta limitación de los consumers y el ciclo de vida de las encarnaciones. La salida voluntaria
sigue siendo un comando aparte, solo sobre uno mismo.

## Bans durables de servidor

El `community/bans_router.py` dedicado expone la creación, la revocación, los catálogos
de bans activos y las lecturas del ban del usuario actual bajo el prefijo protegido existente de Gateway.
`community/moderation.py` y
`community/moderation_repository.py` comparten con los mutes los hechos actuales de jerarquía de actor y target;
el transporte de bans tiene sus propias fallas seguras y su validación no cacheable.
El [contrato público de bans](../README.md#server-bans) define los bodies y las respuestas.

La creación de un ban bloquea un servidor activo antes de las lecturas mutables de actor, reintento y target,
y después bloquea la membresía actual del usuario. Es la misma barrera que empieza por el servidor que usan
el canje de invitaciones, las mutaciones de roles y la suspensión. Un comando apunta a esa
encarnación actual, incluso después de salir y volver a unirse. Los guards de sí mismo/owner y la jerarquía estricta
se aplican a la creación; la capacidad de administrator no saltea la jerarquía. Una lectura verifica
la membresía y la capacidad del actor en el servidor activo sin requerir el target eliminado.

Los catálogos de bans activos reutilizan esa política de actor actual antes de resolver un cursor de UUID
conservado del mismo servidor. El adaptador lee las filas activas en orden descendente por `(created_at, id)`
a través del índice existente de servidor/creación/ID, con una fila de lookahead.
Los anchors revocados siguen identificando su posición de creación inmutable; solo las filas
devueltas requieren `revoked_at IS NULL`. Estas lecturas no adquieren locks de filas ni hacen commit de
cambios. Cada página es una observación actual, no un snapshot entre requests ni un
lease de autorización. La revocación no avanza `access_version`, así que ese valor
no puede versionar el catálogo. Los anchors desconocidos o ajenos devuelven el mismo 422 seguro.

La identidad conservada `(server_id, created_by_user_id, request_id)` se verifica después de la
autorización del actor actual pero antes de la búsqueda del target actual. El replay con el mismo target y
el mismo motivo normalizado devuelve la fila original sin una segunda mutación;
una entrada distinta u otro comando activo genera conflicto. Un replay de una fila revocada
más tarde informa esa fila y no puede volver a aplicar la moderación. La auditoría de bans tiene alcance de usuario y
sobrevive a la eliminación de la membresía; las asignaciones de roles y los mutes temporales se eliminan en cascada con
la encarnación removida.

Una sola transacción inserta `ServerBan`, elimina la membresía, avanza
`Server.access_version` una vez y prepara una fila de outbox `servers.membership_changed.v1`.
Su payload sin cambios contiene `server_id`, `user_id`, el
`membership_id` removido, `present: false`, `access_version`, `actor_id` y `changed_at`.
Los motivos de auditoría quedan únicamente en la tabla de bans. El cierre de la sesión ante una falla hace rollback
de los cuatro efectos. Un canje ordenado antes del ban puede devolver la
membresía existente, que el ban posterior remueve; un canje ordenado después del commit
falla el chequeo de ban existente antes de crear la membresía o consumir un uso.

La revocación bloquea el servidor activo antes de leer la autoridad actual del actor y de
bloquear el ban del mismo servidor por su ID conservado. Cualquier owner, administrador
o moderador con ban-members actual puede revocar un ban; ni su creador original ni la
jerarquía del target eliminado limitan esta operación. La primera transición escribe
el par de timestamp y actor de la revocación, con una hora no anterior a la creación.
Una repetición autorizada preserva la primera auditoría, incluso después de una reincorporación o de un
ban de reemplazo. Un ID ajeno o desconocido sigue sin ser descubrible. El commit
precede a la respuesta, y las escrituras o commits fallidos hacen rollback de ambos campos de auditoría.

La revocación no cambia membresías, asignaciones, mutes, usos de invitaciones, la versión de
acceso ni filas de outbox. Ningún acceso existente se restaura al cambiar la auditoría del ban:
el usuario tiene que canjear una invitación todavía válida. La barrera que empieza por el servidor del canje
ordena su chequeo de ban activo con la revocación: antes de la revocación falla sin
consumir un uso; después del commit puede crear atómicamente una nueva encarnación, la asignación default actual,
el conteo de usos, el incremento de versión y el evento ordinario de membresía presente.
El reintento original de creación del ban sigue devolviendo su fila revocada en lugar de
remover la nueva membresía. El ID de ban conservado evita que una revocación demorada
levante un ban distinto y más nuevo.

```mermaid
sequenceDiagram
    actor Moderator
    actor Member as Banned user
    participant Gateway
    participant Servers
    participant DB as PostgreSQL
    participant Worker as Existing outbox worker
    participant Broker as RabbitMQ
    participant Communications
    participant Notifications
    Moderator->>Gateway: POST server bans with user and request ID
    Gateway->>Servers: Validated current session and trusted actor
    Servers->>DB: Lock active server, authorize, check retry and target hierarchy
    Servers->>DB: Commit ban, membership deletion, version and removal intent
    Servers-->>Gateway: 201 committed or 200 exact replay
    Gateway-->>Moderator: Retained ban result
    Note over Servers,DB: Fresh access denies membership; invitation redemption shares this fence.
    Worker->>DB: Claim committed intent
    Worker->>Broker: Publish stable membership_changed event, present=false
    Broker->>Communications: Existing removal consumer closes user's local sockets
    Broker->>Notifications: Versioned removal deactivates read scope
    Note over Worker,Notifications: At-least-once delivery; API success does not await consumer completion.
    Moderator->>Gateway: DELETE server bans by retained ban ID
    Gateway->>Servers: Validated current session and trusted actor
    Servers->>DB: Lock active server, authorize actor, lock scoped ban
    Servers->>DB: Commit paired revocation audit, or checked unchanged replay
    Servers-->>Gateway: 200 retained revoked ban
    Gateway-->>Moderator: First revocation audit
    Note over Servers,DB: Revocation adds no membership, version or event.
    Member->>Gateway: Redeem a valid invitation
    Gateway->>Servers: Validated user and invitation bearer
    Servers->>DB: Lock server then invitation; recheck validity and active ban
    Servers->>DB: Commit new membership, default role, use, version and join intent
    Servers-->>Gateway: 201 new membership incarnation
    Worker->>DB: Claim committed join intent
    Worker->>Broker: Publish membership_changed event, present=true
    Broker->>Notifications: Project new membership at its committed version
```

Esto no agrega ninguna migración, setting de runtime ni consumer. El publisher puede reintentar un
evento estable después de una falla, y una caída del broker demora la limpieza downstream.
Hacer rollback del código del endpoint conserva los bans, revocaciones, remociones, uniones y
eventos pendientes ya commiteados; no compensa los cambios de moderación ni de membresía completados.

## Log de auditoría de moderación

`community/moderation_audit.py` es dueño de la autorización de la página actual y de la política
del cursor opaco. `moderation_audit_repository.py` resuelve anchors con alcance de servidor y lee
entradas inmutables de la más nueva a la más vieja por `(occurred_at, id)`. El router público devuelve
solo UUIDs estables de usuarios y recursos, a través de Gateway, con `Cache-Control: no-store`.
Cada continuación repite la verificación de membresía activa más la autoridad de owner, administrador o
`ban_members` antes de cualquier búsqueda de cursor.

La creación y la revocación manual de mutes y bans preparan una fila de auditoría en la misma
transacción de PostgreSQL existente que la transición de moderación. El actor y el target son UUIDs
de usuario estables, así que una eliminación posterior de la membresía no puede borrar el historial. Una revocación agrega
otra acción; el vencimiento natural de un mute no agrega nada. La eliminación terminal del servidor
remueve explícitamente sus filas de auditoría antes de eliminar la raíz del servidor.

Communications sigue siendo la autoridad sobre la autoría de los mensajes y la eliminación de mensajes
commiteada. Su outbox transaccional publica el evento estricto y sin contenido
`communications.message_deleted_by_moderator.v1`. Servers lo consume en una
cola de trabajo durable dedicada, valida la forma versionada completa e inserta
bajo una restricción única por evento de origen. Los duplicados exactos o concurrentes se vuelven
no-ops; la reutilización en conflicto es inválida y las fallas transitorias quedan pendientes para
reintento. Un canal conocido debe pertenecer al servidor indicado, mientras que se permite un canal ausente
para entregas demoradas después de la limpieza del canal.

```mermaid
flowchart LR
  moderation["Servers mute or ban transaction"] -->|same transaction| audit["Servers moderation audit"]
  messages["Communications moderator deletion"] -->|transactional outbox| broker["RabbitMQ"]
  broker -->|at least once| consumer["Servers audit work queue"]
  consumer --> audit
  clients["Web and Android"] -->|Gateway GET| audit
```

La migración `0015_moderation_audit` hace backfill solo de las acciones de mute y ban que pueden
reconstruirse a partir de las filas conservadas de Servers. No puede inferir los moderadores históricos
de mensajes. El [contrato v1](contracts/moderation-audit-v1.md) define las formas exactas
HTTP/de eventos, las exclusiones de privacidad, el rollout y la política de rollback solo hacia adelante;
el [registro de decisión](adr/0012-moderation-audit-es.md) explica la propiedad y los tradeoffs.

## Transferencias de propiedad

`community/ownership_transfers_router.py` expone las rutas protegidas de propuesta,
lectura de pendientes y decisión bajo el prefijo existente de Gateway `/api/v1/servers`.
Gateway aporta la identidad del usuario actual. El router es dueño de las formas HTTP
estrictas y de las respuestas no-cache; `community/ownership_transfers.py` es dueño de la autorización
de propuestas, la privacidad de los participantes, el ciclo de vida, el replay y la política
de decisiones terminales; `community/ownership_transfer_repository.py` es dueño de la
transacción de SQLAlchemy. El [contrato público](../README.md#ownership-transfers) y la
[decisión sobre transferencias de propiedad](adr/0015-ownership-transfer-lifecycle-es.md) son los
registros canónicos del comportamiento.

Una propuesta conserva IDs de usuario estables de origen y de target para auditoría, pero vincula a su
receptor con `target_membership_id`. El servicio bloquea primero el servidor activo
y después resuelve las encarnaciones de membresía actuales y la fila de transferencia conservada. Esta
barrera compartida serializa las propuestas y resoluciones con los bans, las uniones y los escritores
de roles. Devuelve un replay vivo exacto para el mismo owner y target, genera conflicto
con otro target pendiente válido y cancela el estado pendiente desactualizado antes de una nueva
propuesta o de una respuesta no accionable. El guard de un único pendiente de la base de datos sigue siendo
el respaldo final de concurrencia.

Las lecturas de pendientes no se convierten en una API de descubrimiento de miembros: solo el owner actual o el
target actual exacto pueden ver una propuesta válida, y una lectura de pendientes después de la
salida del target sigue siendo un 404 que no revela nada. La resolución primero identifica al usuario target
conservado. Si la membresía target pendiente de ese usuario ya no es la actual, el
servicio cancela la auditoría y devuelve el 409 de ciclo de vida antes de requerir una membresía
actual. En los demás casos, una aceptación o un rechazo requiere la membresía target actual
exacta. Una transferencia faltante, ajena, inaccesible o en la que el actor no es el target queda
oculta detrás del mismo 404. Una repetición exacta de una decisión aceptada o rechazada
es un replay verificado; una decisión opuesta genera conflicto y no produce un segundo cambio
de estado.

La aceptación es una única transacción de PostgreSQL. Cambia `Server.owner_membership_id`,
conserva la membresía saliente, remueve solo sus asignaciones explícitas a roles superiores
y asegura su asignación al rol base de jerarquía cero. Deja intactas las asignaciones
existentes del owner entrante, registra el estado de auditoría aceptado, incrementa la
versión de acceso de todo el servidor una vez y prepara un intent existente
`servers.permissions_changed.v1`. El rechazo y la cancelación solo registran
su estado de auditoría terminal. No modifican la propiedad, los roles, la versión de
acceso ni el outbox. Los resúmenes de navegación exponen el ID de la membresía del owner como un
campo de presentación actual, no como un lease de autorización.

`moderation_repository.py` cancela una transferencia pendiente que apunte a la membresía
que se está baneando antes de eliminar esa membresía, dentro de la misma transacción
con barrera de servidor. Si el target conservado resuelve después esa propuesta, el resultado
de ciclo de vida es 409 en lugar de un 404 encubierto; los demás actores siguen sin poder descubrirla.
El helper de cancelación es también el límite de propiedad mantenido para un futuro
flujo de salida de membresías; DIS-210 no agrega un endpoint de salida separado.
La auditoría de transferencia conservada no se elimina cuando desaparece una membresía target.

El límite de publicación del outbox no cambia. Una aceptación commiteada prueba solo
la transición local de propiedad, roles, versión, auditoría e intent. El publisher
existente puede entregar el evento estable más tarde o reintentarlo después de una falla; ninguna ruta
promete el refresco de los consumers, el desalojo de sockets ni una acción downstream completada.

## Administración de roles

La creación de roles, el catálogo, el reordenamiento de la jerarquía, la selección del default, el reemplazo de permisos, la asignación
y remoción de roles a miembros, la eliminación de roles y las lecturas privilegiadas de miembros usan el
path protegido existente de Gateway `/api/v1/servers`. Gateway aporta la
identidad autenticada. `community/roles.py` es dueño de la política de mutaciones;
`community/member_reads.py` es dueño de la autorización de lecturas, los snapshots y la presentación;
`community/role_repository.py` persiste los datos de roles y las proyecciones de lectura acotadas.
La forma común de los roles y el contrato de autoridad están registrados en
[ADR 0007](adr/0007-role-administration-contract-es.md), y los contratos públicos de request y
response están en el
[README](../README.md#roles-and-permissions). La versión de acceso de todo el servidor
y el intent de invalidación de permisos están definidos en
[ADR 0006](adr/0006-role-access-versioning-es.md).

La creación bloquea la fila del servidor activo antes de leer la membresía del actor o sus
grants actuales. Después de cualquier espera por el lock vuelve a verificar la autoridad actual: el owner o
un grant de `administrator` saltea el techo de grants, mientras que un miembro con `manage_roles`
ya tiene que tener los cinco grants iniciales. Bajo esta barrera que empieza por el servidor,
la persistencia agrega al final en `max(hierarchy_position) + 1`, hace flush del rol
antes de sus cinco filas de grants y deja que el servicio haga commit de ambos juntos
antes de devolver éxito. Una transacción fallida no deja ninguna de las dos mitades.

Un rol creado empieza en la versión 1, no es default y no está asignado a ninguna
membresía. La creación deja sin cambios el rol de bootstrap `Member`, el default actual,
las asignaciones, `Server.access_version` y el outbox; esta operación no necesita ninguna migración ni
evento.

Las lecturas del catálogo requieren membresía actual en un servidor activo, pero ningún grant de
gestión. El servicio verifica la membresía antes de resolver un cursor. La persistencia
selecciona como máximo `limit + 1` roles en orden `(hierarchy_position, id)` y después carga
los grants explícitos solo de la página devuelta en una única query acotada. Esto mantiene
el tamaño de página solicitado basado en filas de roles y evita una query por rol. El valor
`is_default` de cada rol se deriva del `default_role_id` leído del
servidor activo para ese request; lecturas posteriores pueden reflejar un default cambiado
sin cambiar la versión del rol. Las páginas son lecturas actuales, no un snapshot
que abarque varios requests. Cada página también devuelve el `Server.access_version` actual
como string decimal. Los consumers lo comparan entre páginas y reinician cuando
cambia, porque un reordenamiento o una eliminación puede mover el anchor UUID.
El cursor UUID es una posición de orden y no un token de autorización, y
los resultados del catálogo no exponen datos de membresía, perfil ni auditoría de asignaciones. Las rutas de creación,
catálogo, selección del default, reemplazo de permisos y listado de miembros
mantienen las respuestas exitosas y de error esperadas fuera de las cachés compartidas con
`Cache-Control: no-store`; Gateway conserva su límite existente de errores de sesión y de
ingreso.

### Reordenamiento de la jerarquía de roles

`PUT /api/v1/servers/{server_id}/roles/order` mueve un rol de posición positiva
inmediatamente antes de otro, o al lugar más débil. La fila del servidor activo es la
primera barrera de mutación. Después, el servicio vuelve a verificar la membresía y la autoridad
actual sobre roles, compara el `access_version` observado en el catálogo y bloquea la
jerarquía completa de roles del mismo servidor en un orden estable. La posición cero es el rol
base fijo y nunca es un target ni una referencia.

El owner puede mover cualquier rol positivo. Para quien no es owner, la mínima posición
positiva entre sus asignaciones actuales es el techo de jerarquía. El target
y la referencia solicitada tienen que ser ambos estrictamente más débiles. Un actor con `manage_roles`
sin `administrator` además tiene que tener todos los grants explícitos del servidor y
poder delegar todos los permisos de reglas de canal en todos los roles atravesados. Estos
chequeos evitan que el reordenamiento se convierta en un desvío del techo de
delegación existente.

La persistencia permuta los valores de posición positivos existentes, preservando los huecos.
Estaciona el target en un lugar positivo libre y desplaza las filas atravesadas de a una,
así que la restricción única por servidor, no diferible, de PostgreSQL nunca se viola
transitoriamente. Un movimiento real incrementa cada `Role.version` afectado, avanza
`Server.access_version` una vez y prepara una fila de outbox `servers.permissions_changed.v1`
en la misma transacción. Una posición relativa que ya se cumple es un
no-op verificado. La respuesta contiene el rol movido y la revisión del servidor
commiteada; los clientes recargan el catálogo versionado para cada fila desplazada.

### Listado de miembros por rol

`GET /api/v1/servers/{server_id}/roles/{role_id}/members` devuelve una página `200`
acotada a partir de una lectura propiedad de Servers. El servicio verifica la membresía en el servidor activo
y la autoridad de owner, `administrator` o `manage_roles` antes de
resolver el rol con alcance y después el cursor. La enumeración no aplica el
techo de grants de las mutaciones.

La validación del cursor hace join de la asignación del rol solicitado con una membresía actual
del mismo servidor. Después, la query de la página hace join de las filas explícitas de `MembershipRole` con
las filas actuales de `Membership` y selecciona solo `membership_id` y `user_id`.
Ordena por UUID de membresía y trae como máximo `limit + 1` filas, así que puede
derivar `next_cursor` sin un conteo total ni una query por miembro. El índice existente
`ix_membership_roles_server_role_membership(server_id, role_id, membership_id)`
sostiene el alcance, el orden y el cursor hacia adelante; este endpoint no agrega
ningún schema ni índice.

La selección del rol default no es en sí misma una asignación; el procesamiento de la unión escribe el
default seleccionado como una asignación explícita para una nueva membresía. La salida de una
membresía remueve las asignaciones de esa encarnación, así que una unión posterior con un nuevo
UUID de membresía no las restaura. Cada página repite la autorización y lee
las asignaciones actuales de forma independiente. Un cambio concurrente puede invalidar
un cursor con `422 {"detail":"Invalid role member list cursor"}`; los clientes reinician
desde la primera página. Las páginas no son un snapshot ni un lease de autorización. La
lectura no cambia asignaciones, el estado de roles/default, las versiones de acceso ni las
filas de outbox.

### Lecturas actuales de miembros y roles

Las rutas sin body `GET /api/v1/servers/{server_id}/members` y
`GET /api/v1/servers/{server_id}/members/{membership_id}/roles` se
montan junto al router de comunidad existente, bajo el prefijo protegido de
Gateway. `community/member_reads_router.py` valida la consulta acotada y
pasa solo el ID de actor confiable de Gateway. `community/member_reads.py` autoriza
a ese actor antes de resolver un cursor o una membresía seleccionada. La enumeración del roster
admite a los owners actuales, a los administradores explícitos y a los miembros con `manage_roles`
o `ban_members`. Las lecturas de roles y del detalle de permisos de un miembro seleccionado siguen limitadas
a la autoridad de owner, administrador o `manage_roles`, igual que el listado de miembros por rol.
El techo de grants para mutaciones no es una restricción de lectura. Las entradas del roster siguen siendo solo de identidad;
el acceso basado únicamente en ban nunca revela metadatos privilegiados de roles. Un servidor inexistente, suspendido o
inaccesible y un actor que no es miembro devuelven el mismo 404 de servidor. La
membresía seleccionada se busca dentro de ese servidor después de la autorización, así que
los IDs ajenos, de membresías que se fueron o de encarnaciones viejas siguen dando un 404 de miembro que no revela nada.
Las respuestas exitosas y los errores esperados de validación, identidad y dominio de Servers llevan
`Cache-Control: no-store`; las fallas de sesión y de ingreso de Gateway mantienen su
contrato existente.

Cada request usa una sesión de la factory de sesiones existente con alcance por
operación. El servicio inicia una transacción y fija PostgreSQL
`REPEATABLE READ READ ONLY` antes de su primera consulta de datos. La membresía y la
autoridad del actor, la resolución del destino y del cursor, la identidad, la revisión del servidor,
las asignaciones, la titularidad, los grants y el estado de silencio comparten entonces ese snapshot. El
servicio hace rollback de la transacción en `finally` ante éxito, error o
cancelación, y libera la conexión sin cambiar el aislamiento de todo el engine,
sin adquirir la barrera de mutación y sin escribir estado de auditoría ni de outbox.
`SET TRANSACTION` configura el comportamiento repeatable-read y de solo lectura antes de cualquier
consulta de datos. PostgreSQL establece el snapshot en la primera
sentencia que no es de control de transacción, que acá es la primera consulta de datos del actor;
todas las lecturas posteriores del repositorio en la transacción usan ese mismo snapshot. Las lecturas
de datos siguen siendo las consultas mantenidas del repositorio SQLAlchemy. Ver la
[documentación de aislamiento de PostgreSQL 17](https://www.postgresql.org/docs/17/transaction-iso.html#XACT-REPEATABLE-READ).

Ambos endpoints aceptan un límite de página de 1 a 100, con 50 por defecto, y un
cursor opaco acotado. Las páginas de membresías piden como máximo `limit + 1` filas en
orden ascendente por `(joined_at, id)` y reutilizan
`ix_memberships_server_joined_at_id`; los miembros sin asignaciones siguen en la página.
Las páginas de asignaciones piden como máximo `limit + 1` UUIDs de rol en orden ascendente
usando la clave primaria de `MembershipRole` ordenada por
`(membership_id, role_id)`. Su ancla de cursor tiene que seguir asignada a esa
misma membresía destino y servidor. Estas consultas de página mantienen acotada la
transferencia de resultados. La unión completa de permisos es una proyección `DISTINCT`
separada en la base de datos sobre todas las asignaciones actuales, que no devuelve a Python más que
la allowlist fija de once nombres; la unión no se trunca a la
página actual de IDs de rol. El vencimiento de silencios activos usa
`ix_member_mutes_server_membership_expires_at` y no devuelve motivo ni datos
de auditoría. La cantidad de consultas de datos se mantiene fija aunque crezcan los tamaños de página; no se emite ninguna
por cada miembro o rol devuelto. No hace falta ninguna migración ni cambio de índices.

La revisión de lectura se serializa como un string decimal canónico positivo de 64 bits
con signo. Cada continuación vuelve a autorizar a su actor y después verifica endpoint, servidor,
encarnación de la membresía del actor, destino seleccionado cuando corresponde, y revisión.
Una discrepancia de versión compatible devuelve 409 antes de resolver el ancla con alcance;
un ancla con alcance inválida o ausente devuelve 422. El descubrimiento de membresías sigue siendo
una enumeración paginada actual: ningún bloqueo del roster ni snapshot congelado sobrevive
entre requests. La versión de acceso detecta los cambios versionados, no todo
cambio posible de membresía; un ancla que desapareció exige reiniciar. La
respuesta del miembro seleccionado lleva la presentación completa y actual de grants en
cada página, mientras que los IDs de roles asignados quedan completos solo después de que llegó cada
página compatible hasta `next_cursor: null`. El vencimiento natural de un silencio puede cambiar
la elegibilidad con una revisión sin cambios. Ni una coincidencia de revisión ni una paginación
completa otorgan un lease de autorización independiente del tiempo.

### Flujo de lectura y actualización de miembros

La secuencia mantiene los snapshots de lectura separados de la transacción existente de
mutación de asignaciones. La lectura posterior a la mutación es un request nuevo y un snapshot nuevo:

```mermaid
sequenceDiagram
    actor Client as Authorized role manager
    participant Gateway
    participant Servers
    participant PostgreSQL
    Client->>Gateway: GET /api/v1/servers/{id}/members
    Gateway->>Servers: Request with trusted actor identity
    Servers->>PostgreSQL: Read-only snapshot; authorize and page memberships
    PostgreSQL-->>Servers: Current page and access_version string
    Servers-->>Gateway: Member page
    Gateway-->>Client: Member page with next_cursor
    Client->>Gateway: GET /api/v1/servers/{id}/members/{membership_id}/roles
    Gateway->>Servers: Request with trusted actor identity
    Servers->>PostgreSQL: New read-only snapshot; authorize and read assignments
    PostgreSQL-->>Servers: Role-ID page and complete presentation
    Servers-->>Gateway: Selected-member page
    Gateway-->>Client: Selected-member page with next_cursor
    Client->>Gateway: Existing PUT or DELETE member-role mutation
    Gateway->>Servers: Request with trusted actor identity
    Servers->>PostgreSQL: Commit assignment, access_version, and outbox intent
    PostgreSQL-->>Servers: Mutation commit
    Servers-->>Gateway: Mutation acknowledgement
    Gateway-->>Client: Mutation acknowledgement
    Client->>Gateway: Fresh GET /api/v1/servers/{id}/members/{membership_id}/roles
    Gateway->>Servers: Request with trusted actor identity
    Servers->>PostgreSQL: New read-only snapshot
    PostgreSQL-->>Servers: Committed assignment and current presentation
    Servers-->>Gateway: Refreshed member page
    Gateway-->>Client: Refreshed member page
    Note over Client,PostgreSQL: Refresh failure or cancellation does not undo the commit or authorize an automatic mutation retry.
```

### Selección del rol predeterminado

`PUT /api/v1/servers/{server_id}/default-role` acepta un body que contiene solo
el UUID obligatorio `role_id` y devuelve el `RoleResponse` existente sin envoltorio
con estado `200`. El servicio de roles toma el mismo bloqueo de fila del servidor activo antes
de verificar la membresía actual y la unión de grants explícitos del actor. Verifica la
autoridad de selección antes de resolver el destino dentro del mismo servidor: el owner actual
y un miembro con `administrator` pueden seleccionar cualquier rol, mientras que un miembro con `manage_roles`
solo puede seleccionar un rol cuyos grants explícitos sean un subconjunto de la
unión actual de ese miembro. Después de esperar un bloqueo, el servicio usa estado nuevo de servidor,
membresía, grants y destino. Repetir la elección actual tiene éxito solo
después de que estas verificaciones vuelven a ejecutarse.

El helper del repositorio para la selección hace flush solo de `Server.default_role_id`; la
sesión con alcance por operación hace commit antes de que el router devuelva éxito y hace rollback
de las fallas de persistencia inesperadas. Las asignaciones de membresías existentes,
las versiones de roles, `access_version` y el outbox no cambian. El
adaptador de canje de invitaciones toma el mismo bloqueo del servidor antes de leer el
predeterminado y escribir el `MembershipRole` explícito de una nueva membresía, así que un ingreso
ordenado antes de una selección recibe el rol anterior y un ingreso ordenado después recibe el
rol nuevo. El commit del canje mantiene juntos esa asignación, su incremento de versión de acceso
y la intención de outbox habitual `servers.membership_changed.v1`,
como se documenta en [ADR 0003](adr/0003-invitation-redemption-es.md). El
evento proyecta la presencia de la membresía; la selección no crea ningún evento y no
cambia los permisos de los miembros existentes.

La restricción compuesta diferida existente `fk_servers_default_role` protege
el predeterminado actual del mismo servidor como resguardo final en la base de datos. Para quitarlo, un
administrador primero selecciona un reemplazo; la selección cambia solo la política de ingresos
futuros y deja intactas las asignaciones existentes.

`DELETE /api/v1/servers/{server_id}/roles/{role_id}` acepta la última
`version` observada del rol en un body JSON estricto y devuelve un `204` vacío solo después del
commit. Después de adquirir la barrera de mutación del servidor activo, el servicio lee
la membresía y la autoridad actuales antes de resolver el rol del mismo servidor. Los owners
y administradores evitan el techo de grants del gestor limitado; un miembro con `manage_roles`
solo puede borrar un rol cuyos grants explícitos estén todos en la
unión actual de grants del actor. El servicio rechaza el predeterminado seleccionado antes de verificar
la versión del rol, así que el `409` del rol predeterminado gana cuando aplican ambos conflictos.
Un destino ausente o ajeno sigue siendo un `404` de rol que no revela nada después de las
verificaciones de membresía y autoridad.

El borrado y la selección del predeterminado comparten la barrera que empieza por el servidor. Si una selección
hace commit primero y convierte al destino en el predeterminado, el borrado devuelve el `409` de
predeterminado protegido. Si el borrado hace commit primero para un destino que no es el predeterminado, una
selección en espera recibe el `404` de rol ausente. El canje de invitaciones usa la misma
barrera al asignar el predeterminado actual a una nueva membresía. Cualquier mutación
de asignaciones tiene que cooperar con esta barrera; el bloqueo del rol con alcance y las
claves foráneas restrictivas siguen siendo resguardos de persistencia.

El repositorio bloquea y refresca el rol destino con alcance después de la barrera
del servidor, y después usa borrados por conjuntos para sus asignaciones y grants explícitos
antes de borrar la fila del rol. Estos borrados explícitos satisfacen las claves
foráneas RESTRICT; la restricción diferida del predeterminado del mismo servidor queda como respaldo.
Los demás roles y asignaciones no se tocan, los grants superpuestos siguen
vigentes y las posiciones de jerarquía no se compactan. No hace falta ninguna consulta de miembros
afectados ni un bucle de aplicación por asignación. Un borrado grande puede retener
el bloqueo del servidor más tiempo mientras PostgreSQL elimina sus filas hijas.

Cada borrado confirmado avanza `Server.access_version` una vez y guarda una
intención de outbox `servers.permissions_changed.v1` en la misma transacción,
sin importar cuántas asignaciones o grants se eliminaron. El payload del outbox
usa la versión confirmada del servidor, el ID del actor autenticado y un único instante UTC
`changed_at`. Una falla de flush o de commit revierte juntos la limpieza de filas,
la versión y la intención. Los requests nuevos al proveedor de acceso leen el estado confirmado
del rol; una decisión en curso todavía puede reflejar su snapshot anterior.
El worker común mapea `changed_at` y selecciona las filas de cambio de permisos cuando
arranca con la configuración de RabbitMQ. Una intención confirmada puede quedar pendiente mientras el
broker está ausente o no disponible, hay reintentos o avance pendientes, o el ruteo y la
confirmación no terminaron. El avance de la publicación no promete
consumo downstream, desalojo de sockets activos ni actualización de no leídos. El borrado de roles
no agrega ninguna migración, dependencia, variable de entorno ni ruta de Gateway.

### Asignación de roles a miembros

Las rutas sin body `PUT` y `DELETE`
`/api/v1/servers/{server_id}/members/{membership_id}/roles/{role_id}`
otorgan o quitan un rol de una encarnación de membresía actual. El actor sale
de la identidad confiable de Gateway. Un owner actual o un miembro con `administrator`
puede gestionar la asignación; un miembro que se apoya en `manage_roles` además tiene que tener
cada grant explícito del rol destino en su propia unión actual de grants. Los nombres de rol,
la posición en la jerarquía, la identidad del creador y el estado global de staff no
otorgan autoridad.

`community/roles.py` bloquea el servidor activo antes de verificar la autoridad o
resolver destinos. Verifica primero al actor, bloquea las filas de membresía del actor y del destino
en orden estable de UUID, y después bloquea el rol con alcance y la asignación.
Después de cada bloqueo que puede esperar, vuelve a verificar la autoridad actual; verifica
otra vez el techo de grants del rol destino antes de escribir o aceptar un no-op.
Los IDs de membresía ajenos y de miembros que se fueron no se resuelven globalmente, y la membresía
se verifica antes que el rol para que los llamadores no autorizados no puedan descubrir datos del destino.

Una asignación existente en PUT o una asignación ausente en DELETE es un no-op
`200` verificado. No reescribe los datos de auditoría de la asignación, no avanza la versión ni
prepara una fila de outbox. Una transición real escribe o borra solo el par
membresía-rol pedido, incrementa `Server.access_version` una vez y prepara una
fila de outbox `servers.permissions_changed.v1` en la misma transacción de PostgreSQL.
La respuesta acotada contiene `server_id`, `membership_id`, `role_id`,
`assigned` y el `access_version` confirmado; se devuelve solo después del commit.
No cambian ni `Role.version`, ni los grants del rol, ni la jerarquía, ni el predeterminado seleccionado.
El rol predeterminado no es una asignación implícita a los miembros actuales, y otro
rol asignado sigue aportando cualquier grant superpuesto.

Cada consulta de acceso autoritativa posterior lee las asignaciones actuales y combina
sus grants explícitos, así que observa un cambio confirmado sin una cache
de permisos separada. El campo de versión de acceso describe el estado confirmado; no es
un lease para un request en curso. Un evento de asignación tiene el payload
mínimo `server_id`, `access_version`, `actor_id` y `changed_at`
UTC canónico.

La base integrada mapea este evento a través del publisher compartido. El
lifespan de la aplicación arranca ese worker solo cuando está presente la configuración
de RabbitMQ existente, así que la publicación es un intento condicional posterior, después de que
la transacción hace commit. DIS-182 no agrega ninguna implementación de publisher, dependencia,
variable de entorno ni migración. La respuesta HTTP informa solo el commit de
PostgreSQL; no promete confirmación del broker, actualización de los consumers ni
desalojo de sockets. Las rutas usan `Cache-Control: no-store` para el éxito y los
errores esperados, incluidos los paths con UUID mal formados.

```mermaid
sequenceDiagram
    actor Client
    participant Gateway
    participant Servers
    participant DB as PostgreSQL
    participant Access as Next access decision
    participant Worker as Shared outbox worker
    participant Broker as RabbitMQ
    Client->>Gateway: PUT or DELETE role assignment
    Gateway->>Servers: Request with trusted actor identity
    Servers->>DB: Lock server, authorize, scope and recheck targets
    Servers->>DB: Change pair, increment access_version, stage outbox intent
    DB-->>Servers: Commit assignment, counter and intent
    par API response
        Servers-->>Gateway: 200 follows database commit
    and next fresh access decision
        Access->>Servers: Read current authoritative access
        Servers->>DB: Read membership and current role-grant union
        DB-->>Servers: Current committed state
        Servers-->>Access: Current access decision
    and optional later publication
        opt RabbitMQ configured and worker started
            Worker->>DB: Claim committed permissions_changed row
            DB-->>Worker: Pending outbox intent
            Worker->>Broker: Attempt routed publication
        end
    end
    Note over Gateway,Broker: HTTP success reports the database commit; publication and consumer effects are separate.
```

### Reemplazo de permisos

El reemplazo de permisos usa
`PUT /api/v1/servers/{server_id}/roles/{role_id}/permissions` con el conjunto completo
de grants explícitos y la versión actual del rol. El servicio bloquea primero el servidor
activo y después vuelve a verificar la membresía y la autoridad actuales tras cualquier espera.
Solo después de que el actor pasa la verificación base de autoridad resuelve el rol
destino dentro de ese servidor. Un actor que solo tiene manage_roles tiene que tener tanto los
grants actuales del rol como los grants deseados en su unión actual de roles asignados.
El servicio verifica la versión del rol recibida antes de aceptar un conjunto idéntico;
también impide quitar administrator de un rol asignado a la membresía actual
del actor, incluso para el owner o para un actor con otro rol de
administrador.

Para un conjunto idéntico, la operación hace commit de su transacción verificada sin
cambiar las filas de grants, `Role.version`, la marca de tiempo de edición del rol,
`Server.access_version` ni el outbox. Para un reemplazo real, el repositorio
reemplaza solo los grants del rol destino, incrementa una vez `Role.version` y el
`Server.access_version` de todo el servidor, e inserta una
fila de outbox `servers.permissions_changed.v1` en la misma transacción. La
respuesta común de rol se prepara a partir del estado bloqueado de rol/predeterminado y se devuelve
solo después del commit. La versión del rol es la revisión optimista de un rol;
`Server.access_version` es la versión conservadora de invalidación de todo el servidor.
Los roles sin asignar y las ediciones cuyos grants se superponen con otro rol igual avanzan la
versión del servidor una vez, evitando enumerar miembros y calcular diferencias de grants efectivos.

El proveedor interno existente de acceso a canales lee los grants confirmados del rol
en cada consulta autoritativa, así que quienes tienen el rol asignado observan un reemplazo en
su próxima decisión de acceso. Un commit no es un lease para una consulta que ya está en
curso y no desaloja un socket abierto ni promete la actualización del cliente.

```mermaid
flowchart LR
  gateway["Gateway · actor confiable"] -->|"PUT de permisos del rol"| service["community/roles.py"]
  service -->|"bloqueo del servidor primero y verificaciones"| database["Transacción de PostgreSQL<br/>grants del rol · Role.version<br/>Server.access_version · CommunityOutbox"]
  database -->|"commit"| service
  service -->|"200 objeto de rol común"| gateway
  access["Proveedor interno de acceso a canales"] -->|"consulta nueva de grants actuales"| database
  database -->|"fila de outbox confirmada"| publisher["CommunityOutboxPublisherWorker existente"]
  publisher -->|"entrega asíncrona, al menos una vez"| broker["RabbitMQ"]
```

Este camino no agrega ningún consumer de eventos de permisos. La publicación puede demorarse o
repetirse después de una falla del broker o del proceso; el éxito HTTP refleja el
commit en la base de datos de Servers, no la entrega ni la finalización downstream.

## Overrides de roles por canal

`channel_permissions_router.py` es dueño de las formas HTTP estrictas;
`channel_permissions.py` reutiliza la política actual de gestión de roles y la barrera de
mutación que empieza por el servidor; `channel_permission_repository.py` reemplaza las filas con alcance y
prepara la invalidación de acceso habitual. `access_repository.py` aporta los predicados
SQL compartidos por la navegación, las decisiones de un solo canal, las páginas de visibilidad y
las verificaciones de delegación de gestores. El repositorio general reexporta los puntos de entrada
de acceso establecidos para los llamadores existentes sin agregar otra capa de workflow.

El [contrato v1](contracts/channel-role-overrides-v1.md) define la precedencia por jerarquía,
la excepción de owner/admin, los techos de los gestores, la revisión persistente independiente del canal,
las formas HTTP y el rollback. El [ADR breve](adr/0011-channel-role-overrides-es.md)
explica las alternativas. Una edición real hace commit juntos de las reglas, la revisión del canal, la versión
de acceso y una fila de outbox habitual. Un vaciado nunca reinicia la revisión.
La asignación de roles, la selección del predeterminado, el borrado y el reemplazo de permisos también
verifican los poderes sobre reglas de canal para los gestores limitados.

La navegación filtra los canales en SQL y preserva las posiciones persistidas, incluidos
los huecos. Las categorías conservan su contrato existente de visibilidad/orden. La página interna
de texto se habilita por la visibilidad habitual del servidor o por un canal realmente visible,
independientemente del cursor, mientras filtra cada fila antes del límite.
Los miembros actuales siguen usando watches de navegación solo de membresía para enterarse de la restauración.

## Descubrimiento de menciones en canales

`community/mention_options_router.py` expone el selector sin body debajo del
prefijo protegido existente de Gateway. `mention_options.py` es dueño de la política de cursor con alcance y
de paginación; `access_repository.py` reutiliza los predicados actuales de autorización del autor
y de visibilidad del destinatario de DIS-366. La autorización y la página acotada comparten una
transacción repeatable-read de solo lectura, con rollback en cada salida. App enriquece las referencias
a usuarios a través de Users; Servers no devuelve ningún perfil ni datos privilegiados del
roster. El descubrimiento de roles y la sugerencia de everyone requieren el grant masivo a nivel de servidor o
la excepción de owner/administrador. El directorio administrativo existente sigue siendo privilegiado.
El [contrato del selector](contracts/channel-mention-options-v1.md) es dueño de los esquemas,
los límites de paginación, el ciclo de vida y el camino real de verificación por Gateway/proveedor.

## Proveedor interno de acceso a canales

`POST /internal/v1/channel-access-decisions` se monta por separado del
router público `/servers` y es de solo lectura. Communications usa la forma de un solo
canal para la admisión de mensajes y de tiempo real; Notifications usa la
forma de página de visibilidad para los alcances de lectura de canales de texto. Ambos llamadores se autentican
con el `INTERNAL_SERVICE_AUTH_HEADER` configurado y la
`INTERNAL_SERVICE_CREDENTIAL` disponible solo en runtime.

Los requests de un solo canal pueden omitir `server_id` (como hace Communications para
las suscripciones y el historial) y Servers deriva el servidor a partir de `channel_id`;
un servidor informado sigue siendo una restricción que se aplica. Los requests de página de visibilidad
tienen que incluir `server_id`.

El proveedor devuelve el ID de la membresía actual y un `access_version` positivo
con cada decisión exitosa. Devuelve el mismo body `404 {"allowed": false}`
para recursos inexistentes, de otro servidor, inaccesibles o con permiso denegado,
para que este límite de servicio no se convierta en una API de descubrimiento de recursos. La forma
de página usa un cursor keyset opaco `(created_at, id)` y vuelve a verificar la autorización
en cada request; devuelve solo canales de texto y se apoya en el índice keyset parcial
`ix_channels_server_text_created_at_id`. Estas lecturas evalúan las excepciones de canal; las escrituras de gestión de roles, el cacheo,
los eventos y las mutaciones quedan fuera de este límite de solo lectura.

La decisión `manage_messages` exige un canal de texto y una membresía actual en
el servidor al que pertenece. Los miembros ordinarios necesitan tanto visibilidad como un grant explícito
de moderación, que pueden venir de roles asignados distintos; no se requiere
permiso de envío. Los owners y administradores evitan esos grants, pero nunca el alcance del servidor,
la membresía ni el tipo de canal. La consulta existente evalúa todas estas condiciones
en una sola sentencia SQL sin cache, así que un permiso, una asignación o una
membresía eliminados se reflejan en el siguiente request. Su `access_version` positivo describe
el snapshot consultado, no un lease frente a cambios posteriores.

La decisión `add_reactions` usa la misma política de canal de texto, membresía actual,
servidor activo, owner/administrador y visibilidad que `manage_messages`,
con su propio grant explícito independiente. No requiere `send_messages` y
no está restringida por los silencios temporales. El grant y la visibilidad pueden venir de
roles asignados distintos. Las formas de éxito/error de un solo canal y la autenticación
interna entre servicios no cambian. Communications es dueño del estado y la entrega de las reacciones;
Servers aporta solo el snapshot actual de autorización.

La migración `0011_add_reactions` amplía el CHECK de permisos sin cambiar los grants
guardados ni los valores por defecto del bootstrap. Su downgrade rechaza la operación si quedan grants de reacciones,
sin borrar datos. La readiness verifica su revisión exacta y el vocabulario de permisos
validado. Ver la [guía de migraciones](../README.md#migrations) para la secuencia de imágenes
y el prerrequisito de compatibilidad de App de DIS-322 antes de asignar grants nuevos.

La migración `0017_mention_everyone` amplía el CHECK de permisos para incluir `mention_everyone`.
Este único permiso a nivel de servidor autoriza tanto las menciones `@role` como `@everyone`.
Su downgrade rechaza de forma transaccional la operación si quedan grants. La readiness verifica la
revisión exacta y el CHECK de permisos validado.

`POST /internal/v1/channel-mention-decisions` le indica a Communications qué menciones
puede usar el autor y qué miembros del canal pueden recibirlas (DIS-366).
La autoridad de envío del autor se verifica contra la membresía activa, el tipo de canal de texto,
los overrides de roles por canal y los silencios; una falla devuelve `404 {"allowed": false}`.
La visibilidad del destinatario se evalúa en el mismo snapshot de solo lectura, donde los silencios
del destinatario no restringen la visibilidad. Las menciones están sujetas a una cuota de 1.000 usuarios
distintos por mensaje: se priorizan las menciones individuales, las menciones masivas se evalúan
en orden de aparición, y cualquier mención masiva que supere la cuota se degrada por completo
a `plain_text`. La expansión de candidatos se limita a 1.001 en PostgreSQL usando un lateral
join para detectar el exceso sin cargar filas sin límite. Communications tiene que distinguir
los errores operativos transitorios de Servers de las decisiones `plain_text`.
Ver el [contrato v1 de decisiones de menciones](contracts/channel-mention-decisions-v1.md).

Communications usa la decisión `manage_messages` solo para borrar el mensaje de otro
autor; es dueño de las verificaciones de autoría, del estado del mensaje y del borrado. Servers
nunca acepta como prueba una afirmación del cliente sobre autoridad de moderación ni la
identidad del autor de un mensaje.

El vocabulario de `role_permissions` se extiende con la migración `0004_manage_messages`,
que no otorga nada automáticamente y rechaza un downgrade mientras queden grants
de moderación. La asignación y la edición de roles siguen usando el modelo de permisos existente.

La decisión `connect_voice` exige un canal de voz y, para miembros ordinarios,
`view_channels` junto con `connect_voice`. Propietario y administrador conservan
su excepción de permisos, nunca del tipo de canal. El resultado usa el contrato
existente con `text_channel: false`; la versión describe el estado consultado,
no un permiso permanente. Véase la [decisión de entrada a voz](adr/0004-voice-channel-admission-es.md).

`connect_voice` y `speak` exigen ambos un canal de voz y, para los miembros
ordinarios, `view_channels` más el grant pedido. Los owners y administradores
evitan esos grants explícitos, pero nunca el tipo de canal. Un silencio actual del miembro es
un predicado adicional para `send_messages` y `speak`, aplicado después de esos
atajos de grants para que incluso los owners y administradores queden restringidos. No
afecta a `view_channels`, `connect_voice` ni `add_reactions`. PostgreSQL evalúa
el límite exclusivo `expires_at > clock_timestamp()` en la misma sentencia que la membresía,
los grants y el tipo de canal; la decisión es actual en esa sentencia, no un lease.
Ver la [decisión de admisión a voz](adr/0004-voice-channel-admission-es.md) y la
[decisión de silencios temporales de miembros](adr/0014-temporary-member-mutes-es.md).

## Contrato de versionado de acceso por roles

Las decisiones actuales usan la unión de los grants de la allowlist en los roles asignados explícitamente
a la encarnación actual de la membresía, combinada con filas allow/deny con alcance de canal.
Para cada permiso de canal, gana el rol asignado más fuerte que tenga una
decisión explícita; las reglas ausentes se heredan al siguiente rol inferior, la posición cero se
evalúa al final, y la unión de grants del servidor aplica solo cuando ningún rol decide.
No se sintetiza ninguna asignación de rol base. La membresía del owner y un grant `administrator`
evitan los grants específicos de cada permiso, mientras que la membresía, el alcance del servidor, el tipo de canal
y la suspensión siguen aplicando. Salir y volver a entrar después genera un nuevo ID de membresía y
no recupera las asignaciones de roles anteriores; la suspensión filtra el acceso sin
borrar esa membresía ni su estado de roles.

Los reemplazos reales de permisos de roles, las asignaciones y remociones de roles a miembros,
los reordenamientos de jerarquía y los borrados permitidos de roles no predeterminados avanzan una vez el `Server.access_version` compartido
y hacen commit de una intención `servers.permissions_changed.v1` en la misma transacción.
Los no-ops verificados y las mutaciones sin commit no hacen ninguna de las dos cosas. DIS-216 implementa la producción
de eventos de silencio y el camino del publisher compartido; DIS-178, DIS-182 y DIS-190
agregan los productores de reemplazo de permisos, asignación/remoción y borrado de roles.
La matriz completa de mutaciones, el contrato de wire y los límites de entrega están
en
la [decisión de versionado de acceso por roles](adr/0006-role-access-versioning-es.md).
DIS-277 agrega snapshots de solo lectura de miembros y asignaciones que exponen la misma
revisión del servidor como string decimal; no cambian los acuses de las mutaciones
ni los payloads de los eventos. Los límites de cursor, vencimiento y consistencia están registrados en el
[contrato de administración de roles](adr/0007-role-administration-contract-es.md). La
[secuencia de lectura y actualización de miembros](#flujo-de-lectura-y-actualización-de-miembros) muestra cómo una
lectura nueva sigue al commit de la mutación existente.

## Observabilidad

Servers escribe logs estructurados, los correlaciona por request y puede exportar
trazas. El [README](../README.md#observability) lista los miembros del log, el
significado de los niveles y cada variable de configuración; esta sección registra dónde vive cada aspecto
y por qué.

### Pipeline de logs

`app/core/log_config.py` instala un handler en el logger raíz que escribe
cada registro como un único objeto JSON en la salida estándar. Uvicorn instala sus propios
handlers de texto antes de importar la aplicación, así que la factory de la aplicación
los quita y deja que esos loggers propaguen; por lo tanto, las líneas del servidor, de acceso y del servicio
comparten un formato y un `LOG_LEVEL`. La factory configura el logging
a partir del entorno del proceso antes del primer request, y el lifespan lo repite
con la configuración completamente cargada para que también aplique un valor de `.env`.

`DEBUG` se aplica solo al árbol de loggers `app`. El logger raíz nunca baja
de `INFO`, porque la salida de debug de terceros es detalle a nivel de wire cuyo
contenido Servers no puede garantizar.

Los casos de uso informan un cambio completado mediante `log_action` en
`app/core/action_log.py`. Los servicios lo llaman **después** de que la transacción hace commit y
solo cuando el estado realmente cambió, así que una línea significa un cambio durable: las repeticiones
idempotentes, los guardados sin cambios y los intentos revertidos no dejan rastro. Sus campos son
identificadores y valores de resultado pequeños. Nunca se le pasan motivos, nombres, tokens, links ni texto
de mensajes, y el filtro del log de acceso quita los query strings.
Los endpoints internos de decisiones de acceso loguean solo en `DEBUG`, ya que Communications
y Notifications los llaman en cada mensaje.

### Correlación de requests

`RequestIdMiddleware` en `app/core/request_context.py` es el middleware de aplicación
más externo, así que los rechazos de la verificación de credencial del gateway y del
guard de palabras prohibidas también se loguean y se responden con el identificador.

```mermaid
sequenceDiagram
    participant Gateway
    participant Servers
    participant Communications
    Gateway->>Servers: request with X-Request-ID
    Note over Servers: accept ^[A-Za-z0-9._-]{8,128}$ or generate a UUID,<br/>bind it for the duration of the request
    Servers->>Communications: message-report target read with the same X-Request-ID
    Communications-->>Servers: metadata
    Servers-->>Gateway: response with X-Request-ID
```

El identificador vive en una variable de contexto que se reinicia cuando termina el request,
así que no puede filtrarse al siguiente request que atienda el mismo worker. Un error
no manejado se loguea una vez con el identificador y después se vuelve a lanzar; el body del `500`
igual lo produce el handler de errores más externo del framework, que se ejecuta fuera de
este middleware, así que esa respuesta en particular no lleva el header `X-Request-ID`.

El consumer de RabbitMQ vincula el `correlation_id` AMQP de una entrega, cuando pasa
la misma verificación, mientras se procesa la entrega. Servers **no** fija
`correlation_id` en los eventos que publica. Cada publicación la hace el
worker del outbox después de que terminó el request, y `community_outbox` no tiene columna
para metadatos: su `payload` es el propio payload publicado y el sobre del evento
está fijado en `id`, `type`, `occurred_at` y `payload`. Por lo tanto, llevar el
identificador del request a la publicación necesita una migración de esquema
y no está implementado.

Servers no tiene endpoints WebSocket; el middleware deja pasar sin cambios los alcances
que no son HTTP.

### Trazas (tracing)

`app/core/tracing.py` es dueño de OpenTelemetry. `OTEL_EXPORTER_OTLP_ENDPOINT` en el
entorno del proceso es el único interruptor. Sin esa variable, el objeto `Tracing` queda
inerte: no se crea ningún tracer provider, exportador ni thread, y no se parchea
ninguna biblioteca. El SDK lee las variables estándar `OTEL_*` del entorno
del proceso, y por eso el campo de configuración no se completa desde `.env`: un
valor ahí habilitaría las trazas en Servers mientras el propio exportador no vería ningún
endpoint.

Cuando está habilitado, una instancia de la aplicación es dueña de un tracer provider, que se pasa
explícitamente a cada instrumentación en lugar de registrarse globalmente:

| Límite | Instrumentación | Alcance |
| --- | --- | --- |
| HTTP entrante | FastAPI/ASGI, envolviendo todo el stack de middlewares | Esta aplicación; se excluyen `/livez` y `/readyz` |
| HTTP saliente | httpx | Solo el cliente de Communications |
| PostgreSQL | SQLAlchemy, sobre el engine de la aplicación | Sentencias de ese engine; la conexión `LISTEN` del outbox no se traza |
| RabbitMQ | aio-pika | Publicación y consumo en todo el proceso; el contexto de traza viaja en headers AMQP |

El span entrante es el padre de los spans de base de datos y salientes del mismo
request, y los identificadores del span activo se agregan a cada línea de log. Los spans
registran el path del request sin su query string y el texto de la sentencia sin
los valores vinculados. La exportación ocurre en un thread en segundo plano con una cola acotada, así que un
collector inalcanzable descarta spans en lugar de demorar requests. El apagado quita
los parches de todo el proceso y vacía los spans pendientes después de liberar el engine.

Los gauges diarios de Datadog en `app/integrations/datadog.py` son un exportador
independiente con su propia configuración y no forman parte de las trazas.

## Persistencia y ciclo de vida

Servers es dueño de la base de datos PostgreSQL `discordia_servers`. Las operaciones de la API usan la
identidad de runtime y una sesión con alcance nueva; Alembic usa una identidad de migración
separada. Importar módulos no debe conectarse a PostgreSQL, y el arranque de la
aplicación no debe llamar a `create_all()` ni aplicar migraciones.

La aplicación es dueña de un engine reutilizable y lo libera durante el apagado.
`/livez` informa la salud del proceso sin I/O externo. `/readyz` verifica PostgreSQL
con un timeout acotado. La readiness exige exactamente `0020_merge_investigation_indexes`,
preservando cada historial de migraciones independiente, más las claves foráneas/checks/índices
de reglas de canal con alcance, el esquema de palabras prohibidas, los esquemas de reportes de moderación y de auditoría de moderación
con sus índices de investigación por destino,
la revisión tipada independiente del canal, las tablas/índices obligatorios existentes y las
restricciones de posición de categorías/canales, y
los tipos de columna de la configuración, la nulabilidad/valores por defecto, el check de versión positiva y el vocabulario
exacto y validado del outbox, las restricciones y columnas de la tabla de emojis personalizados,
más el CHECK de permisos de roles exacto y validado de trece nombres. Un sello de revisión falsificado o un check más débil con el mismo nombre
no establece compatibilidad. Las lecturas del catálogo y la limpieza de conexiones comparten el
plazo existente y la respuesta segura de no disponible.

La migración de configuración preserva las filas viejas y aporta valores por defecto. Un binario viejo
sin cambios requiere la revisión 0009, así que el rollout tiene que detenerlo/drenarlo antes de la migración
y del arranque de la imagen compatible. El downgrade bloquea las raíces de configuración y las filas del outbox
antes de verificar si hay banners cargados, revisiones mayores a 1 o eventos nuevos retenidos;
cualquiera de esos estados rechaza el rollback sin perder datos. Preferí una reparación hacia adelante.
La [guía de migraciones](../README.md#migrations) registra la secuencia para operadores.

## Entrega de eventos de comunidad

El request de borrado elimina la fila del canal y hace commit de un tombstone más un
evento de outbox `servers.channel_deleted.v1`. Cuando RabbitMQ está configurado, el
worker en segundo plano intenta la publicación y programa los intentos fallidos para reintento.
El transporte exige confirmación de ruteo del broker para que una llamada sea exitosa, pero
un intento configurado igual puede fallar, y la respuesta de borrado no informa
ese resultado posterior ni el avance de los consumers. El consumer de receipts vincula una cola
durable a `communications.channel_history_deleted.v1` y
`notifications.channel_state_deleted.v1`; valida el ID del evento original
contra el outbox de Servers antes de marcar como completo a cualquiera de los dueños. Ver la
[decisión sobre eventos de borrado](adr/0002-channel-deletion-events-es.md).

El borrado administrativo de servidores usa el mismo publisher de outbox y el mismo consumer durable
de receipts con contratos versionados distintos. Su transacción de aceptación deja el
servidor inaccesible y elimina los datos que son de Servers antes de responder; la limpieza remota
es asíncrona a propósito. La operación retenida se cierra solo después de que los receipts
`communications.server_history_deleted.v1` y
`notifications.server_state_deleted.v1` correspondientes referencian el evento
`servers.server_deleted.v1` exacto. Ver
[la decisión sobre el borrado terminal de servidores](adr/0008-server-deletion-events-es.md).

El publisher compartido envía `servers.membership_changed.v1` y
`servers.permissions_changed.v1`, más `servers.settings_changed.v1`, cuyo único
dato temporal está en el sobre. El lifespan de la aplicación arranca el
worker integrado solo cuando está presente la configuración de RabbitMQ existente. Reclama las filas
mapeadas que vencieron, canonicaliza las marcas de tiempo del payload y publica con ruteo persistente y
obligatorio y con publisher confirms; los intentos fallidos siguen siendo elegibles para un
reintento posterior. Es un intento condicional de publicación, no una garantía de que un
consumer aplique el evento.

El payload de silencio conserva la membresía y el usuario destino, los permisos afectados
`send_messages` y `speak`, el estado de la restricción, el plazo efectivo
opcional, el actor, el momento del cambio y la versión de acceso definidos en ADR 0014. El reemplazo
de permisos de roles, la asignación/remoción y el borrado usan el payload de
invalidación más chico `server_id`, `access_version`, `actor_id` y `changed_at`;
no contiene campos de destinatario, restricción ni vencimiento propios del silencio. El tipo de
evento compartido no hace que esos campos formen parte de un payload de rol. Notifications
no consume eventos de cambio de permisos. Las instancias compatibles de Communications
vuelven a consultar los recursos locales de texto/voz y los watches de navegación ante avisos que abarcan todo el servidor;
la entrega de texto además pide una decisión nueva a Servers antes de emitir contenido. La confirmación del broker no prueba
la actualización de los consumers ni el desalojo de sockets.

### El commit despierta la publicación

El worker no hace polling mientras está inactivo. Un trigger sobre `community_outbox` notifica en cada
insert, PostgreSQL entrega la notificación en el commit, y
`app/db/outbox_wake.py` mantiene una conexión `LISTEN` dedicada que despierta al
worker. La notificación es una pista, no el registro del trabajo: el worker igual
reclama filas de la tabla, se despierta en cada (re)conexión del listener y
mantiene un barrido de seguridad. Las filas que vencen sin un insert (una
publicación reprogramada, o un evento escrito para un instante futuro) se cubren leyendo
el `available_at` pendiente más temprano una vez, cuando el worker queda inactivo.

### Eventos en vivo para clientes conectados

Servers también registra filas `servers.live_dispatch.v1` a través del mismo outbox.
Cada una lleva el objeto exacto que recibe un cliente, la audiencia autorizada a recibirlo
y el `live_seq` del servidor, escrito en la transacción que cambia los
datos (`live_events.record_live_event`, llamado mientras se mantiene el bloqueo de la fila del servidor
para que la secuencia crezca en orden de commit). Communications retransmite el payload
sin cambios a sus sockets de sesión conectados; Servers sigue siendo la única autoridad sobre
los datos y sobre quién puede verlos.

La administración de roles registra estos eventos, todos dirigidos a cada miembro:

| Evento | `data` | Se registra cuando |
| --- | --- | --- |
| `server.role.created` | `role` | Se crea un rol |
| `server.role.updated` | `role`, `access_version` | Un reemplazo de permisos realmente cambia los grants |
| `server.role.deleted` | `role_id`, `access_version` | Se borra un rol |
| `server.role.reordered` | `roles` (`id`, `hierarchy_position`, `version` de cada rol positivo), `access_version` | Un reordenamiento realmente cambia el orden |
| `server.default_role.selected` | `role_id` | El puntero al predeterminado realmente cambia |
| `server.member.roles_updated` | `user_id`, `membership_id`, `role_ids`, `access_version` | Un rol realmente se asigna o se quita |

Los cambios en el árbol de canales (creación de categorías, creación, edición, movimiento y
borrado de canales, y un reordenamiento que realmente cambia el orden) registran un
evento `server.navigation.changed` con solo `order_version`. La navegación se
filtra por espectador y lleva sugerencias de capacidades por espectador, así que el evento no nombra
ningún canal y cada cliente vuelve a leer una vez su propio árbol autorizado como respuesta.

Los cambios de membresía registran dos eventos. `server.member.joined` o
`server.member.removed` (`user_id`, `membership_id`) va a cada miembro para que
las listas de miembros abiertas puedan volver a leerse. `server.joined` o `server.left` (`server_id`)
va solo a los sockets propios del usuario afectado para que su lista de servidores se actualice en
cada dispositivo; no lleva secuencia del servidor, porque el destinatario puede no tener
el alcance de ese servidor. Crear un servidor registra `server.joined` para su creador.
Las subidas y borrados de emojis registran `server.emojis.changed` sin datos.

La moderación y la administración registran eventos sin contenido para los lectores de
cada lista, así que el destinatario la vuelve a leer mediante su propio request autorizado:

| Evento | Audiencia | Se registra cuando |
| --- | --- | --- |
| `server.bans.changed` | permiso `ban_members` | Se crea o se revoca un ban |
| `server.reports.changed` | permiso `ban_members` | Se crea o se resuelve un reporte |
| `server.invitations.changed` | permiso `create_invites` | Se crea o se revoca una invitación |
| `server.forbidden_words.changed` | permiso `manage_messages` | La lista realmente cambia |
| `server.ownership_transfer.changed` | solo el owner saliente y el candidato | Se crea, cancela, rechaza o acepta una propuesta |
| `server.member.mute_updated` | cada miembro | Un silencio empieza o termina |

Una transferencia aceptada también registra `server.navigation.changed`, porque el
árbol de cada miembro muestra al owner. El vencimiento natural de un silencio no tiene un request al que asociar
un evento, así que crear un silencio también guarda su anuncio de vencimiento con
`available_at` fijado en el plazo; el worker del outbox lo publica cuando vence y
una revocación manual lo borra. Esa fila programada no lleva secuencia, ya que
su número se asignaría ahora pero se entregaría detrás de eventos más nuevos.

`role` es el mismo objeto que devuelven los endpoints HTTP de roles. Un comando que no cambia
nada (una asignación repetida, un predeterminado ya seleccionado, un orden ya
cumplido) no registra ningún evento. `access_version` es la revisión del servidor después del
cambio, así que un cliente puede seguir presentando una revisión actual sin hacer una lectura.

Dos endpoints internos detrás de la credencial de servicio de runtime responden preguntas
del momento de la entrega y devuelven solo identificadores:

- `POST /internal/v1/user-server-scopes` lista las membresías activas de un usuario con
  el `live_seq` de cada servidor.
- `POST /internal/v1/server-audience-decisions` devuelve cuáles de hasta 500
  usuarios candidatos tienen actualmente un permiso, o pueden ver actualmente un
  canal. Se incluyen los owners y administradores, como en la lectura HTTP protegida.

Los eventos en vivo repiten estado que las tablas ya tienen. Se publican
sin ruteo obligatorio porque, si no hay ningún proceso de Communications vinculado, no hay ningún socket
al que entregar y los clientes que se reconectan vuelven a leer. Un payload de más de 16 KiB se guarda
como `data: null`, que se entrega como un pedido de volver a leer. El contrato es
[realtime gateway v1](../../discordia-infra/docs/contracts/realtime-gateway-v1.md).

## Gestión de invitaciones

`POST` y `GET /api/v1/servers/{server_id}/invitations` crean links y listan los metadatos
activos que se pueden gestionar. `DELETE /api/v1/servers/{server_id}/invitations/{invitation_id}`
revoca un link existente. Los invitadores actuales gestionan sus propios links; los owners actuales y los
administradores gestionan todos. `community/invitations.py` mantiene esa política independiente de
HTTP y de SQLAlchemy, usando el adaptador concreto de `community/repository.py`.

Solo se guarda un hash del token. Las mutaciones bloquean el servidor antes que la invitación y
hacen commit antes de informar éxito; el canje usa el mismo orden. La gestión de invitaciones
no necesita broker, migración de esquema ni dependencias nuevas. Ver el [registro de decisión
y recorrido de invitaciones](adr/0001-server-invitations-es.md) para la API, las alternativas,
el comportamiento de la configuración, el contrato de concurrencia y los límites de integración con clientes.

## Canje de invitaciones

La membresía inicial del owner sigue el mismo límite de proyección que los ingresos posteriores:
la creación del servidor persiste una fila de outbox `servers.membership_changed.v1` en su transacción
de bootstrap. La migración `0003_owner_membership_backfill` encola un evento determinístico
para los owners cuyos servidores son anteriores a ese comportamiento, evitando un hueco permanente en la proyección
de no leídos sin duplicar los eventos posteriores de ingreso por invitación.

`POST /api/v1/servers/invitations/redeem` acepta el bearer en un body
autenticado. Servers bloquea el servidor y la invitación, vuelve a verificar la validez y los bans activos,
y devuelve una membresía existente sin consumir un uso. Un ingreso nuevo hace commit juntos de
la membresía, el rol predeterminado, el contador de usos, la versión de acceso y una fila de outbox
de cambio de membresía. El worker del outbox de comunidad publica ese evento confirmado
a través de RabbitMQ para Notifications; la entrega del broker no forma parte de la decisión
HTTP de ingreso. Ver la [decisión de canje](adr/0003-invitation-redemption-es.md).

## Salida voluntaria de la membresía

`community/membership_router.py` expone el snapshot mínimo de la membresía del usuario actual
y un comando de salida para una encarnación exacta. `community/memberships.py`
es dueño de las reglas de solo-uno-mismo y de owner; `community/membership_repository.py` es dueño del
bloqueo compartido del servidor y de la persistencia. Los miembros suspendidos pueden salir. Un reintento contra
un ID de membresía viejo no puede quitar un reingreso posterior. El helper de titularidad existente
cancela una transferencia pendiente dirigida a la encarnación que se va; las asignaciones de roles
y los silencios se borran en cascada sin borrar invitaciones ni el historial de mensajes.

```mermaid
sequenceDiagram
    participant Client
    participant Gateway
    participant Servers
    participant DB as Servers PostgreSQL
    participant Worker as Existing outbox worker
    participant Broker as RabbitMQ
    participant Consumers as Communications instances / Notifications
    Client->>Gateway: Read own membership; DELETE exact membership ID
    Gateway->>Servers: Current authenticated user
    Servers->>DB: Lock server, recheck own incarnation and owner
    alt Current owner's own target
        Servers-->>Client: 409 without mutation
    else Current non-owner's own target
        Servers->>DB: Cancel target proposal, remove membership, version + outbox
        DB-->>Servers: Commit
        Servers-->>Client: 204
        Worker->>DB: Claim committed membership event
        Worker->>Broker: servers.membership_changed.v1, present=false
        Broker->>Consumers: Independent durable deliveries
        Note over Client,Consumers: 204 does not prove socket eviction or read cleanup
    else Unknown or obsolete target
        Servers-->>Client: 204 without mutation
    end
```

Communications actualmente cierra todos los sockets del usuario, incluidos los de otras comunidades;
las sesiones de login de Users siguen siendo válidas. Notifications desactiva el alcance eliminado
y borra sus lecturas. El desalojo de sockets depende de la entrega del evento, y la entrega saliente
de chat puede continuar durante esa demora. La [decisión de salida](adr/0009-voluntary-membership-departure-es.md)
registra la API, los reintentos, la concurrencia y los límites del rollout. No hace falta ningún esquema ni
variable de configuración nuevos; se reutilizan los contratos existentes del publisher y del consumer.

## Métricas globales de creación de servidores

El staff lee `GET /api/v1/servers/admin/metrics?start_date=YYYY-MM-DD&end_date=YYYY-MM-DD`
a través de Gateway. La agregación UTC acotada reutiliza el índice de creación existente e
incluye las raíces suspendidas/borradas retenidas. La membresía no es un filtro y no se accede
a la base de datos de ningún otro servicio. Las marcas de tiempo existentes aportan el historial completo de creación.
No hace falta ninguna migración nueva.

Las variables opcionales, solo de backend, `DATADOG_SITE` / `DATADOG_API_KEY` habilitan una exportación cada cinco minutos de
gauges diarios de creación global. Una falla del proveedor no bloquea los requests ni la readiness.
Ver el [contrato compartido de métricas](../../discordia-infra/docs/contracts/global-metrics-v1.md)
y la [configuración de Datadog](../../discordia-infra/docs/observability/datadog.md) para el contrato del período
de 90 días, el dashboard, la configuración y la verificación real por Gateway.

Para el desarrollo local, el perfil opcional `datadog-local` de Infra selecciona el emulador
HTTP fijo usando `DATADOG_LOCAL_EMULATOR_ENABLED`. Todo entorno distinto de
`development` rechaza ese interruptor, incluso cuando la ingesta está deshabilitada. Las exportaciones locales
reconcilian los datos reales del dueño cada cinco segundos; producción mantiene 300 segundos. El
emulador cachea solo agregados y no es dueño de ninguna persistencia de dominio ni migración.

## Métricas por servidor

El [contrato de métricas de servidor](../../discordia-infra/docs/contracts/server-metrics-v1.md)
es el límite y el flujo canónicos. Servers es dueño del historial inmutable de primeros ingresos y de la
autoridad actual de owner/administrador. Communications es dueño de la actividad diaria y de los
conteos transaccionales de mensajes. Sus observaciones de actividad usan la barrera terminal
existente; las purgas con alcance preservan la retención de agregados globales. Los clientes combinan las dos
lecturas protegidas a través de Gateway sin un servicio de agregación nuevo.

### Historial del total de miembros

La misma lectura autorizada devuelve `total_members` junto con los primeros ingresos.
`server_metrics_repository` cuenta la membresía actual mediante su índice por servidor
después de los cambios exitosos de bootstrap/ingreso/salida/ban, dentro del bloqueo del servidor
y la transacción existentes. El bootstrap registra su línea base del día de creación; las
transiciones posteriores toman el reloj de la base de datos después de adquirir el bloqueo.
La clave de snapshot `(server_id, day)` admite lecturas de rangos acotados más una fila
anterior; las lecturas arrastran los días sin cambios sin recorrer todo el historial retenido.
La cobertura es independiente de los primeros ingresos y el runtime no puede reescribirla.
La purga terminal elimina los snapshots; no contienen identificadores de usuarios. El contrato
canónico define la semántica de stock a la fecha final, la cobertura desconocida y el rollout ordenado.

## Palabras prohibidas

Servers es dueño de una lista versionada por servidor. Los owners y administradores actuales la leen
y la reemplazan a través de Gateway; la barrera del servidor activo serializa el reemplazo
con los cambios de autoridad y de ciclo de vida. Communications lee snapshots confirmados
a través de un endpoint interno con autenticación separada. El [contrato](forbidden-words.md)
describe la validación, la concurrencia y el deploy.

## Emojis personalizados

`community/custom_emojis.py` es dueño del catálogo de cada servidor, de como máximo 50 emojis
inmutables (nombre `^[A-Za-z0-9_]{2,32}$`, PNG/WebP/GIF de hasta 5 MiB). Cualquier miembro actual
lo lee; las subidas y los borrados requieren al owner, `administrator` o el nuevo
grant `manage_emojis`. `custom_emojis_router.py` valida el nombre multipart y
la imagen completamente decodificada antes de que el servicio bloquee el servidor. Las subidas reutilizan la
secuencia de medios de la configuración: una verificación previa dentro de la barrera (autoridad, después
capacidad, después nombre), rollback, subida inmutable y una verificación final dentro de la barrera antes del insert. Por lo tanto,
los rechazos comunes nunca suben un archivo; una carrera perdida puede dejar huérfano un objeto
inmutable, que no se compensa.

El borrado elimina solo la fila del catálogo. Communications mantiene sin cambios los tokens de mensaje
`<:name:id>` y las reacciones guardadas; su llamada `POST /internal/v1/custom-emoji-decisions`
rechaza solo las reacciones personalizadas nuevas. Ver el
[contrato de emojis personalizados](contracts/custom-emojis-v1.md).
