> Traducción al español de [`0007-role-administration-contract.md`](0007-role-administration-contract.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# Contrato de datos y administración de roles

Estado: aceptada como el contrato de roles v1 compartido. DIS-174 implementa la
creación de roles y las lecturas del catálogo, DIS-178 implementa el reemplazo de
permisos, DIS-186 implementa la selección del rol por defecto, DIS-182 implementa
la asignación y remoción de roles a miembros; DIS-190 implementa la eliminación de
un rol permitido que no es el por defecto; DIS-194 implementa el listado acotado de
miembros por rol; y DIS-277 implementa lecturas privilegiadas de los miembros
actuales y de un miembro seleccionado. DIS-64 agrega el reordenamiento
autoritativo de la jerarquía y la precedencia.

## Contexto y alcance

Servers es dueño del estado de los roles de la comunidad, de la membresía y de la
autorización. App Web y Mobile son consumidores futuros a través de Gateway. Este
documento es la única referencia, propiedad de Servers, para la representación
común de roles y para las reglas de autoridad, alcance, privacidad, denegación,
conflicto y transacción compartidas por la creación de roles, el reemplazo de
permisos, la asignación a miembros, la selección del rol por defecto, la
eliminación, la enumeración de miembros actuales y las lecturas de roles de un
miembro seleccionado.

La base de datos existente almacena roles, concesiones de permisos explícitas y
asignaciones con alcance de membresía. DIS-174 agrega
`POST /api/v1/servers/{server_id}/roles` para crear un rol y
`GET /api/v1/servers/{server_id}/roles` para leer un catálogo acotado. La creación devuelve
un objeto de rol sin envoltorio con estado `201`; las lecturas del catálogo devuelven estado `200`
con `roles`, `access_version` y `next_cursor`. DIS-186 agrega
`PUT /api/v1/servers/{server_id}/default-role`, que acepta solo un UUID
`role_id` obligatorio y devuelve el mismo objeto de rol de siete campos sin envoltorio con estado
`200`. DIS-178 agrega
`PUT /api/v1/servers/{server_id}/roles/{role_id}/permissions`, que reemplaza
el conjunto completo de concesiones explícitas y devuelve el objeto de rol común con estado
`200`. DIS-182 agrega rutas `PUT` y `DELETE` sin cuerpo
`/api/v1/servers/{server_id}/members/{membership_id}/roles/{role_id}`; ambas
devuelven `200` con el resultado de la asignación y el `access_version` confirmado. DIS-190
agrega `DELETE /api/v1/servers/{server_id}/roles/{role_id}`, que requiere la
última versión observada del rol y devuelve un `204` vacío después del commit. DIS-194
agrega `GET /api/v1/servers/{server_id}/roles/{role_id}/members`, una lectura acotada de
asignaciones explícitas a encarnaciones actuales de membresía. Verifica la membresía
actual y la autoridad de gestión de roles antes de buscar el rol con alcance y el cursor;
la respuesta contiene solo referencias UUID de membresía y de usuario, y el
techo de concesiones de las mutaciones no aplica. DIS-277 agrega
`GET /api/v1/servers/{server_id}/members` y
`GET /api/v1/servers/{server_id}/members/{membership_id}/roles` para lecturas
privilegiadas y acotadas de la membresía actual y de las asignaciones y la
presentación de permisos de un miembro seleccionado. Una fila de rol no otorga
autoridad por sí misma, y la política existente de acceso a canales no implementa esta
política de administración de roles. Consultá los actuales
[modelos de comunidad](../../app/modules/community/models.py),
[repositorio de comunidad](../../app/modules/community/repository.py),
[router de roles](../../app/modules/community/router.py),
[router de lectura de miembros](../../app/modules/community/member_reads_router.py) y
[esquemas públicos](../../app/modules/community/schemas.py).

Este contrato registra la representación común de roles y las reglas de autoridad.
Las implementaciones de DIS-174, DIS-178, DIS-182, DIS-186, DIS-190, DIS-194 y DIS-277
exponen las formas de sus endpoints en OpenAPI:

| Operación | Responsable del endpoint | Estado |
| --- | --- | --- |
| Leer el catálogo de roles | DIS-174 | Implementado: `GET /api/v1/servers/{server_id}/roles` |
| Crear un rol | DIS-174 | Implementado: `POST /api/v1/servers/{server_id}/roles` |
| Reordenar la jerarquía de roles | DIS-64 | Implementado: `PUT /api/v1/servers/{server_id}/roles/order` |
| Reemplazar los permisos de un rol | DIS-178 | Implementado: `PUT /api/v1/servers/{server_id}/roles/{role_id}/permissions` |
| Otorgar o quitar el rol de un miembro | DIS-182 | Implementado: `PUT` y `DELETE` sin cuerpo; ver el transporte de asignaciones más abajo. |
| Seleccionar el rol por defecto | DIS-186 | Implementado: `PUT /api/v1/servers/{server_id}/default-role` |
| Eliminar un rol | DIS-190 | Implementado: `DELETE /api/v1/servers/{server_id}/roles/{role_id}` |
| Listar los miembros asignados a un rol | DIS-194 | Implementado: `GET /api/v1/servers/{server_id}/roles/{role_id}/members` acotado |
| Enumerar los miembros actuales del servidor para la gestión de roles | DIS-277 | Implementado: `GET /api/v1/servers/{server_id}/members` |
| Leer las asignaciones y la presentación de permisos de un miembro | DIS-277 | Implementado: `GET /api/v1/servers/{server_id}/members/{membership_id}/roles` |

DIS-175 consume este contrato a través del objeto de rol compartido. DIS-174 crea
las rutas de rol y de catálogo, DIS-178 agrega el reemplazo de permisos,
y DIS-182 cambia pares explícitos membresía-rol con su versión de acceso e intent
de outbox contratados por separado. Estas operaciones no alteran el
objeto de rol común.

## Decisión

Adoptar un único contrato v1, propiedad de Servers, para cada operación de roles de la tabla anterior.
Las secciones de abajo contienen las reglas exactas; en resumen:

- Cada rol se devuelve como el mismo objeto de siete campos. Sus permisos son
  concesiones explícitas de la allowlist fija, y `administrator` no se expande
  en otros nombres.
- Solo Servers decide la autoridad sobre roles, usando la identidad que provee Gateway.
  La membresía owner actual y una concesión `administrator` vigente pueden
  administrar roles; `manage_roles` puede hacerlo solo dentro del techo de concesiones de
  la unión de concesiones actual del actor. Los nombres de rol, el estado de staff de la plataforma y las
  sugerencias del cliente no confieren nada, y la posición en la jerarquía es una regla de autorización solo
  para el reordenamiento.
- Toda operación primero requiere una membresía actual en el servidor activo
  solicitado, y luego resuelve los destinos de rol y de miembro solo dentro de ese servidor, con
  resultados compartidos de denegación y conflicto que no revelan información.
- Las mutaciones toman primero la barrera (fence) del servidor, vuelven a verificar la autoridad y las condiciones bajo
  ella, y hacen commit de forma atómica. `Role.version` protege las ediciones optimistas de un
  rol; un cambio real que afecta el acceso avanza `Server.access_version` una vez con
  un intent de outbox, como especifica el [ADR 0006](0006-role-access-versioning-es.md).
  El rol por defecto seleccionado no se puede eliminar.
- Las lecturas de miembros y de miembros por rol son páginas acotadas que reautorizan en cada
  request; no son leases de autorización. Las respuestas y los errores esperados usan
  `Cache-Control: no-store`.

## Gateway y propiedad de los servicios

Las futuras requests de Web y Mobile usan la API pública protegida de Servers a través de
Gateway. Gateway provee la identidad del usuario autenticado; un cliente nunca
elige un actor enviando un ID de usuario en una request de roles. Servers igualmente verifica
la membresía actual del actor y es dueño de cada decisión de autorización sobre roles.
La admisión por Gateway, el estado de staff de la plataforma, una sugerencia de capacidad del cliente, el
nombre de un rol, su posición de visualización o un ID de usuario creador no establecen
autoridad de gestión de roles de la comunidad.

El prefijo público /api/v1/servers está actualmente montado y protegido por
GatewayServiceAuthMiddleware. Cuando la credencial de servicio de Gateway en runtime está
configurada, las requests directas protegidas sin esa credencial reciben la
respuesta existente 401 invalid_gateway. Donde esa credencial no está configurada,
el aislamiento de red debe proveer el límite de ingreso; este middleware por sí solo
no autentica a un llamador directo sin restricciones. El comportamiento de identidad
y de autenticación de servicio de Gateway se describe en el
[contrato de Gateway](../architecture.md#gateway-contract) y lo implementa
[el middleware de ingreso](../../app/core/gateway_auth.py). Las respuestas y
errores de roles no deben reemplazar ese contrato existente de errores de Gateway/sesión.

## Modelo actual verificado

Los siguientes son hechos existentes del modelo y del repositorio, no comportamiento
nuevo de los handlers:

- Un rol tiene un UUID, un ID de servidor, un nombre normalizado no vacío de como máximo 100
  caracteres, una posición en la jerarquía no negativa, una versión bigint positiva y
  timestamps. La posición es única dentro de un servidor; los nombres de rol no son únicos.
- Los permisos de rol son concesiones explícitas de la allowlist. Una concesión ausente significa que no hay
  concesión. No hay filas de denegación ni overrides de canal. El vocabulario actual de
  permisos se lista más abajo.
- Cada asignación de rol referencia una encarnación de membresía y un rol del
  mismo servidor. Salir y volver a unirse más tarde produce un nuevo ID de membresía y
  no transfiere las asignaciones anteriores. La eliminación de roles y de permisos de rol está
  restringida por foreign keys; la eliminación no debe asumir una limpieza implícita.
- La propiedad (ownership) es la membresía actual referenciada por
  Server.owner_membership_id, no created_by_user_id ni un nombre de rol.
  Server.default_role_id es una referencia a un rol del mismo servidor. El rol por defecto
  no se asigna automáticamente a los miembros existentes; es el rol explícito
  asignado a cada membresía creada posteriormente por el flujo de unión.
- La creación de un servidor actualmente crea y selecciona un rol Member en la posición 0,
  versión 1, lo asigna al owner y le da exactamente las cinco concesiones
  base de abajo. Ninguna concesión administrativa es automática. El canje de invitaciones
  lee el rol por defecto seleccionado actualmente bajo el lock del servidor y lo
  asigna explícitamente a una nueva membresía; ver la
  [decisión de canje de invitaciones](0003-invitation-redemption-es.md).
- El acceso actual a canales une las concesiones explícitas del actor y reconoce por separado
  la propiedad actual. Los bypasses existentes de administrador en canales
  preservan las verificaciones de membresía, servidor, suspensión y tipo de canal. Ninguna de
  estas consultas o handlers de canal aplica las reglas de administración de roles de
  este ADR.

## Representación común de roles

Cada objeto de rol usa exactamente estos siete campos. Un endpoint puede envolverlo en
su propio envoltorio de respuesta; DIS-174 devuelve un único objeto sin envoltorio desde la creación
y envuelve los ítems del catálogo en `roles` con `access_version` y `next_cursor`. DIS-186 devuelve el mismo
objeto sin envoltorio desde la selección del rol por defecto.

| Campo | Tipo JSON | Significado |
| --- | --- | --- |
| **id** | string | UUID canónico que identifica el rol. |
| **server_id** | string | UUID canónico del servidor dueño; debe coincidir con el alcance de la operación que lo contiene. |
| **name** | string | Texto de visualización recortado y no vacío, de como máximo 100 caracteres. Se permiten nombres iguales; los IDs distinguen los roles. |
| **permissions** | array de strings | Las concesiones explícitas del rol, emitidas sin duplicados en orden lexicográfico. No son los permisos efectivos del actor ni una decisión de acceso específica de un canal. |
| **hierarchy_position** | integer | Posición en la jerarquía persistida y no negativa, ascendente en un catálogo. La posición cero es el rol base fijo; entre las posiciones positivas, la menor es la más fuerte. |
| **version** | integer | Entero JSON positivo que corresponde a Role.version; se usa como la revisión optimista del rol, no como un lease de acceso. |
| **is_default** | boolean | Se deriva de si el ID de este rol es igual al default_role_id actual del servidor. No es una concesión ni una asignación almacenada. |

La allowlist exacta es:

- add_reactions
- administrator
- ban_members
- connect_voice
- create_invites
- manage_channels
- manage_messages
- manage_roles
- send_messages
- speak
- view_channels

El array de un objeto de rol no tiene duplicados y está ordenado lexicográficamente.
Los nombres de permiso desconocidos son inválidos. Un array vacío no otorga nada.
administrator es un nombre de permiso explícito; la representación no
lo expande en todos los demás nombres.

El rol Member inicial (bootstrap) actual usa estas cinco concesiones base, emitidas
en el orden lexicográfico del objeto de rol:

connect_voice, create_invites, send_messages, speak, view_channels.

La creación de roles empieza en la versión 1 con esta misma base, hace que el nuevo rol
no sea el por defecto y no lo asigna a miembros. El endpoint de selección del rol por defecto
cambia el puntero para futuras uniones; una unión asigna explícitamente el rol seleccionado
a su nueva membresía.

La posición 0 es el slot fijo del rol base inicial y se evalúa después de los roles
positivos para la precedencia de overrides de canal. La creación agrega al final en max(position) + 1,
y la eliminación puede dejar huecos. DIS-64 reordena los roles positivos permutando los
slots numéricos existentes en lugar de compactarlos. Una posición positiva menor
es más fuerte. La autorización de moderación y de reordenamiento compara esta jerarquía; las demás
operaciones de administración de roles conservan sus techos de concesiones específicos de cada operación.

El cuerpo del comando de DIS-64 contiene exactamente `role_id`, `before_role_id` nullable
y `access_version` como string decimal. Mueve el destino inmediatamente antes de la
referencia, o al slot positivo más débil cuando la referencia es null. Los dos
IDs de rol deben ser distintos. Un movimiento real avanza cada `Role.version` atravesado, la
revisión de acceso del servidor una vez y un intent de outbox de permisos cambiados en la
misma transacción. Un no-op verificado no cambia ninguno de ellos. El éxito devuelve exactamente
`role` (el objeto de rol común movido) y el `access_version` confirmado como string decimal;
los consumidores recargan el catálogo para las otras revisiones desplazadas.

Una edición real del conjunto de permisos explícitos de un rol avanza la versión de ese rol
una vez. Reemplazarlo con un conjunto idéntico no lo hace. Una versión provista desactualizada
igualmente genera conflicto antes de que se acepte un reemplazo idéntico como no-op.
Los cambios de asignación y el cambio del rol por defecto seleccionado no editan la fila Role
ni avanzan su versión intrínseca. Una transición real de asignación avanza el
`Server.access_version` de todo el servidor una vez y almacena un intent
`servers.permissions_changed.v1`; un no-op verificado no almacena ninguno de los dos. El
contrato del evento en el cable y de su consumidor sigue bajo
[DIS-246](https://linear.app/discordia-is2/issue/DIS-246). La selección del rol por defecto
sigue siendo una política para futuras uniones y no reescribe las asignaciones actuales. La selección
también deja sin cambios `Server.access_version` y el outbox. Una unión posterior por
invitación registra su asignación explícita en la transacción existente del evento de
cambio de membresía; la selección no crea ningún evento sintético de
permisos. `Role.version` es distinto de `Server.access_version` y del
contrato separado de eventos de acceso. Los adaptadores de cliente deben preservar los valores de versión
sin coerción numérica con pérdida.

El marcador is_default se deriva del estado actual de cada respuesta. Seleccionar
un rol por defecto distinto puede cambiar ese marcador sin cambiar la versión intrínseca
de ninguno de los dos roles, y no reescribe las asignaciones de membresía existentes.
El rol por defecto seleccionado no necesita permanecer en la posición 0.

## Contrato de lectura de miembros

Un miembro actual puede leer el endpoint de roles del miembro seleccionado para su propia
encarnación de membresía exacta sin autoridad de gestión de roles. Las lecturas de otros miembros
y la enumeración del roster conservan las verificaciones privilegiadas de abajo. Se aplica el mismo contrato
de paginación, revisión y presentación completa; esta excepción no otorga autoridad de escritura
ni de descubrimiento y no reutiliza el UUID de una membresía que ya se fue.

DIS-277 agrega dos lecturas protegidas de Gateway, sin cuerpo:

| Request | Respuesta |
| --- | --- |
| `GET /api/v1/servers/{server_id}/members` | `200`: página de miembros actuales con `server_id`, `access_version`, `members` y `next_cursor`. |
| `GET /api/v1/servers/{server_id}/members/{membership_id}/roles` | `200`: página del miembro seleccionado con `server_id`, `membership_id`, `user_id`, `access_version`, `assigned_role_ids`, `permission_presentation` y `next_cursor`. |

Ambas rutas aceptan `limit` (por defecto 50, rango 1–100) y un
`cursor` opaco opcional (máximo 512 caracteres). Cada objeto de respuesta prohíbe campos
adicionales. La respuesta de descubrimiento contiene exactamente:

| Campo | Tipo JSON y límite |
| --- | --- |
| `server_id` | String UUID. |
| `access_version` | String decimal canónico de entero con signo de 64 bits, positivo. |
| `members` | Array de como máximo 100 objetos, cada uno con exactamente `membership_id` y `user_id` como strings UUID. |
| `next_cursor` | String opaco de como máximo 512 caracteres, o `null`. |

La respuesta del miembro seleccionado contiene exactamente:

| Campo | Tipo JSON y límite |
| --- | --- |
| `server_id`, `membership_id`, `user_id` | Strings UUID. |
| `access_version` | String decimal canónico de entero con signo de 64 bits, positivo. |
| `assigned_role_ids` | Como máximo 100 strings UUID únicos en orden UUID ascendente. |
| `permission_presentation` | El objeto anidado exacto de abajo. |
| `next_cursor` | String opaco de como máximo 512 caracteres, o `null`. |

La página `members` de descubrimiento ordena por `(joined_at, id)` ascendente e
incluye a los miembros sin asignaciones. La respuesta del miembro seleccionado devuelve una
página de UUIDs ascendentes de `assigned_role_ids` explícitos. Un conjunto de asignaciones vacío
es `assigned_role_ids: []` con `next_cursor: null`; seleccionar un rol por defecto
no fabrica una asignación para los miembros actuales.

El `permission_presentation` del miembro seleccionado contiene exactamente:

| Campo | Valor JSON |
| --- | --- |
| `scope` | Literal `"server"`. |
| `explicit_grants` | Unión completa, ordenada y sin repetidos de todas las asignaciones explícitas; como máximo los once nombres de la allowlist. |
| `is_owner` | Si la membresía seleccionada es el `owner_membership_id` actual del servidor. |
| `is_administrator` | Si la unión explícita completa contiene `administrator`. |
| `eligibility` | Exactamente diez booleanos: `add_reactions`, `ban_members`, `connect_voice`, `create_invites`, `manage_channels`, `manage_messages`, `manage_roles`, `send_messages`, `speak` y `view_channels`. |
| `restricted_permissions` | Restricciones actuales ordenadas, por ahora `send_messages` y `speak` cuando está silenciado. |
| `mute_expires_at` | Vencimiento UTC nullable; sin campos de motivo ni de auditoría. |
| `evaluated_at` | Instante UTC de PostgreSQL usado para la comparación del vencimiento. |

Esta presentación completa es independiente de la página de IDs de roles asignados. La
base de datos calcula la unión completa y deduplicada de concesiones aun cuando la respuesta de IDs
es parcial. Por ejemplo, si dos roles asignados otorgan ambos `view_channels`,
la unión contiene ese nombre una vez; quitar un rol deja la concesión mientras el
otro todavía la provea. Un miembro sin asignaciones tiene una unión vacía. Un
owner sin concesiones explícitas igualmente se identifica con `is_owner`; una concesión explícita
de administrator establece `is_administrator`. Cualquiera de los dos evita los prerrequisitos
de concesiones ordinarias, pero un silenciamiento vigente quita la elegibilidad de `send_messages` y `speak`
incluso para un owner o un administrador.

Para un miembro ordinario, la elegibilidad para `send_messages`, `connect_voice`, `speak`,
`manage_messages` y `add_reactions` también requiere `view_channels`. La elegibilidad
de reacciones no requiere `send_messages` y no se ve afectada por un silenciamiento. Los
campos de elegibilidad restantes siguen las reglas existentes de owner/administrador/concesión
explícita. Esta es una presentación de prerrequisitos a nivel de servidor, no un acceso efectivo
incondicional a cada canal ni la aprobación de una operación particular.
El tipo de canal, el alcance del recurso, la jerarquía, los techos de delegación, las versiones
optimistas y las guardas específicas de cada operación siguen aplicando cuando la operación se ejecuta.
La respuesta no expone perfiles, email, estado de cuenta, actores ni timestamps de
auditoría de asignaciones, ni motivos de silenciamiento.

### Autoridad de lectura, cursors y representación de revisiones

El orden es: membresía actual del actor en un servidor activo, autoridad de lectura
específica del endpoint y, luego, resolución del destino seleccionado y del cursor. La enumeración del roster
admite al owner actual, a un `administrator` explícito o a un miembro con
`manage_roles` o `ban_members`. El acceso solo con ban devuelve referencias de membresía/usuario
para la selección del destino, incluidos los miembros sin asignaciones. No otorga acceso a las
asignaciones del miembro seleccionado, a la presentación de permisos ni al listado de miembros por rol;
esas lecturas siguen requiriendo autoridad de owner, administrador o `manage_roles`.
El techo de delegación de las mutaciones no restringe estas
lecturas de metadatos. Cada continuación repite las verificaciones del actor; un cursor es solo una
posición, nunca una autorización.

La navegación del servidor también expone el booleano `can_ban_members`, derivado de la autoridad actual
de owner, administrador o `ban_members` sin un prerrequisito de `view_channels`.
Esta sugerencia no es un lease ni una decisión de jerarquía sobre el destino. Una lectura nueva
vuelve a verificar la membresía y las concesiones; el comando de ban sigue siendo autoritativo sobre
el permiso actual, la jerarquía y el estado del destino. Los gestores que solo administran roles tienen acceso
al roster pero no capacidad de ban.

Los cursors son codificaciones opacas, acotadas y versionadas del tipo de endpoint y del alcance
del servidor, de la encarnación de membresía del actor, del string `access_version`
observado y de un UUID ancla de membresía o de rol. Los cursors del miembro seleccionado además
vinculan el ID de membresía del destino. El servicio resuelve las anclas solo dentro del
servidor y del destino solicitados. No firma los cursors ni agrega un secreto porque
cada request reautoriza al actor y valida el alcance. Salir y volver a unirse
crea un nuevo ID de membresía; un destino anterior nunca se resuelve a la encarnación
de reemplazo.

Para estas nuevas respuestas de lectura y cursors, `access_version` es un string JSON
decimal canónico desde `"1"` hasta `"9223372036854775807"`. Se rechazan el cero,
los signos, los ceros a la izquierda, las fracciones, los espacios en blanco y el overflow en las revisiones de cursor.
Los acuses de asignación y los payloads de eventos existentes conservan su representación
numérica actual; el `version` del objeto de rol también sigue siendo una revisión
numérica de la fila del rol. Los clientes de App deben conservar las revisiones de lectura como strings o
enteros sin pérdida y no deben pasarlas por `Number` de JavaScript. Un
acuse numérico existente de una mutación debe parsearse sin pérdida o rechazarse
cuando no sea seguro; nunca compares un acuse redondeado con una revisión de lectura.
DIS-277 no cambia ningún parser de App.

Un cursor con una versión de acceso distinta devuelve
`409 {"detail":"Member read version conflict"}`. Descartá todos los IDs de roles
acumulados y reiniciá la lectura del miembro seleccionado en su primera página. Un cursor malformado,
ajeno, de otro endpoint, de otro actor, de otro destino o con ancla faltante
devuelve `422 {"detail":"Invalid member read cursor"}`. Una revisión compatible
se verifica antes de resolver su ancla; la autorización del actor y la resolución del
destino seleccionado ocurren primero. Estas lecturas usan `Cache-Control: no-store` en el éxito
y en los errores esperados de validación, identidad y dominio de Servers. Las fallas de sesión
e ingreso de Gateway conservan su contrato de errores existente.

### Límites de snapshot y completitud

Cada request lee a través de una única transacción de PostgreSQL con alcance de operación
`REPEATABLE READ READ ONLY`, configurada antes de su primera consulta de
datos. La membresía del actor, la autoridad, el destino, el cursor, la identidad, la revisión,
las asignaciones, la propiedad, la unión completa de concesiones y el estado de la fila de silenciamiento comparten ese
snapshot. El servicio hace rollback y libera la conexión ante éxito, error
o cancelación; no adquiere la barrera de mutaciones ni cambia el aislamiento
global. Ver la
[arquitectura de lectura del servicio dueño](../architecture.md#current-member-and-role-reads)
para los límites de las consultas y la reutilización de índices.

Ningún lock del roster ni snapshot congelado sobrevive entre requests de descubrimiento.
Las páginas de membresía son enumeraciones keyset actuales, y las verificaciones de versión de acceso
detectan cambios versionados en lugar de cada posible cambio de membresía. Un
ancla desaparecida requiere reiniciar. Para las lecturas de roles, la colección completa de asignaciones
está disponible solo después de recibir cada página compatible hasta
`next_cursor: null`; una página terminal contiene solo sus propios IDs.
El vencimiento natural de un silenciamiento puede cambiar la presentación completa mientras
`access_version` se mantiene igual. Usá la última presentación recibida con éxito,
y no tomes ni las revisiones iguales ni la paginación completada como un
lease de autorización independiente del tiempo.

El éxito de la mutación y el éxito del refresco son resultados separados. La mutación
de asignación existente hace commit antes de su acuse. Una lectura posterior es una
nueva request y un nuevo snapshot; una falla o cancelación del refresco no puede deshacer la
mutación confirmada y no debe disparar un reintento automático de la mutación. Reconciliá
con una lectura nueva. La
[secuencia de lectura y refresco de miembros](../architecture.md#member-read-and-refresh-flow)
muestra el flujo a través de Gateway.

## Autoridad de administración de roles

La propiedad y las concesiones de rol son fuentes de autoridad separadas:

- La membresía owner actual puede administrar roles incluso cuando sus roles
  asignados no contienen ninguna concesión de gestión. Un rol llamado Owner o Admin no tiene
  ningún efecto especial.
- Un miembro actual con administrator puede administrar roles sin tener también
  manage_roles ni todas las concesiones del rol destino. Este permiso de la
  comunidad no es autoridad de staff de la plataforma.
- Un miembro actual con manage_roles puede administrar roles sujeto al
  techo de concesiones de abajo. El techo es lo que impide que un gestor de roles limitado
  adquiera o delegue una capacidad que todavía no tiene.
- manage_roles solo autoriza operaciones de administración de roles bajo este
  contrato. No implica permisos de canales, mensajes, voz, moderación, propiedad
  ni de la plataforma.
- Ni la autoridad de owner ni la de administrador evitan la membresía actual, el
  alcance del mismo servidor, la suspensión, los conflictos optimistas, la protección del
  rol por defecto seleccionado ni la guarda de edición de permisos del propio administrator.

Para el techo, la unión de concesiones actual del actor es la unión de los permisos
explícitos de los roles asignados a la membresía actual del actor. La propiedad
y administrator evitan este techo; un actor que depende solo de manage_roles
no.

| Operación | Owner actual o administrador | manage_roles sin administrator |
| --- | --- | --- |
| Leer el catálogo de roles | Permitido como miembro actual. | Permitido como miembro actual; no se requiere ninguna concesión de gestión. |
| Crear un rol | Permitido. | El conjunto fijo de concesiones iniciales debe ser un subconjunto de la unión de concesiones actual del actor. |
| Reemplazar los permisos de un rol | Permitido, sujeto a la guarda del propio administrator y a la verificación de versión. | Tanto las concesiones existentes del rol como las concesiones deseadas deben ser subconjuntos de la unión de concesiones actual del actor. |
| Reordenar roles positivos | Permitido para el owner. Un administrador que no es owner queda por debajo de su rol positivo asignado más fuerte. | Cada rol afectado debe estar estrictamente por debajo del rol positivo más fuerte del actor; las concesiones de servidor y los poderes de reglas de canal de cada rol atravesado deben ser delegables por el actor. |
| Otorgar o quitar una asignación de rol | Permitido. | Las concesiones actuales del rol destino deben ser un subconjunto de la unión de concesiones actual del actor. |
| Seleccionar el rol por defecto | Permitido. | Las concesiones actuales del rol seleccionado deben ser un subconjunto de la unión de concesiones actual del actor. |
| Eliminar un rol | Permitido, salvo el rol por defecto seleccionado actualmente y sujeto a la verificación de versión. | Las concesiones actuales del rol destino deben ser un subconjunto de la unión de concesiones actual del actor; el rol por defecto sigue protegido. |
| Listar los miembros asignados a un rol | Permitido. | Permitido, pero esta lectura no otorga control sobre el rol. El techo de las mutaciones no aplica a esta lectura. |

Las cinco concesiones fijas en la creación de roles significan que un gestor ya debe tener las
cinco antes de crear uno. Un gestor no puede crear ni delegar administrator
mediante las operaciones de creación, edición, asignación, selección del rol por defecto o eliminación
a menos que la unión de concesiones actual del propio gestor contenga cada
permiso requerido por el techo aplicable. Una verificación de techo fallida usa
la denegación ordinaria por permiso faltante de abajo.

Salvo por el comando de reordenamiento de DIS-64, esta política deliberadamente no usa
la posición en la jerarquía como una segunda regla de autorización. El reordenamiento es especial porque
la posición es el estado que se administra y cambia la precedencia de las reglas de canal.
El contrato tampoco inventa una prohibición general de que un actor
asigne o quite un rol de su propia membresía: aplican las reglas de mismo servidor,
membresía, autoridad y techo de concesiones. La guarda del propio administrator
de abajo aplica solo al reemplazo de permisos; la asignación puede quitar un
rol propio del actor bajo las mismas verificaciones actuales, y una request posterior debe pasar
esas verificaciones de nuevo.

La eliminación de roles tampoco tiene una prohibición separada sobre el rol propio ni sobre el propio
administrator. El servicio verifica la autoridad actual del actor antes de la limpieza;
la guarda del propio administrator aplica al reemplazo de permisos, no a la eliminación.

## Alcance, membresía y privacidad

Cada operación de roles empieza con la identidad que Servers recibe a través del
límite protegido de Gateway. El actor debe ser un miembro actual del
servidor activo solicitado. Un servidor inexistente, inaccesible o suspendido y un
actor que no es miembro actual usan la misma denegación de servidor no descubrible.
No inspecciones un destino de rol o de miembro antes de esta verificación.

Después de esa verificación del actor, cada mutación verifica la autoridad de su operación y ambas
lecturas de DIS-277 requieren autoridad de owner, administrador o `manage_roles` antes de
resolver los detalles del destino. La autoridad de lectura no aplica el techo de delegación
de las mutaciones. Los IDs de destino siempre se buscan dentro del servidor
solicitado. Un rol de otro servidor no se acepta mediante una búsqueda global por ID
de rol. Un destino miembro es la encarnación de membresía actual, no solo un
ID de usuario estable; un ID de membresía anterior sigue siendo inválido después de que ese usuario vuelve a unirse.
Los destinos de otro servidor y los desactualizados usan los mismos cuerpos de recurso no encontrado que los
destinos ausentes.

Para cada mutación, adquirí primero la barrera de mutaciones del servidor. Mientras se mantiene
esa barrera, volvé a verificar el servidor activo, la membresía y la autoridad del actor, el alcance
del destino, el techo de permisos y la condición específica de la operación sobre el rol por defecto o la versión
antes de escribir. Resolvé los destinos dentro del servidor y adquirí los locks hijos
requeridos en orden estable de ID. DIS-182 bloquea las membresías del actor y del destino por UUID,
luego el rol con alcance y la asignación, y vuelve a verificar la autoridad después de cada espera
de lock. Aplicá las mismas verificaciones a los reintentos no-op. Este orden coopera con
las uniones y la selección del rol por defecto; una respuesta exitosa confirma el commit de la
transacción de Servers, y un rollback no deja estado parcial de rol, permiso,
asignación ni rol por defecto.

Otorgar un rol ya asignado y quitar una asignación ausente son
no-ops exitosos solo después de las mismas verificaciones actuales. Quitar un rol conserva
cualquier permiso que siga otorgado por otro rol asignado. Eliminar un rol debe
eliminar explícitamente sus propias asignaciones y filas de permisos en la misma
transacción antes de eliminar la fila del rol, porque las foreign keys actuales
restringen esas eliminaciones. Los demás roles y asignaciones quedan intactos. Quitar
la asignación explícita del rol por defecto seleccionado no cambia el rol por defecto
seleccionado; la selección del rol por defecto no es una concesión implícita a los miembros actuales.

La siguiente consulta de acceso autoritativa observa un cambio confirmado de asignación o
de permiso. Ese commit no es un lease para una request que ya está en ejecución
y no promete por sí mismo la invalidación de un socket ya abierto. La
operación de asignación de DIS-182 incrementa `Server.access_version` una vez y
hace commit de un intent de outbox `servers.permissions_changed.v1` con cada cambio real
de par; los no-ops verificados no hacen ninguna de las dos cosas. El contrato del evento lo sigue
[DIS-246](https://linear.app/discordia-is2/issue/DIS-246). En la línea base
integrada, el worker compartido mapea este evento y puede intentar la publicación más tarde
cuando la aplicación lo inicia a partir de la configuración existente de RabbitMQ. La
respuesta de asignación significa solo que PostgreSQL hizo commit; no promete confirmación
del broker, refresco del consumer ni desalojo del socket. DIS-182 no agrega implementación
de publisher, dependencia, variable de entorno ni migración, y no introduce
ningún consumer de permisos. Una consulta de acceso nueva observa la asignación confirmada. La
selección del rol por defecto por sí sola no cambia ninguna asignación ni estado de acceso actual, por lo que deja
`Server.access_version` y el outbox sin cambios. Una unión posterior por invitación
hace commit de su membresía, de la asignación explícita del rol por defecto, del incremento de la
versión de acceso y del intent `servers.membership_changed.v1` juntos; ver la
[decisión de canje de invitaciones](0003-invitation-redemption-es.md). Cambiar la
selección del rol por defecto no publica un evento de cambio de permisos. El resto del trabajo
de eventos de acceso de roles lo sigue [DIS-246](https://linear.app/discordia-is2/issue/DIS-246);
este ADR no duplica
su contrato separado de evento, publicación o consumer.

Todo miembro actual puede leer los metadatos comunes del catálogo de roles, incluidos
los nombres de permisos, el marcador de rol por defecto y la revisión de acceso actual. La
respuesta del catálogo contiene exactamente `roles`, `access_version` como string decimal y
`next_cursor`. Los consumidores comparan la revisión entre páginas y reinician cuando
cambia. Los nombres de permisos no son credenciales.
La enumeración de miembros por rol requiere autoridad de owner, administrador o manage_roles
después de las verificaciones de membresía actual y de servidor activo; el techo de concesiones
de las mutaciones no aplica a esta lectura. El endpoint
`GET /api/v1/servers/{server_id}/roles/{role_id}/members` acepta un `limit`
de 1 a 100 (por defecto 50) y un `cursor` opcional de UUID de membresía.
Los campos de query desconocidos y los valores malformados reciben `422`.

La respuesta tiene exactamente `members` y `next_cursor`; cada miembro tiene exactamente
`membership_id` y `user_id`. Contiene solo referencias propiedad de Servers para asignaciones actuales
del mismo servidor, ordenadas por UUID de membresía ascendente. La consulta lee
como máximo `limit + 1` filas y establece `next_cursor` en el último UUID de membresía
devuelto solo cuando existe otra fila. Un rol vacío devuelve una lista
`members` vacía y un cursor null. La selección del rol por defecto por sí sola no crea ninguna
asignación; el procesamiento de la unión escribe el rol por defecto seleccionado como una
asignación explícita para una nueva membresía. Salir y volver a unirse crea una nueva encarnación
de membresía sin restaurar las asignaciones anteriores.

El servicio verifica la membresía y la autoridad del actor antes de resolver el rol o el
cursor. Un cursor provisto debe seguir asignado a ese mismo rol por una membresía
actual en ese servidor; un ancla inexistente, que ya se fue, sin asignación, de otro servidor o
de otro rol devuelve `422 {"detail":"Invalid role member list cursor"}` después de
la verificación del rol. Los clientes reinician en la primera página. Cada request vuelve a verificar
la autoridad y las asignaciones actuales, por lo que las páginas no son un snapshot ni un
lease de autorización y un cambio concurrente puede invalidar un cursor posterior.
La lectura no cambia asignaciones, estado de rol/rol por defecto, versiones de acceso ni filas
del outbox.

La enumeración de miembros actuales de DIS-277 devuelve solo referencias propiedad de Servers
`membership_id` y `user_id` para las encarnaciones actuales; su
lectura del miembro seleccionado devuelve esos identificadores, una página acotada de UUIDs de roles
explícitos y la presentación de permisos a nivel de servidor documentada. Su
autorización se verifica antes de la búsqueda del destino protegido o del cursor. No
enriquezcas ninguno de los dos endpoints llamando a Users ni leyendo la base de datos de otro servicio.
No devuelvas actores ni timestamps de auditoría de asignaciones, email, estado de cuenta,
sesiones, perfiles de usuario, invitaciones ni tokens, contenido privado ni decisiones de
canal efectivas.

## Resultados compartidos de denegación y conflicto

Los siguientes son resultados compartidos de las operaciones de roles. Los campos exactos de transporte
que llevan un ID de destino o una versión siguen siendo específicos de cada endpoint. Las filas
de lectura de miembros documentan los endpoints implementados de DIS-277. DIS-194 implementa por separado
el listado de miembros asignados a un rol.

| Condición | Resultado HTTP | Orden y revelación |
| --- | --- | --- |
| El servidor no existe, es inaccesible o está suspendido, o el actor no es miembro actual | 404 {"detail":"Server not found"} | No resolver primero los destinos de rol o de miembro. |
| Un miembro actual no tiene autoridad de owner, administrador o manage_roles para una lectura de miembros, o un actor de mutación no pasa su techo de concesiones | 403 {"detail":"Missing required permission"} | Tanto la lectura de miembros por rol como las lecturas de miembros de DIS-277 requieren autoridad de gestión de roles; las lecturas no aplican el techo de concesiones de las mutaciones. No revelar atributos del destino. |
| Un actor autorizado apunta a un rol ausente o de otro servidor | 404 {"detail":"Role not found"} | Un UUID ajeno no revela su servidor real. |
| Un actor autorizado apunta a una membresía ausente, de otro servidor o de una encarnación anterior | 404 {"detail":"Member not found"} | Volver a unirse no convierte en actual un ID de membresía anterior. |
| La entrada es inválida, un nombre de permiso es desconocido o una versión tiene el tipo o rango incorrecto | 422 | Usar respuestas de validación seguras; no exponer detalles de excepciones internas. |
| El cursor del listado de miembros del rol no es una asignación actual en el servidor y rol solicitados | 422 {"detail":"Invalid role member list cursor"} | Validar después de las verificaciones de autoridad del actor y del rol con alcance; reiniciar desde la primera página. |
| La versión de rol provista está desactualizada | 409 {"detail":"Role version conflict"} | No sobrescribir el rol más nuevo. Verificar la versión antes de tratar un reemplazo como idéntico. |
| La versión de acceso provista para el orden de roles está desactualizada | 409 {"detail":"Role order version conflict"} | Reautorizar primero y luego rechazar antes de resolver los destinos de rol. Recargar el catálogo. |
| El reordenamiento apunta a, o referencia, el rol base de posición cero | 409 detalle de rol base | El owner no puede evitar el slot base fijo. |
| Un cursor de lectura de miembros con alcance tiene una versión de acceso distinta | 409 {"detail":"Member read version conflict"} | Reautorizar primero, descartar las páginas de asignaciones acumuladas y reiniciar desde la página uno. |
| Un cursor de lectura de miembros está malformado, es ajeno, no coincide o tiene un ancla con alcance faltante | 422 {"detail":"Invalid member read cursor"} | Resolver solo dentro del endpoint, servidor, encarnación del actor y destino seleccionado solicitados. |
| La eliminación apunta al rol por defecto actual | 409 {"detail":"Default role cannot be deleted"} | Owner y administrador no pueden evitar esta guarda; seleccionar otro rol primero. |
| El reemplazo de permisos quita administrator de un rol asignado a la membresía actual del actor | 409 {"detail":"Cannot remove your own administrator permission"} | Preservar la regla de aceptación de DIS-60 incluso cuando el actor es owner o tiene otra concesión administrativa. |

La fila de eliminación del rol por defecto seleccionado la implementa DIS-190 como un
`409 {"detail":"Default role cannot be deleted"}` bajo lock antes de la verificación
optimista de versión. Quien llama primero debe seleccionar un rol por defecto de reemplazo. La
constraint diferida `fk_servers_default_role` del mismo servidor sigue siendo la guarda final de la
base de datos. DIS-190 elimina explícitamente las asignaciones y filas de permisos del destino
antes de su fila de rol, preservando las foreign keys restringidas.

Después de las verificaciones del servidor y del actor, DIS-182 resuelve la membresía destino
antes que el rol destino. Si ambos IDs de destino son inválidos, la respuesta es
`404 {"detail":"Member not found"}`; un rol ajeno o ausente se revela
solo después de que pasaron el destino de membresía y la autoridad de gestión.

Las respuestas de roles y de lectura de miembros propiedad de Servers, incluidos los errores esperados, usan
Cache-Control: no-store porque reflejan la membresía actual y estado
específico de permisos. DIS-174 aplica esto a la creación de roles y a las lecturas del
catálogo; DIS-186 lo aplica a la selección del rol por defecto, incluidos los errores esperados de validación,
identidad y dominio; DIS-178 lo aplica al reemplazo de permisos,
DIS-182 lo aplica al éxito de la asignación y a los errores esperados, incluidos
los paths de asignación malformados; DIS-190 lo aplica a los éxitos de eliminación y a los
errores esperados de validación, identidad y dominio; DIS-194 lo aplica al
listado de miembros por rol, incluidos los UUIDs de path malformados; y DIS-277 lo aplica
a los éxitos de lectura de miembros actuales y del miembro seleccionado y a los errores esperados de validación,
identidad y dominio, incluidos los paths UUID malformados. Esto no
incorpora comportamiento de cache a rutas no relacionadas. Un
`X-Discordia-User-Id` de confianza malformado devuelve `401 {"detail":"Invalid user identity"}`. Los errores
de sesión e ingreso de Gateway permanecen en su límite existente.

## Fragmentos ilustrativos de requests y respuestas

El listado de miembros por rol acepta un tamaño de página opcional y un cursor de UUID
de membresía. El cursor es una posición, no un token de autorización:

`GET /api/v1/servers/{server_id}/roles/{role_id}/members?limit=50`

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

Un rol vacío devuelve `{"members":[],"next_cursor":null}`. Cuando existe otra
fila, `next_cursor` es el último UUID de membresía devuelto. Un cursor que ya
no identifica una membresía actual asignada en este servidor y rol
devuelve `422 {"detail":"Invalid role member list cursor"}`; reiniciá sin cursor.
El endpoint devuelve solo las dos referencias UUID y usa
`Cache-Control: no-store` en el éxito y en los errores esperados propiedad de Servers.

Estos valores JSON usan UUIDs canónicos ficticios y son sintácticamente completos
donde se muestran. La creación y la selección del rol por defecto devuelven el objeto de rol común
completo sin envoltorio; las respuestas del catálogo envuelven los objetos en `roles` con
next_cursor. El reemplazo de permisos usa el cuerpo de request de DIS-178 descrito
más abajo; la eliminación devuelve un 204 vacío después del commit. La asignación usa las rutas exactas
sin cuerpo y la respuesta que se muestran más abajo. Los ejemplos de lectura de miembros usan los
campos exactos de las nuevas respuestas. El actor siempre proviene del contexto de identidad
de confianza de Gateway, nunca de un ID de actor en la entrada del cliente.

El descubrimiento de miembros es actual y está ordenado por `(joined_at, id)`:

```http
GET /api/v1/servers/7a4e1543-7718-469d-8a54-28d19950ac71/members?limit=50
```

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

Esta página del miembro seleccionado muestra dos roles asignados con una concesión
`view_channels` superpuesta. La unión completa informa esa concesión una vez:

```http
GET /api/v1/servers/7a4e1543-7718-469d-8a54-28d19950ac71/members/3f04af9e-073a-4621-a1df-020b70110001/roles?limit=50
```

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

Otros ejemplos de presentación: un miembro actual sin roles tiene
`assigned_role_ids: []`, `explicit_grants: []` y
`next_cursor: null`; no se inventa ninguna asignación por defecto. Un owner sin
concesiones tiene `is_owner: true`, mientras que un miembro con una concesión explícita de administrator
tiene `is_administrator: true`; ambos evitan los prerrequisitos de concesiones ordinarias.
Para cualquiera de los dos, un silenciamiento activo devuelve
`restricted_permissions: ["send_messages", "speak"]` y pone en false los booleanos de elegibilidad de
`send_messages` y `speak`. El vencimiento es UTC
y se evalúa en el `evaluated_at` de la respuesta.

Una identidad de confianza malformada devuelve `401 {"detail":"Invalid user identity"}`.
Un cursor compatible con una revisión distinta devuelve
`409 {"detail":"Member read version conflict"}`; un cursor malformado devuelve
`422 {"detail":"Invalid member read cursor"}`. La tabla compartida de denegaciones de arriba
registra los cuerpos exactos de 404 de miembro y servidor y de 403 por permiso faltante.

Objeto de rol común completo para el rol por defecto inicial (bootstrap):

``json
{
  "id": "2a7c0df1-5bc3-48d3-94c1-0b771c001001",
  "server_id": "7a4e1543-7718-469d-8a54-28d19950ac71",
  "name": "Member",
  "permissions": [
    "connect_voice",
    "create_invites",
    "send_messages",
    "speak",
    "view_channels"
  ],
  "hierarchy_position": 0,
  "version": 1,
  "is_default": true
}
``

La selección del rol por defecto acepta un UUID de rol obligatorio y devuelve el mismo objeto
de rol mostrado arriba con `is_default: true`:

``http
PUT /api/v1/servers/7a4e1543-7718-469d-8a54-28d19950ac71/default-role
Content-Type: application/json
``

``json
{"role_id":"2a7c0df1-5bc3-48d3-94c1-0b771c001002"}
``

Un rol de administrador tiene solo la concesión explícita que se muestra. El nombre no
crea autoridad, y el objeto de rol no expande el array de permisos:

``json
{
  "id": "2a7c0df1-5bc3-48d3-94c1-0b771c001002",
  "server_id": "7a4e1543-7718-469d-8a54-28d19950ac71",
  "name": "Operations",
  "permissions": ["administrator"],
  "hierarchy_position": 4,
  "version": 8,
  "is_default": false
}
``

Un rol vacío que no es el por defecto no otorga nada:

``json
{
  "id": "2a7c0df1-5bc3-48d3-94c1-0b771c001003",
  "server_id": "7a4e1543-7718-469d-8a54-28d19950ac71",
  "name": "Newcomer",
  "permissions": [],
  "hierarchy_position": 5,
  "version": 1,
  "is_default": false
}
``

La eliminación de un rol que no es el por defecto provee la última revisión del rol en un cuerpo
JSON estricto. La versión debe ser un entero con signo de 64 bits positivo, y los campos
extra se rechazan:

``http
DELETE /api/v1/servers/7a4e1543-7718-469d-8a54-28d19950ac71/roles/2a7c0df1-5bc3-48d3-94c1-0b771c001003
Content-Type: application/json
``

``json
{"version":1}
``

El éxito es `204 No Content` con un cuerpo vacío y `Cache-Control: no-store`.
Los UUIDs o valores de cuerpo inválidos reciben `422`; un no miembro o un servidor
inaccesible recibe `404 {"detail":"Server not found"}`; un rol ausente o de otro servidor
para un actor autorizado recibe `404 {"detail":"Role not found"}`; y un
miembro no autorizado o un gestor fuera del techo de concesiones recibe
`403 {"detail":"Missing required permission"}`. Eliminar el rol por defecto actual
devuelve `409 {"detail":"Default role cannot be deleted"}`, que tiene
precedencia sobre una versión desactualizada. Una versión desactualizada en otro rol elegible
devuelve `409 {"detail":"Role version conflict"}`.

Cuerpo de request de reemplazo de permisos para un rol observado por última vez en la versión 7. La
ruta es `PUT /api/v1/servers/{server_id}/roles/{role_id}/permissions`; se requieren el
conjunto completo de permisos y la versión positiva actual del rol:

``json
{
  "permissions": ["manage_messages", "view_channels"],
  "version": 7
}
``

El destino de la asignación es una encarnación de membresía actual y un rol con alcance en
el servidor del path. Ninguna de las dos operaciones tiene cuerpo de request:

``http
PUT /api/v1/servers/7a4e1543-7718-469d-8a54-28d19950ac71/members/3f04af9e-073a-4621-a1df-020b70110001/roles/2a7c0df1-5bc3-48d3-94c1-0b771c001002
DELETE /api/v1/servers/7a4e1543-7718-469d-8a54-28d19950ac71/members/3f04af9e-073a-4621-a1df-020b70110001/roles/2a7c0df1-5bc3-48d3-94c1-0b771c001002
``

Ambas devuelven `200`. Un cambio real devuelve la versión de acceso recién confirmada;
un no-op verificado devuelve la versión actual. `assigned` es true para PUT y
false para DELETE:

``json
{
  "server_id": "7a4e1543-7718-469d-8a54-28d19950ac71",
  "membership_id": "3f04af9e-073a-4621-a1df-020b70110001",
  "role_id": "2a7c0df1-5bc3-48d3-94c1-0b771c001002",
  "assigned": true,
  "access_version": 13
}
``

Los siguientes son los cuerpos de respuesta exactos para las denegaciones y los conflictos
compartidos documentados:

``json
{"detail":"Missing required permission"}
``

``json
{"detail":"Server not found"}
``

``json
{"detail":"Role not found"}
``

``json
{"detail":"Member not found"}
``

``json
{"detail":"Role version conflict"}
``

``json
{"detail":"Default role cannot be deleted"}
``

``json
{"detail":"Cannot remove your own administrator permission"}
``

## Evidencia de implementación y cobertura pendiente de endpoints

Los links identifican las fuentes de tests para las rutas implementadas de creación de roles, catálogo,
reemplazo de permisos, selección del rol por defecto, asignación, eliminación,
listado de miembros y lectura de miembros, además del comportamiento existente de modelo, alcance, acceso
y unión. Son referencias de cobertura, no afirmaciones de que las verificaciones
pasaron. La última columna registra el alcance implementado de DIS-174, DIS-178, DIS-182, DIS-186,
DIS-190, DIS-194 y DIS-277.

| Caso del contrato | Evidencia actual | Estado de implementación y trabajo pendiente |
| --- | --- | --- |
| Campos del rol, vocabulario de permisos, referencia al rol por defecto y relaciones con alcance | [Tests de modelos](../../tests/test_models.py), [tests del esquema de comunidad](../../tests/integration/test_community_schema.py), [tests de esquemas de roles](../../tests/modules/community/test_role_schemas.py) y [tests de integración del catálogo](../../tests/integration/test_role_catalog.py). | DIS-174 cubre el objeto común, la base, los nombres iguales, las páginas acotadas, el rol por defecto actual y la autorización de creación; DIS-186 reutiliza el mismo objeto de rol para la selección. |
| Referencias rol/miembro del mismo servidor, encarnación de membresía anterior y rol por defecto protegido | Los tests del esquema de comunidad cubren las referencias con alcance, la salida de la membresía y las referencias diferidas de owner/rol por defecto; los [tests de integración de asignación](../../tests/integration/test_member_role_assignments.py), los [tests de integración del rol por defecto](../../tests/integration/test_default_role.py) y los [tests de integración de eliminación de roles](../../tests/integration/test_role_deletion.py) cubren los destinos con alcance y el comportamiento del rol por defecto protegido. | DIS-182, DIS-186 y DIS-190 mantienen los destinos en el mismo servidor y no descubribles; la selección, la asignación y la eliminación usan la barrera del servidor junto con las uniones por invitación. La FK sigue siendo una guarda final después de la verificación pública 409 y de la limpieza explícita de hijos. |
| Unión de concesiones actual, propiedad, comportamiento de administrator y concesiones superpuestas | [Tests de acceso interno](../../tests/integration/test_internal_access_provider.py), [tests de integración de reemplazo de roles](../../tests/integration/test_role_permissions.py) y [tests de integración de asignación](../../tests/integration/test_member_role_assignments.py). | DIS-178 y DIS-182 hacen que la siguiente consulta autoritativa observe los cambios confirmados; otro rol puede conservar una concesión superpuesta. La posición y las sugerencias del cliente no evitan la autorización. |
| Un gestor limitado no puede escalar | [Tests del servicio de roles](../../tests/modules/community/test_role_service.py), [tests de integración del catálogo](../../tests/integration/test_role_catalog.py), [tests del servicio de reemplazo de roles](../../tests/modules/community/test_role_permission_service.py), [tests de integración de reemplazo de roles](../../tests/integration/test_role_permissions.py), [tests del servicio de asignación](../../tests/modules/community/test_member_roles.py), [tests de integración de asignación](../../tests/integration/test_member_role_assignments.py), [tests de concurrencia de roles](../../tests/integration/test_role_concurrency.py), [tests del servicio del rol por defecto](../../tests/modules/community/test_default_role_service.py) y [tests del servicio de eliminación de roles](../../tests/modules/community/test_role_deletion_service.py). | DIS-178, DIS-182, DIS-186 y DIS-190 aplican techos de concesiones específicos de cada operación y vuelven a verificar la autoridad después de la barrera del servidor. |
| Guarda del propio administrator y conflictos optimistas | [Tests de integración de reemplazo de roles](../../tests/integration/test_role_permissions.py), [tests de concurrencia de reemplazo de roles](../../tests/integration/test_role_permission_concurrency.py) y [tests del servicio de eliminación de roles](../../tests/modules/community/test_role_deletion_service.py). | DIS-178 impide quitar administrator de un rol asignado al actor y genera conflicto ante una entrada desactualizada; DIS-190 verifica el rol por defecto actual antes de la revisión provista y rechaza con 409 una eliminación elegible desactualizada. |
| El rol por defecto aplica a las nuevas uniones | [Tests de canje de invitaciones](../../tests/integration/test_invitation_redemption.py), [tests de integración del rol por defecto](../../tests/integration/test_default_role.py), [tests de concurrencia del rol por defecto](../../tests/integration/test_default_role_concurrency.py) y el [runner del contrato de roles de Gateway](../../scripts/assert-role-catalog-contract.sh) con su [probe](../../scripts/support/role-catalog-probe.py). | DIS-186 selecciona el rol para futuras uniones, preserva las asignaciones existentes y comparte la barrera del servidor con el canje. La selección no cambia las versiones de rol, access_version ni el estado del outbox. |
| No-op del reemplazo de permisos, conflicto por desactualización, rollback y actualizaciones serializadas de versión/evento | [Tests de integración de reemplazo de roles](../../tests/integration/test_role_permissions.py) y [tests de concurrencia de reemplazo de roles](../../tests/integration/test_role_permission_concurrency.py). | DIS-178 cubre los no-ops verificados, los conflictos por desactualización antes del no-op, el rollback atómico y los reemplazos concurrentes bajo la barrera del servidor. Un reemplazo real avanza una vez y almacena un evento sin fan-out a miembros. |
| Publicación del evento de permisos y reintento estable | [Tests de eventos de comunidad](../../tests/modules/community/test_community_events.py). | DIS-178 verifica la selección del evento, los timestamps UTC canónicos, el payload de rol de cuatro campos y la identidad/contenido estables en el reintento. Aquí no se implementa ningún consumer de eventos de permisos. |
| Concesión duplicada, remoción ausente e intent de asignación atómico | [Tests del router de asignación](../../tests/modules/community/test_member_role_router.py), [tests de integración de asignación](../../tests/integration/test_member_role_assignments.py), [tests de concurrencia de asignación](../../tests/integration/test_member_role_concurrency.py) y el [runner de asignación de Gateway](../../scripts/assert-member-role-contract.sh). | DIS-182 implementa los no-ops verificados y hace commit atómico de cada cambio real de par, un incremento de versión de acceso y un intent de outbox. La línea base integrada provee un intento condicional de publicación por el worker compartido; DIS-182 no agrega publisher, dependencia, variable de entorno ni migración. |
| Eliminación atómica de roles y comportamiento ante requests repetidas | [Tests del servicio de eliminación de roles](../../tests/modules/community/test_role_deletion_service.py), [tests de integración de eliminación de roles](../../tests/integration/test_role_deletion.py), [tests de concurrencia de eliminación de roles](../../tests/integration/test_role_deletion_concurrency.py) y el [runner del contrato de roles de Gateway](../../scripts/assert-role-catalog-contract.sh). | DIS-190 quita asignaciones y concesiones de forma atómica, avanza access_version una vez y prepara un intent; los reintentos autorizados sobre un rol ausente no generan otro incremento de versión ni otro evento. |
| Metadatos seguros del catálogo de roles | [Tests del router de roles](../../tests/modules/community/test_role_router.py), [tests de integración del catálogo](../../tests/integration/test_role_catalog.py) y el [runner de roles de Gateway](../../scripts/assert-role-catalog-contract.sh) con su [probe](../../scripts/support/role-catalog-probe.py). | DIS-186 y DIS-190 están incluidos en el contrato real de roles de Gateway; las lecturas del catálogo exponen metadatos sin asignaciones de miembros. |
| Listado acotado de miembros por rol y encarnaciones de membresía actuales | [Tests de esquemas del listado de miembros](../../tests/modules/community/test_role_member_schemas.py), [tests del router](../../tests/modules/community/test_role_member_router.py), [tests del servicio](../../tests/modules/community/test_role_member_service.py), [tests de integración con PostgreSQL](../../tests/integration/test_role_members.py) y el [runner de miembro-rol de Gateway](../../scripts/assert-member-role-contract.sh) con su [probe](../../scripts/support/member-role-probe.py). | DIS-194 verifica la autorización antes de la búsqueda del rol y del cursor, acota y limita al alcance las páginas de asignaciones explícitas, devuelve solo referencias de membresía/usuario y vuelve a verificar el estado actual en cada request. |
| Descubrimiento de miembros actuales, páginas del miembro seleccionado, concesiones completas y autoridad de lectura | [Tests de esquemas de lectura de miembros](../../tests/modules/community/test_member_read_schemas.py), [tests del router](../../tests/modules/community/test_member_reads_router.py) y [tests del servicio](../../tests/modules/community/test_member_reads_service.py). | DIS-277 implementa páginas acotadas de membresía actual y una presentación de concesiones completa separada; la autoridad de lectura se verifica antes de la resolución del destino protegido o del cursor y no aplica el techo de concesiones de las mutaciones. |
| Consistencia del snapshot de lectura, paginación, vencimiento natural y reconciliación del refresco | [Tests de integración de lectura de miembros](../../tests/integration/test_member_reads.py), [tests de consistencia](../../tests/integration/test_member_read_consistency.py) y [tests de reconciliación](../../tests/integration/test_member_read_reconciliation.py). | DIS-277 limita cada request a una transacción repeatable-read de solo lectura. La completitud de páginas está ligada a la revisión, el vencimiento natural de un silenciamiento puede cambiar la presentación con la misma revisión, y el refresco es independiente del commit de la mutación. Estos links a archivos identifican solo fuentes de cobertura; el reporte de verificación registra los resultados de los comandos. |
| Contrato público de lectura de miembros en Gateway | El [runner de miembro-rol](../../scripts/assert-member-role-contract.sh) extendido y su [probe](../../scripts/support/member-role-probe.py). | DIS-277 extiende el runner existente para los paths públicos de lectura y de mutación de roles. Esta documentación no afirma que el comando en runtime haya pasado. |

DIS-174 cubre el comportamiento de creación de roles y del catálogo. DIS-178 agrega cobertura enfocada de esquema,
router, servicio, PostgreSQL, concurrencia, publicación de eventos y Gateway aislado
para el reemplazo de permisos. DIS-182 agrega cobertura de asignación y remoción,
reutiliza el esquema existente y el worker de outbox integrado, y no agrega
migración, implementación de publisher, dependencia, variable de entorno, consumer
ni UI de cliente. DIS-186 agrega la política de selección, el estado confirmado del puntero, el orden
de las uniones, el canje de invitaciones y la guarda existente de foreign key diferida.
DIS-190 agrega el handler público de eliminación, la limpieza explícita de hijos, un
incremento de versión para todo el servidor y un intent permissions_changed por cada eliminación
confirmada con las claves de payload requeridas server_id, access_version, actor_id y
changed_at en UTC. Estos cambios no agregan declaración de esquema ni migración,
dependencia, variable de entorno ni UI de cliente; el productor del evento no agrega ningún
consumer de cambios de permisos. DIS-194 agrega cobertura enfocada de esquema, router, servicio,
PostgreSQL y Gateway aislado para el listado acotado de miembros por rol. No
agrega migración, dependencia, variable de entorno, evento, cambio de versión de acceso
ni UI de cliente. DIS-277 agrega las dos rutas de miembros de solo lectura, sus esquemas
acotados y su comportamiento de snapshot, y cobertura del contrato de Gateway. No agrega
migración, dependencia, variable de entorno, cambio en las respuestas de mutación ni parser
de App.

## Consecuencias y compatibilidad

Este contrato v1 hace que el objeto de rol y las reglas de autoridad compartidas sean reutilizables
entre las operaciones de roles, a la vez que registra el transporte de asignaciones implementado
junto con los detalles específicos de cada operación. Los miembros ordinarios pueden mostrar nombres de roles,
posiciones, nombres de permisos explícitos, versiones y el estado actual de rol por defecto.
Los gestores de roles autorizados pueden enumerar los IDs de los miembros actuales y leer las páginas de
asignaciones explícitas y la presentación completa a nivel de servidor de un miembro. DIS-194
implementa el listado de los miembros asignados a un rol. Las nuevas lecturas no agregan hook,
pantalla ni cambio de parser en App; los consumidores deben seguir el traspaso de revisiones sin pérdida
descrito arriba.

El techo de permisos evita tratar manage_roles como una delegación
sin restricciones. Una concesión de gestor más simple y sin restricciones podría permitir que un miembro limitado
otorgue administrator u otro permiso que no tiene. La jerarquía ahora es
autoridad persistida para los techos de reordenamiento, la moderación y la precedencia de overrides
de canal. La membresía owner sigue siendo independiente de las concesiones de rol, mientras que la guarda
específica del propio administrator preserva la regla de aceptación del producto.

Las versiones de rol protegen las ediciones optimistas de una fila de rol, incluidos el reemplazo
de permisos y la eliminación; las versiones de acceso del servidor protegen el orden conservador de
invalidación a nivel de servidor; los cursors de lectura de miembros también detectan
cambios soportados entre páginas. El reemplazo de permisos usa ambos límites
como se describe en el [ADR 0006](0006-role-access-versioning-es.md). El código fuente actual
documenta la creación, las lecturas del catálogo, el reordenamiento de la jerarquía, el listado de miembros por rol, las lecturas de miembros actuales y
del miembro seleccionado, la selección del rol por defecto, el reemplazo de permisos,
la asignación/remoción y la eliminación permitida de roles que no son el por defecto. Los cambios posteriores a este contrato v1
requieren coordinación con los responsables de los endpoints y con los consumidores directos de App
antes de publicar una forma o regla de autorización incompatible.

## Compatibilidad del permiso de reacciones

`add_reactions` es una concesión explícita introducida por la migración `0011_add_reactions`;
ni los roles existentes ni las concesiones base de bootstrap/roles nuevos la reciben automáticamente.
La forma del objeto de rol no cambia. La presentación de miembros agrega `eligibility.add_reactions`
y permite la unión completa de concesiones explícitas de once nombres; la elegibilidad sigue sin
autorizar un canal o una mutación en particular. Los atajos actuales de owner/administrador
aplican, y los miembros ordinarios requieren visibilidad más la concesión de reacciones independiente.
Los silenciamientos temporales siguen restringiendo solo `send_messages` y `speak`.

Los validadores existentes de App rechazan nombres de permisos desconocidos. DIS-322 se encarga de aceptar
`add_reactions` en los contratos compartidos de rol/miembro de Web/Android antes de que la nueva concesión
se asigne en comunidades usadas por esos clientes. La implementación de Servers puede
salir de forma independiente; un nuevo control en el editor de permisos de roles sigue siendo trabajo aparte.

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro; la decisión de arriba no cambia._

**Registrada** marca una opción que este registro o un documento vinculado ya rechaza;
el motivo se toma de allí. No se agrega aquí ninguna opción comparable fuera del
registro.

- **Registrada — `manage_roles` como delegación sin restricciones.** Un miembro limitado
  podría entonces otorgar `administrator` u otro permiso que no tiene. El
  techo de concesiones lo impide ("Consecuencias y compatibilidad").
- **Registrada — la posición en la jerarquía como segunda regla de autorización para cada
  operación.** Solo el comando de reordenamiento usa la posición, porque allí la posición es el
  estado que se administra y cambia la precedencia de las reglas de canal
  ("Autoridad de administración de roles").
- **Registrada — una prohibición general de cambiar roles en la propia membresía.** Las
  reglas de mismo servidor, membresía, autoridad y techo de concesiones ya aplican; solo
  el reemplazo de permisos tiene la guarda del propio administrator.
- **Registrada — autoridad a partir del nombre o la posición de un rol, el ID del usuario creador,
  el estado de staff de la plataforma, la admisión por Gateway o una sugerencia del cliente.** Ninguno de ellos
  establece autoridad de gestión de roles; la propiedad es el
  `owner_membership_id` actual y las concesiones son explícitas ("Gateway y propiedad de los
  servicios", "Modelo actual verificado").
- **Registrada — aplicar un rol por defecto recién seleccionado a los miembros existentes.**
  El rol por defecto se asigna solo a las uniones posteriores; la selección no reescribe ninguna
  asignación actual ("Modelo actual verificado" y
  [ADR 0006](0006-role-access-versioning-es.md)).
- **Registrada — cursors firmados.** El servicio no agrega firma ni secreto porque
  cada request reautoriza al actor y valida el alcance del cursor ("Autoridad de
  lectura, cursors y representación de revisiones").
- **Registrada — un lock del roster o snapshot congelado mantenido entre páginas.** Las páginas son
  lecturas keyset actuales; las verificaciones de revisión detectan cambios versionados y un
  ancla desaparecida obliga a reiniciar ("Límites de snapshot y completitud").

El código fuente cambió desde que se escribió este registro, sin cambiar la decisión:
ahora existen overrides de roles por canal con reglas de denegación
([ADR 0011](0011-channel-role-overrides-es.md)), por lo que "No hay filas de denegación ni
overrides de canal" en "Modelo actual verificado" describe el modelo anterior.
