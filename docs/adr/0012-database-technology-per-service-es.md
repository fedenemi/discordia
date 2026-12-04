> Traducción al español de [`0012-database-technology-per-service.md`](0012-database-technology-per-service.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0012: Tecnología de base de datos por servicio

- Estado: aceptada
- Fecha: 2026-12-04
- Registrada a posteriori: las bases de datos de abajo se eligieron y construyeron antes de que
  existiera este registro. Documenta la elección tal como la implementa el código fuente y los motivos
  que respaldan los repositorios. No describe una discusión mantenida en ese momento.

## Contexto

La materia exige bases de datos independientes por servicio y al menos dos tecnologías
de base de datos, una relacional (SQL) y una no relacional (NoSQL), con la elección por
servicio justificada en la documentación. Recomienda PostgreSQL y MongoDB.

El [ADR 0001](0001-consolidate-service-boundaries-es.md) fijó cuatro servicios de negocio y
ya nombraba la división: Users sobre PostgreSQL y Communications sobre MongoDB. El
[contrato global de persistencia](../persistence/global-contract.md) indica el resultado para
los cuatro servicios pero no da motivos. Este registro los aporta.

Las reglas que sigue cada base de datos están en ese contrato: nada de consultas ni
claves foráneas entre bases de datos, una operación de negocio local por transacción, nada de
transacciones distribuidas, y publicación durable para los efectos asincrónicos requeridos
([ADR 0013](0013-cross-service-consistency-es.md)).

## Decisión

| Servicio | Tecnología | Acceso y migraciones | Imagen del Compose local |
| --- | --- | --- | --- |
| Users | PostgreSQL | SQLAlchemy con asyncpg; Alembic | `postgres:17.9-bookworm` |
| Servers | PostgreSQL | SQLAlchemy con asyncpg; Alembic | `postgres:17.9-bookworm` |
| Notifications | PostgreSQL | Spring Data JPA; Flyway | `postgres:18.6-bookworm` |
| Communications | MongoDB (replica set) | PyMongo asincrónico; su propio runner de migraciones versionadas | `mongo:8.0.29-noble` |

Cada servicio tiene su propia instancia de base de datos y sus propias identidades de administrador, de migración y
de runtime ([roles de base de datos](../database-roles.md)). Las imágenes son las que
fija `compose.yaml`; dónde aloja producción cada base de datos es una decisión de deploy y
no forma parte de este registro.

### Por qué PostgreSQL para Users, Servers y Notifications

Los datos de estos tres servicios son un conjunto de entidades relacionadas cuyas invariantes
aplica la propia base de datos. Cada punto de abajo indica dónde se apoya el código fuente en eso.

- **Users.** Las cuentas, los perfiles, las sesiones, los tokens de reseteo y las acciones de auditoría se
  referencian entre sí con claves foráneas restrictivas, y el email normalizado es único
  ([persistencia de Users](../persistence/users.md)). Las operaciones de seguridad se serializan sobre una
  fila de cuenta bloqueada (`SELECT … FOR UPDATE` en los repositorios de `identity`), así que
  los cambios concurrentes sobre una cuenta se aplican de a uno. La fila de `identity_outbox`
  se escribe en la misma transacción que el cambio que anuncia, y un trigger
  `AFTER INSERT` con `pg_notify` despierta a los publishers al hacer commit
  (`discordia-users/app/db/outbox_wake.py`).
- **Servers.** La autorización es un join entre membresías, roles, permisos de roles,
  asignaciones de roles y overrides por canal, que se mantiene consistente mediante claves
  compuestas del mismo servidor y claves foráneas ([persistencia de Servers](../persistence/servers.md)).
  Las restricciones de unicidad sobre los identificadores de solicitud hacen que la creación, los bans y los silenciamientos sean idempotentes
  (`discordia-servers/app/modules/community/models.py`). `access_version` avanza
  mediante un `UPDATE … RETURNING` atómico sobre la fila del servidor y `live_seq` se asigna
  mientras esa fila está bloqueada, así que ambos crecen en orden de commit. Las filas del outbox se toman
  con `FOR UPDATE SKIP LOCKED`
  (`discordia-servers/app/modules/community/community_events.py`), y las lecturas de métricas
  usan una transacción de solo lectura con repeatable read
  (`discordia-servers/app/db/transactions.py`).
- **Notifications.** El progreso de lectura está acotado por claves foráneas compuestas a una
  encarnación de membresía, el progreso solo avanza mediante actualizaciones condicionales,
  y los escritores que no deben competir toman advisory locks con alcance de transacción
  (`pg_advisory_xact_lock` en los stores de `persistence`). Los workers de reintentos toman las
  filas vencidas con `FOR UPDATE SKIP LOCKED`, y el tiempo de PostgreSQL decide la expiración y el ownership
  de los leases entre instancias
  ([README de Notifications](../../../discordia-notifications/README-es.md)).

Los tres además necesitan el outbox transaccional del ADR 0013, que exige que la escritura
de negocio y la fila del outbox se commiteen atómicamente en una única base de datos.

### Por qué MongoDB para Communications

Communications es el servicio cuyos datos durables dependen menos de la integridad
relacional, así que es el que lleva la tecnología NoSQL requerida.

- **Sus referencias son externas.** Los identificadores de servidores y canales pertenecen a Servers
  y los identificadores de autores a Users, así que no se podría declarar ninguna clave foránea para ellos en ninguna
  base de datos ([persistencia de Communications](../persistence/communications.md)). Los pocos
  acuerdos locales (un mensaje pertenece al stream de su canal y al stream de su servidor) se
  aplican dentro de transacciones.
- **Las lecturas son por una clave y un rango.** El historial del canal, el replay después de la reconexión y
  la purga leen todos `messages` por `(channel_id, sequence)`; el historial privado se lee por
  conversación y secuencia. La deduplicación es un índice único sobre
  `(author_id, client_message_id)`. Nada de esto necesita un join.
- **Los documentos cambiaron de forma de manera aditiva.** Las ediciones, los borrados y las revisiones agregaron
  campos opcionales (`edited_at`, `deleted_at`, `revision`); los documentos escritos antes de
  esas migraciones se leen con esos campos ausentes
  ([arquitectura de Communications](../../../discordia-communications/docs/architecture-es.md)).
  Los validadores de JSON Schema y los índices igual se versionan y se aplican mediante
  `discordia-communications/app/db/migrations`.
- **Los datos que vencen usan índices TTL.** Los registros de outbox publicados, los leases de presencia y
  las llamadas privadas terminadas se eliminan con índices TTL en lugar de workers de limpieza. El TTL es
  solo limpieza; nunca es la decisión de autorización ni de expiración.
- **Igual provee la transacción que necesita el camino de envío.** Un mensaje, el contador
  de secuencia de su canal y su registro de outbox se commitean en una transacción multidocumento
  con write concern de mayoría. Por eso la base de datos corre como replica set incluso
  localmente.

## Alternativas descartadas

Estas son las opciones técnicamente comparables y el motivo por el que cada una no es la elegida,
fundado en las restricciones de arriba. No son el registro de opciones evaluadas en una
fecha pasada.

- **PostgreSQL para los cuatro servicios.** Técnicamente suficiente: el historial de mensajes y un
  contador por canal entran en una tabla relacional. Deja al proyecto sin la
  tecnología NoSQL que exige la materia.
- **MongoDB para Users, Servers o Notifications en lugar de Communications.** Cada uno de
  esos servicios depende de claves foráneas, unicidad compuesta, locks de fila o advisory locks
  y de las tomas con `SKIP LOCKED` enumeradas arriba. En MongoDB esas garantías tendrían que
  reconstruirse en el código de la aplicación dentro de transacciones, justo en los servicios donde una invariante
  rota significa una autorización incorrecta o una revocación de sesión perdida.
- **MongoDB para los cuatro servicios.** Deja al proyecto sin la tecnología SQL requerida
  y tiene el costo de la opción anterior tres veces.
- **Un almacén clave-valor como Redis como almacén de Communications.** El historial del canal
  necesita lecturas por rango durables y ordenadas, unicidad secundaria para la deduplicación de envíos y
  una escritura atómica del mensaje, el contador y el registro de outbox. Redis además sería una
  dependencia que el proyecto no corre por ningún otro motivo:
  el [ADR 0005](0005-local-multi-instance-channel-messaging-es.md) ya declina agregarlo
  para el fan-out.
- **Un almacén de columnas anchas como Cassandra como almacén de Communications.** Un historial
  de solo agregado particionado por canal encaja en ese modelo. No ofrece la
  transacción snapshot multidocumento que usa el camino de envío, no es una de las dos
  bases de datos que recomienda la materia, y agregaría un cluster para operar en un
  proyecto que el [flujo de trabajo de agentes](../agent-workflow.md) mantiene a escala de aprendizaje.

## Consecuencias

- El proyecto corre dos tecnologías de base de datos con dos mecanismos de migración más un
  runner de migraciones de MongoDB escrito a mano, y los desarrolladores de Communications no pueden apoyarse en
  claves foráneas: la coherencia entre colecciones es responsabilidad de la aplicación.
- Las transacciones de MongoDB requieren un replica set. El Compose local corre un replica set
  autenticado de un solo nodo con un key file generado; habilita las transacciones, no
  la alta disponibilidad ([infraestructura de persistencia](../persistence/infrastructure.md)).
- El driver puede volver a ejecutar los callbacks de transacción en Communications después de un conflicto
  de escritura, así que no deben producir efectos secundarios externos; la publicación ocurre desde
  el outbox después del commit.
- Ningún servicio puede hacer join con los datos de otro servicio. Las lecturas entre servicios son decisiones
  HTTP explícitas ([ADR 0014](0014-synchronous-internal-calls-es.md)) o proyecciones alimentadas por eventos,
  como las tablas de actividad de canales y de membresía de Notifications.
- Pasar más adelante un servicio a la otra tecnología implica reescribir sus repositorios y
  migraciones; ninguna abstracción compartida les oculta la base de datos.
