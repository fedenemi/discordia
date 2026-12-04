> Traducción al español de [`0006-role-access-versioning.md`](0006-role-access-versioning.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# Contrato de versionado e invalidación del acceso por roles

Estado: contrato aceptado, propiedad de Servers, para el versionado del acceso por
roles. DIS-216 implementa la publicación de eventos de permisos para los
silenciamientos de miembros; DIS-178 implementa el productor de reemplazo de
permisos de rol; y DIS-190 persiste las intenciones de eliminación de roles junto
con las actualizaciones de estado y de versión de acceso. El publisher existente
mapea y selecciona este tipo de evento y llama al transporte configurado cuando
arranca el worker de RabbitMQ. Los tests focalizados del publisher usan un mock y
no demuestran la entrega en RabbitMQ. DIS-277 agrega snapshots de solo lectura de
miembros y asignaciones; no cambia los acuses de las mutaciones ni los payloads de
eventos, ni agrega un consumer. DIS-210 agrega la aceptación de transferencias de
propiedad como otro productor con alcance de servidor, con el mismo payload de
invalidación de cuatro campos. No hay ningún consumer de cambios de permisos
implementado.

La ruta de eliminación y su flujo de persistencia que empieza por el servidor se
describen en la
[arquitectura de administración de roles](../architecture.md#role-administration)
y en el [contrato de administración de roles](0007-role-administration-contract-es.md).

## Contexto y comportamiento actual

Servers es dueño de la membresía actual, las asignaciones de roles, las concesiones
de permisos y las decisiones de acceso a canales. `Server.access_version` es un
contador positivo de alcance de servidor que ya comparten los flujos sensibles al
acceso. Las filas de roles también tienen una `version` optimista; esa versión
protege las ediciones y la eliminación de roles y no es una versión de acceso del
miembro ni un reemplazo del contador del servidor.

Las consultas de acceso actuales usan la unión de los permisos de la allowlist en
los roles explícitos asignados a la membresía actual. La ausencia de concesiones
significa que no hay concesión; el modelo no tiene filas de denegación ni overrides
de canal, y las consultas de acceso no sintetizan una concesión implícita del rol
base. La membresía del owner actual y una concesión actual de `administrator`
saltean las concesiones específicas de cada permiso. No saltean la membresía
actual, el alcance del servidor, las restricciones por tipo de canal ni la
suspensión. Para los miembros comunes, las decisiones de enviar, conectarse a voz
y moderar mensajes requieren `view_channels` más la concesión pedida; esas
concesiones pueden venir de roles distintos. La moderación de mensajes no requiere
`send_messages`.

Una asignación de rol está atada a un ID de membresía, que identifica una
encarnación de la membresía. Salir y volver a unirse crea un ID nuevo y no
restaura las asignaciones de roles anteriores. Los proveedores internos de canal
único y de páginas de visibilidad devuelven el ID de membresía actual y el
`access_version` del servidor junto con el resultado de la consulta. Son
snapshots, no leases de permisos; las solicitudes posteriores leen el estado
actual. La suspensión filtra las decisiones de acceso y conserva las membresías y
el estado de roles del servidor.

El esquema del outbox admite `servers.permissions_changed.v1`. DIS-216 habilitó
al publisher existente para seleccionar este tipo y canonicalizar su timestamp
`changed_at` para los eventos de silenciamiento de miembros. DIS-178 reutiliza ese
publisher para el reemplazo de permisos de rol, y DIS-190 guarda la misma
intención de evento para la eliminación de roles commiteada. El publisher mapea el
timestamp del evento y selecciona las filas que corresponde enviar cuando el
worker de RabbitMQ está configurado y arrancado. Una fila de cambio de permisos
pendiente puede significar que el worker no está configurado o arrancado, que el
broker no existe o no está disponible, o que quedan pendientes un reintento, el
ruteo, la confirmación o el avance en la base de datos; no significa que al tipo
de evento le falte un mapeo de timestamp o una entrada en el selector.
Notifications y Communications no obtienen un consumer de cambios de permisos a
partir de este trabajo.

## Decisión

Para DIS-178 (reemplazo de permisos), DIS-182 (otorgamiento o quita de roles),
DIS-190 (eliminación permitida de roles), DIS-64 (reordenamiento de la jerarquía
de roles) y DIS-210 (transferencia de propiedad aceptada),
avanzar el `Server.access_version` compartido una vez por cada mutación real,
commiteada y que afecte el acceso, y persistir exactamente una fila
`servers.permissions_changed.v1` en el outbox dentro de la misma transacción.
El contador es una barrera conservadora de invalidación de alcance de servidor.
Ordena el estado de autorización; no afirma que haya cambiado el conjunto de
permisos efectivos de cada miembro.
El productor de reemplazo de permisos de DIS-178, los productores de asignación y
quita de DIS-182 y el productor de eliminación permitida de roles no
predeterminados de DIS-190 están implementados en esta integración. Los consumers
de cambios de permisos siguen sin implementarse.

### Matriz de mutación a versión

| Mutación | Cambio real | `access_version` | Intención en el outbox |
| --- | --- | --- | --- |
| Reemplazar los permisos de un rol (DIS-178) | El conjunto de permisos guardado difiere del conjunto deseado validado; la igualdad de conjuntos ignora el orden de entrada. | Avanza una vez. | Exactamente una fila. |
| Repetir un conjunto de permisos idéntico | Los conjuntos matemáticos guardado y deseado son iguales. | Sin cambios. | Ninguna. |
| Otorgar un rol (DIS-182) | Insertar un par encarnación de membresía/rol del mismo servidor que antes no existía. | Avanza una vez. | Exactamente una fila. |
| Otorgar un rol ya asignado | El par existe después de las verificaciones bajo lock. | Sin cambios. | Ninguna. |
| Quitar un rol (DIS-182) | Borrar una asignación existente del mismo servidor. | Avanza una vez. | Exactamente una fila. |
| Quitar una asignación ausente | El par no existe después de las verificaciones bajo lock. | Sin cambios. | Ninguna. |
| Eliminar un rol no predeterminado permitido (DIS-190) | El rol existe y pasa las verificaciones de autorización y de rol predeterminado de ese issue; se quitan juntos sus asignaciones, sus filas de permisos y el rol. | Avanza una vez para toda la eliminación, sin importar cuántas asignaciones o filas de permisos se quiten. | Exactamente una fila. |
| Repetir una eliminación | No queda ningún rol; DIS-190 es dueño del resultado de recurso ausente. | Sin cambios. | Ninguna. |
| Reordenar la jerarquía positiva de roles (DIS-64) | Un rol cambia de posición relativa y cada rol cruzado recibe el slot persistido correspondiente. | Avanza una vez para todo el movimiento. | Exactamente una fila. |
| Repetir un orden relativo ya cumplido | El destino ya está inmediatamente antes de la referencia, o ya es el último para una referencia nula, después de todas las verificaciones actuales. | Sin cambios. | Ninguna. |
| Aceptar una transferencia de propiedad (DIS-210) | La membresía destino actual exacta acepta una propuesta pendiente válida. Cambiar el puntero de owner y reducir al owner saliente a la asignación del rol base en una sola transacción. | Avanza una vez. | Exactamente una fila. |
| Rechazar, cancelar o repetir una transferencia de propiedad | La propuesta llega a un estado terminal que no transfiere la propiedad, o el cliente repite su decisión terminal ya aplicada. | Sin cambios. | Ninguna. |
| Comando rechazado o revertido | Fallan las verificaciones de autorización, validación, alcance de servidor, rol predeterminado protegido, concurrencia o transacción antes del commit. | Sin cambios. | Ninguna. |

El reemplazo de permisos o la eliminación del rol es un cambio real incluso para
un rol sin asignar. Agregar o quitar una asignación es un cambio real incluso
cuando el rol está vacío o sus concesiones son redundantes con otro rol. Estos
casos permiten deliberadamente una invalidación extra inofensiva en lugar de
exigir una comparación de permisos efectivos o un fan-out miembro por miembro. Por
lo tanto, la eliminación de un rol con varias asignaciones produce un incremento
del contador y un evento, no uno por cada asignación quitada.

Cambiar el rol predeterminado seleccionado sigue siendo una política para futuras
uniones bajo DIS-186. No reescribe las asignaciones actuales ni emite un evento
sintético de cambio de permisos. Una unión posterior sigue asignando el rol
predeterminado seleccionado como parte de la transacción de unión de
`servers.membership_changed.v1` bajo DIS-127; esa asignación de arranque no
produce una fila adicional de cambio de permisos. DIS-245 y los issues de mutación
son dueños de la política de administración de roles, las formas de solicitud y
respuesta, los códigos de estado, las precondiciones optimistas, la jerarquía, la
autodegradación y el comportamiento de `Role.version`.

### Contrato de transmisión y alcance

Para el reemplazo de permisos de rol, el publisher existente emite este envelope
con el tipo de evento `servers.permissions_changed.v1`:

```json
{
  "id": "00000000-0000-0000-0000-000000000011",
  "type": "servers.permissions_changed.v1",
  "occurred_at": "2026-10-06T06:00:00Z",
  "payload": {
    "server_id": "00000000-0000-0000-0000-000000000001",
    "access_version": 12,
    "actor_id": "00000000-0000-0000-0000-000000000007",
    "changed_at": "2026-10-06T06:00:00Z"
  }
}
```

Tipos de campo requeridos y validación:

| Campo | Valor requerido |
| --- | --- |
| `id` | String UUID canónico; `CommunityOutbox.id` estable. |
| `type` | String exacto `servers.permissions_changed.v1`. |
| `occurred_at` | Timestamp UTC ISO-8601 con una `Z` final; se mapea desde el `created_at` de la fila del outbox. |
| `payload.server_id` | String UUID canónico igual al `server_id` del outbox. |
| `payload.access_version` | Entero JSON positivo en el rango de 64 bits con signo; igual a la columna del outbox y al `Server.access_version` commiteado. Los booleanos, los strings y los valores fraccionarios son inválidos. |
| `payload.actor_id` | String UUID canónico del actor autenticado que commiteó la mutación. |
| `payload.changed_at` | Timestamp UTC ISO-8601 con una `Z` final, que registra el instante de auditoría de la mutación. |

Estos cuatro campos son el payload completo que persiste el reemplazo de roles.
Los productores de silenciamiento de miembros usan el mismo tipo de evento y
conservan sus campos adicionales de destinatario, permiso, restricción y
vencimiento opcional, como se describe en
[ADR 0014](0014-temporary-member-mutes-es.md). Esos campos no se copian a una fila
de reemplazo de roles.

Un consumer que implemente este contrato de invalidación de roles debe rechazar
campos requeridos faltantes, claves JSON duplicadas, tokens JSON sobrantes al
final, tipos de campo incorrectos, UUID o timestamps inválidos, y un tipo en el
cuerpo que no coincida con la routing key del broker. Puede ignorar campos
desconocidos agregados dentro de v1, en forma coherente con los contratos de
eventos existentes. Las verificaciones de timestamp e ID se aplican a los valores
parseados, no solo a la sintaxis JSON.

Los eventos de eliminación de roles y de transferencia de propiedad aceptada
contienen exactamente los cuatro campos de payload anteriores. El actor de la
transferencia de propiedad es el destinatario autenticado que aceptó la
propuesta; el payload no identifica a ninguno de los participantes de la
transferencia ni describe la limpieza de roles. Los receptores deben volver a
consultar a Servers para conocer el owner actual y el estado de acceso. El
productor de silenciamiento de miembros agrega campos separados con alcance de
miembro bajo [ADR 0014](0014-temporary-member-mutes-es.md); su campo
`effective_until` es opcional, se normaliza a UTC cuando está presente, y un null
explícito sigue siendo null. Ese campo específico del silenciamiento no forma
parte del payload de eliminación de roles ni de transferencia de propiedad.

El envelope se mapea a la fila existente de `CommunityOutbox`: `id` es el ID
estable de la fila, `type` es `event_type`, `occurred_at` es `created_at`, y los
campos `server_id` y `access_version` del payload coinciden con las columnas de la
fila y con el contador del servidor commiteado. El payload de la fila guarda el
actor y el instante de auditoría de la mutación. El evento usa
`servers.permissions_changed.v1` como routing key en el topic exchange
configurado existente (por defecto, en local, `discordia.events`). El publisher
existente envía mensajes persistentes con confirmaciones del broker y ruteo
obligatorio (mandatory). Mantené sin cambios el ID del evento y los datos
persistidos entre reintentos.

Para el reemplazo de permisos de rol, el alcance afectado es el servidor
completo. El payload del rol es una señal de invalidación; no contiene un snapshot
de permisos efectivos, una lista de destinatarios, una enumeración de roles o
miembros, estado de presencia de membresía, capacidades del cliente ni un
resultado de acceso por miembro. Un receptor debe invalidar y revalidar la
autoridad a través de Servers. No puede inferir solo a partir de este payload que
un usuario en particular ganó o perdió acceso, ni que alguien se unió o se fue. Un
alcance de invalidación más acotado requiere un contrato acordado por separado.

Se eligió la barrera de alcance de servidor en lugar de calcular los permisos
efectivos antes y después o de publicar listas de miembros afectados. El acceso
efectivo puede combinar roles superpuestos y el salteo de owner o administrador,
así que un resultado por miembro requeriría enumerar miembros y calcular sus
permisos efectivos. La salida de invalidación de roles es un evento con alcance de
servidor por cada reemplazo real, con metadatos requeridos fijos y sin lista de
miembros; su payload requerido y la cantidad de eventos no crecen con la
membresía del servidor. Esto no acota todo el trabajo de la
mutación:
la eliminación permitida de un rol sigue procesando cada asignación y fila de
permisos de ese rol en la misma transacción, así que su trabajo y el tiempo
durante el que retiene el lock del servidor pueden crecer con la cantidad de
asignaciones afectadas. El compromiso sigue siendo una invalidación extra
inofensiva y ninguna afirmación de que haya cambiado el acceso efectivo de cada
miembro.

### Transacciones, concurrencia y publicación

Las mutaciones de roles usan el orden de locks compartido: primero se toma el lock
de la fila `Server`, después el del objetivo con alcance y el de cualquier fila
hija que requiera lock explícito, en orden estable de ID. Mientras se mantiene esa
barrera, se vuelven a verificar la autoridad del actor, la identidad de la
encarnación de membresía y del rol en el mismo servidor, el estado de no-op y los
conflictos optimistas aplicables. DIS-178 commitea juntas las concesiones de
reemplazo, la revisión del rol, el contador del servidor y una fila de cambio de
permisos en el outbox.
DIS-190 usa borrados basados en conjuntos para las asignaciones y concesiones
antes de borrar la fila del rol, y después commitea un incremento de la versión
del servidor y una intención de evento para toda la eliminación. Los escritores de
asignaciones, de selección del predeterminado y de uniones deben usar la misma
barrera. Un rollback no deja commiteados cambios de roles, avance de versión ni
intención de evento. Una mutación HTTP exitosa significa que la transacción de
Servers se commiteó; no significa que el evento se haya publicado o consumido.

Reutilizar `Server`, `RolePermission`, `MembershipRole`, `CommunityOutbox`, la
sesión con alcance de operación y los límites existentes de outbox y transporte.
No agregar un servicio de diff de permisos, un punto de inyección, un framework de
eventos genérico ni un nuevo módulo de persistencia para estas mutaciones.

La publicación es al menos una vez después del commit. Una caída del broker deja
pendiente la intención en el outbox. La confirmación del broker puede ocurrir
antes del commit en la base de datos que marca la fila como publicada, así que una
caída del proceso puede volver a publicar el mismo ID de evento estable.
`SKIP LOCKED` y los reintentos no garantizan orden de entrega por servidor,
versiones contiguas, efectos exactamente una vez ni que el procesamiento
downstream haya terminado.
El publisher existente selecciona las filas `permissions_changed` y mapea
`changed_at`; los tests focalizados cubren la construcción de payloads de
silenciamiento y de rol, los timestamps canónicos y el contenido estable entre
reintentos. El test del publisher usa un mock, así que no demuestra que RabbitMQ
haya recibido el evento. La allowlist del esquema por sí sola no habilitaba la
entrega. Los bindings de consumer requeridos
deben existir antes de depender de la publicación obligatoria (mandatory).

### Snapshots de lectura y continuación

DIS-277 expone la misma revisión del servidor a través de
`GET /api/v1/servers/{server_id}/members` y
`GET /api/v1/servers/{server_id}/members/{membership_id}/roles`. Estas rutas
no mutan asignaciones ni crean estado de versión o de outbox. Cada solicitud usa
una transacción PostgreSQL `REPEATABLE READ READ ONLY` con alcance de operación.
`SET TRANSACTION` configura el aislamiento y el modo de solo lectura antes de
cualquier consulta de datos. PostgreSQL establece el snapshot de repeatable read
en la primera sentencia que no es de control de transacción, que acá es la
consulta de datos del actor; a partir de ahí, la membresía y la autoridad del
actor, la resolución del objetivo y del cursor, la identidad, la revisión, las
asignaciones, la propiedad, la unión de concesiones y el estado de las filas de
silenciamiento comparten ese snapshot. El servicio hace rollback y libera esa
transacción ante éxito, error o cancelación; no toma la barrera de mutación de
roles ni cambia el aislamiento de todo el engine. La
[arquitectura de administración de roles](../architecture.md#current-member-and-role-reads)
registra la consulta de páginas y los límites de los índices existentes.

Las nuevas respuestas de lectura y sus cursores serializan `access_version` como
un string decimal canónico de `"1"` a `"9223372036854775807"`. Las revisiones del
cursor rechazan cero, signos, ceros a la izquierda, espacios en blanco, fracciones
y desbordamiento.
Los acuses de asignación y los payloads de eventos existentes conservan su
representación JSON numérica actual; la `version` del objeto rol también sigue
siendo numérica y sigue representando la revisión de la fila del rol. Una revisión
de lectura es un marcador de compatibilidad del snapshot, no una precondición de
mutación ni un lease de autorización independiente del tiempo.

El cursor opaco y acotado registra el tipo de endpoint, el servidor, la
encarnación de membresía del actor, el string de la revisión observada y el ancla
de la página; los cursores de miembro seleccionado también fijan el ID de la
membresía seleccionada. Es una posición, no una credencial de autorización ni un
token firmado. Cada continuación primero verifica la membresía actual del actor en
un servidor activo y su autoridad actual para leer roles.
Después resuelve la membresía seleccionada cuando corresponde, verifica el alcance
y la revisión del cursor y resuelve el ancla solo dentro de ese alcance. Una
discrepancia de revisión dentro del alcance devuelve
`409 {"detail":"Member read version conflict"}`; descartá los IDs de asignaciones
acumulados y reiniciá desde la página uno. Un cursor malformado o ajeno, o un
ancla faltante dentro del alcance, devuelve
`422 {"detail":"Invalid member read cursor"}`. Una membresía seleccionada faltante
o que se fue devuelve el 404 de miembro que no revela información, después de la
autorización del actor.

El descubrimiento de miembros es una enumeración keyset actual, no un snapshot
del roster que se mantiene entre solicitudes. Ningún lock del roster sobrevive
entre páginas; las verificaciones de versión de acceso detectan los cambios
versionados, y un ancla que desapareció obliga a reiniciar. Los IDs de roles de un
miembro seleccionado son una página parcial de UUID en orden ascendente. Los
consumers tienen el conjunto completo de asignaciones solo después de recibir
todas las páginas compatibles hasta `next_cursor: null`; la página final no
incluye los IDs anteriores. En cambio, la presentación de permisos es la unión
completa actual de concesiones en cada página y no depende del límite de IDs de
roles.

El vencimiento de un silenciamiento depende del tiempo incluso dentro de un
snapshot de filas de repeatable read.
Servers captura un único instante de reloj de pared de PostgreSQL y lo usa para la
prueba exclusiva de vencimiento y para `evaluated_at`. Cuando un silenciamiento
vence naturalmente, la habilitación para `send_messages` y `speak` puede cambiar
mientras `Server.access_version` sigue igual. Un cliente usa la última
presentación exitosa y no debe tratar una revisión coincidente como un lease de
permisos.
La [secuencia de lectura y refresco de miembros](../architecture.md#member-read-and-refresh-flow)
muestra la lectura nueva y separada después de una mutación de asignación
commiteada. Un refresco fallido o cancelado no deshace ese commit y no autoriza un
reintento automático de la mutación.

### Invalidación futura y orden de membresía

Un futuro consumer de invalidación conserva la versión de invalidación de permisos
más alta por servidor y aplica la invalidación antes de registrar o confirmar
(ack) un evento:

- Un ID exactamente duplicado con contenido idéntico es inofensivo.
- Una versión menor está desactualizada y no debe restaurar un estado anterior.
- Una invalidación equivalente con la misma versión es inofensiva. Reutilizar un
  ID con contenido distinto o reutilizar una versión para contenido en conflicto
  es una falla permanente del contrato, no una concesión.
- Una versión mayor invalida el alcance completo del servidor. Se permiten huecos;
  los receptores no necesitan deltas para las versiones salteadas.
- El versionado no puede reparar una entrega perdida. Cada nueva decisión de
  acceso sigue requiriendo una verificación autoritativa nueva a través de
  Servers.

La proyección de membresía mantiene su orden separado por servidor/usuario y su
encarnación de membresía. Una versión mayor de permisos, suspensión o eliminación
nunca debe suprimir un evento de membresía demorado solo porque su versión de
alcance de servidor es menor. Por ejemplo, si a `servers.membership_changed.v1`
con miembro presente versión 11 le sigue la invalidación de permisos versión 12,
pero la versión 12 llega primero, el consumer de permisos invalida el estado del
servidor y la proyección de membresía todavía puede aplicar la versión 11 para
establecer la encarnación aún vigente de ese miembro. No debe bajar la marca
máxima (high-water mark) de versión 12 del consumer de permisos. La invalidación
de permisos no es `present=false`: no cambia el ID de membresía ni sobrescribe la
última versión de evento de membresía.

Este contrato no introduce ningún receptor durable de permisos, mecanismo de
recuperación, dead-letter queue ni nueva cola del broker.

### Compatibilidad de consumers y límites

Las llamadas existentes de Notifications que consultan en el momento el canal
único y la visibilidad de texto siguen aplicando el acceso actual de Servers para
las nuevas solicitudes. Su adaptador de páginas requiere un único ID de membresía
y `access_version` a lo largo de una consulta de visibilidad; un cambio de versión
entre páginas hace fallar la consulta en lugar de combinar snapshots mezclados. Un
rol que quita `view_channels` no quita por sí mismo la membresía activa ni el
historial de lectura: los canales inaccesibles se filtran mediante la decisión de
visibilidad nueva.

Notifications actualmente consume `servers.membership_changed.v1`, no
`servers.permissions_changed.v1`. Hace falta trabajo de consumer separado si el
producto espera que los cambios de roles refresquen proactivamente el estado de no
leídos en vivo sin esperar una nueva solicitud de snapshot. Ese trabajo debe
definir el listener de permisos, la política de proyección e invalidación, el
orden y la durabilidad, la publicación de no leídos en vivo, la topología del
broker y los tests. DIS-155 no provee esta capacidad. Este contrato no crea ni
refina ese trabajo de seguimiento.

Communications puede seguir haciendo solicitudes de acceso nuevas. La
invalidación proactiva de una sesión ya abierta por cambios de roles requiere
trabajo de consumer con alcance separado; este contrato no promete el desalojo
inmediato de la sesión ni el refresco del cliente. Una solicitud en curso puede
reflejar un snapshot commiteado anteriormente. No se introduce ningún lease de
permisos atómico entre servicios. Los consumers de App de las nuevas rutas de
lectura conservan los strings de revisión o usan enteros sin pérdida, nunca
`Number` de JavaScript; un acuse numérico existente de una mutación debe
parsearse sin pérdida, o rechazarse si no es seguro, antes de compararlo con una
revisión de lectura. Este
issue no cambia ningún parser de App.

## Ejemplos del contrato y verificaciones focalizadas

Los ejemplos de este ADR son fixtures ilustrativos, no validación ejecutable.
Las verificaciones focalizadas respaldan el comportamiento actual de acceso y
persistencia, el reemplazo de roles de DIS-178 y la eliminación de roles de
DIS-190. Sus links identifican las fuentes de cobertura escritas; no afirman que
la validación haya pasado. Ninguna verificación de acá prueba la entrega de
eventos de permisos a RabbitMQ ni el procesamiento de consumers downstream.

| Caso | Evidencia existente | Evidencia de seguimiento requerida |
| --- | --- | --- |
| Decisiones actuales de owner/admin, concesiones explícitas, acceso entre servidores y denegado, unión de concesiones de roles, visibilidad de canales, pérdida de membresía, lecturas de la versión actual, moderación sin envío y restricciones por tipo de canal | [Tests del proveedor interno de acceso](../../tests/integration/test_internal_access_provider.py). | Este ADR no afirma ningún comportamiento nuevo. |
| Referencias del mismo servidor, eliminación restringida de roles, versiones positivas, persistencia con alcance e invariantes de rollback | [Tests del esquema de comunidad](../../tests/integration/test_community_schema.py) y [tests de modelos](../../tests/test_models.py). | Son evidencia de esquema/modelo, no evidencia de mutación de roles ni de atomicidad del outbox. |
| Mapeo del payload del publisher de eventos de permisos y reintento estable | Los [tests de eventos de comunidad](../../tests/modules/community/test_community_events.py) cubren el ID de evento estable, el envelope, el payload de rol, la normalización de timestamps UTC, el vencimiento de silenciamientos y el contenido de los reintentos usando un publisher con mock. | Esto prueba solo la construcción del payload y la llamada al publisher con mock; no se conecta a RabbitMQ ni ejercita un consumer. |
| Reemplazo de permisos, incluidos no-op, entrada desactualizada, rollback y ediciones de roles sin asignar o con concesiones redundantes | [Tests de integración del reemplazo de roles](../../tests/integration/test_role_permissions.py) y [tests de concurrencia del reemplazo de roles](../../tests/integration/test_role_permission_concurrency.py). | Estas fuentes cubren no-ops verificados, conflictos por desactualización antes del no-op, rollback, actualizaciones con barrera de servidor y una versión/evento por cada edición real; no establecen que la validación haya pasado. |
| Eliminación de roles, incluidos objetivos ausentes, limpieza y solicitudes repetidas | [Tests del servicio de eliminación de roles](../../tests/modules/community/test_role_deletion_service.py), [tests de integración de eliminación de roles](../../tests/integration/test_role_deletion.py), [tests de concurrencia de eliminación de roles](../../tests/integration/test_role_deletion_concurrency.py) y el [runner del contrato de roles de Gateway](../../scripts/assert-role-catalog-contract.sh) con su [sonda](../../scripts/support/role-catalog-probe.py). | DIS-190 cubre resultados con alcance, limpieza explícita de hijos y un incremento de versión de acceso y un evento para la eliminación commiteada. Repetir una solicitud autorizada devuelve el resultado de rol ausente sin otro incremento ni intención. |
| Eliminar varias asignaciones y concesiones avanza una vez y guarda un evento de versión 13 | Los [tests de integración de eliminación de roles](../../tests/integration/test_role_deletion.py) y los [tests de concurrencia de eliminación de roles](../../tests/integration/test_role_deletion_concurrency.py) cubren la limpieza con alcance y la serialización; el ejemplo exacto sigue siendo ilustrativo. | La aserción de integración verifica las claves del payload de eliminación y el `changed_at` normalizado. La fila guardada no prueba la entrega en el broker. |
| Las mutaciones de roles concurrentes reciben incrementos distintos; el rollback no deja versión ni intención | [Tests de concurrencia del reemplazo de roles](../../tests/integration/test_role_permission_concurrency.py) y [tests de concurrencia de eliminación de roles](../../tests/integration/test_role_deletion_concurrency.py). | Estas fuentes cubren la barrera que empieza por el servidor y el comportamiento transaccional de cada operación; no establecen el orden en los consumers ni que la entrega se haya completado. |
| La asignación del rol predeterminado en una unión sigue dentro de su evento de membresía, sin un evento sintético de permisos | El comportamiento existente de unión/arranque sigue siendo responsabilidad de DIS-127; la selección del rol predeterminado sigue siendo responsabilidad de DIS-186. | El reemplazo de permisos y la eliminación no agregan eventos por unión; la selección del predeterminado cambia la política de futuras uniones y no crea ningún evento de permisos. |
| Entrega duplicada o invertida, versiones menores/mayores, huecos, campos malformados, ID/versión en conflicto, y versión de permisos 12 antes de la versión de membresía 11 | No hay ningún consumer de cambios de permisos implementado. | La entrega en el broker, el parseo en el consumer, el orden y la recuperación siguen siendo trabajo con alcance separado. |

Los tests de integración de DIS-178 y DIS-190 cubren sus productores con alcance,
las transacciones y el comportamiento de la barrera de servidor. Los tests
focalizados de eventos cubren la construcción del envelope canónico y las llamadas
al publisher con mock. Ninguno prueba la entrega en RabbitMQ, y ningún test de
consumer downstream prueba la invalidación de acceso; esas capacidades quedan
fuera de este contrato de servicio.

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro; la decisión anterior no cambia._

**Registrada** marca una opción que este registro o un documento enlazado ya
rechaza; el motivo se toma de ahí. No se agrega acá ninguna opción comparable que
esté fuera del registro.

- **Registrada — calcular los permisos efectivos antes y después, o publicar
  listas de miembros afectados.** El acceso efectivo combina roles superpuestos
  con el salteo de owner y administrador, así que un resultado por miembro implica
  enumerar miembros y calcular los permisos de cada uno. La barrera de alcance de
  servidor mantiene un evento con payload fijo por cada cambio real, a cambio de
  una invalidación extra inofensiva ("Contrato de transmisión y alcance").
- **Registrada — un incremento de versión y un evento por cada asignación quitada
  cuando se elimina un rol.** Una eliminación avanza `access_version` una vez y
  guarda un evento, sin importar cuántas asignaciones o concesiones quite ("Matriz
  de mutación a versión").
- **Registrada — usar `Role.version` como revisión de acceso.** Protege las
  ediciones optimistas y la eliminación de una fila de rol; no es una versión de
  acceso del miembro y no reemplaza el contador del servidor ("Contexto y
  comportamiento actual").
- **Registrada — un servicio de diff de permisos, un punto de inyección, un
  framework de eventos genérico o un nuevo módulo de persistencia.** Las
  mutaciones reutilizan los modelos existentes, la sesión con alcance de
  operación, el outbox y el transporte ("Transacciones, concurrencia y
  publicación").
- **Registrada — un evento sintético de permisos cuando cambia el rol
  predeterminado, o en cada unión.** La selección del predeterminado es una
  política para futuras uniones y no reescribe ninguna asignación actual; una
  unión ya lleva su asignación de arranque dentro de
  `servers.membership_changed.v1`.
- **Registrada — un cursor firmado, o un cursor usado como credencial.** El cursor
  es una posición; cada continuación vuelve a verificar la membresía actual del
  actor y su autoridad de lectura ("Snapshots de lectura y continuación").
- **Registrada — JSON numérico para las revisiones de lectura.** Las respuestas de
  lectura y los cursores usan strings decimales canónicos porque una revisión de
  64 bits con signo no debe pasar por `Number` de JavaScript.
- **Registrada — un lease de permisos entre servicios o un desalojo de sesión
  prometido.** No se introduce ningún lease; cada nueva decisión de acceso
  necesita una verificación autoritativa nueva a través de Servers
  ("Compatibilidad de consumers y límites").

El código fuente cambió desde que se escribió este registro, sin cambiar la
decisión:

- Ahora existen los overrides de roles por canal con reglas de denegación
  ([ADR 0011](0011-channel-role-overrides-es.md), `ChannelRoleOverride` en
  [`models.py`](../../app/modules/community/models.py)). La afirmación de que el
  modelo no tiene filas de denegación ni overrides de canal describe el modelo
  anterior.
- Communications ahora hace binding de `servers.permissions_changed.v1` en la cola
  de revocación de cada instancia (`app/integrations/rabbitmq.py` en
  `discordia-communications`), así que "No hay ningún consumer de cambios de
  permisos implementado" ya no es cierto para Communications. El código principal
  de Notifications todavía no tiene un consumer para este evento.

## Consecuencias

- Cada mutación real, commiteada y que afecta el acceso avanza
  `Server.access_version` una vez y guarda exactamente una intención
  `servers.permissions_changed.v1`; los no-ops verificados y los comandos
  revertidos no cambian ninguna de las dos cosas.
- La barrera de alcance de servidor es conservadora. Las ediciones de roles sin
  asignar o con concesiones redundantes igual invalidan, a cambio de no tener una
  comparación de permisos efectivos ni un fan-out miembro por miembro.
- Una mutación HTTP exitosa solo prueba el commit de Servers. La publicación es al
  menos una vez, puede repetir el mismo ID de evento y no garantiza ni orden por
  servidor, ni versiones contiguas, ni procesamiento downstream completo.
- Las revisiones son marcadores de snapshot, no leases. El vencimiento natural de
  un silenciamiento puede cambiar la habilitación para `send_messages` y `speak`
  con un `access_version` sin cambios, y cada nueva decisión de acceso sigue
  necesitando una verificación nueva a través de Servers.
- El refresco proactivo del estado de no leídos en vivo de Notifications y el
  desalojo inmediato de sesiones ya abiertas necesitan trabajo de consumer con
  alcance separado.
- Los clientes deben conservar las revisiones de lectura como strings o enteros
  sin pérdida, nunca como `Number` de JavaScript.
