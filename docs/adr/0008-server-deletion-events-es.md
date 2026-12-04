> Traducción al español de [`0008-server-deletion-events.md`](0008-server-deletion-events.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# 0008: Barrera y entrega de la eliminación terminal de servidores

## Contexto

Eliminar un servidor afecta datos de los que son dueños tres servicios: Servers,
Communications y Notifications. La eliminación debe tener efecto de inmediato y
nunca debe dejar un servidor parcialmente eliminado con apariencia de activo; sin
embargo, no puede depender de que los tres servicios estén disponibles en una
sola solicitud. Los escritores de la comunidad siguen funcionando mientras se
commitea la eliminación, así que no se debe colar la inserción de un canal o de
una categoría después de la limpieza. La fila raíz del servidor también lleva la
idempotencia de creación y la referencia la foreign key del outbox, así que
simplemente borrarla no es gratis.
Tanto el staff de la plataforma como los owners de comunidades necesitan la
operación, con una confirmación explícita del nombre y una forma segura de
recuperar una respuesta perdida.

## Decisión

El comando de staff, la [API de owner](#api-de-owner-v1), la recuperación privada
y el flujo de purga durable que se describen abajo están implementados. Servers es
dueño de la autorización y del progreso de la operación; las decisiones
compartidas sobre el ciclo de vida del cliente pertenecen al contrato de App.

`DELETE /api/v1/servers/{server_id}` reutiliza el actor administrativo validado
para DIS-241. Servers autoriza al staff global antes de la persistencia y requiere
el nombre actual del servidor, respetando mayúsculas y minúsculas, en
`confirm_server_name`. La propiedad de la comunidad y las concesiones de roles
nunca autorizan esta operación.

La transacción PostgreSQL que acepta la operación toma el lock de la raíz activa
del servidor, avanza su `access_version`, registra `deleted_at` y el actor de
staff, limpia la referencia al ícono y los punteros de owner y de predeterminado,
y quita todos los hijos operativos de los que es dueño Servers:
canales, categorías, roles y permisos, membresías y asignaciones,
silenciamientos, bans, transferencias de propiedad, invitaciones, tombstones de
canales anteriores y filas obsoletas del outbox. Conserva solo la raíz de
auditoría del servidor, que no se puede restaurar, una operación
`server_deletions` y una fila `servers.server_deleted.v1` en el outbox. Todos
los escritores de comunidad soportados toman el mismo lock de la raíz activa, así
que un escritor o bien commitea antes de esta transacción y queda incluido en su
limpieza, o bien continúa después y observa la barrera terminal.

El envelope de origen tiene un UUID de outbox estable:

```json
{
  "id": "<deletion-event-uuid>",
  "type": "servers.server_deleted.v1",
  "occurred_at": "<UTC-date-time>",
  "payload": {
    "server_id": "<server-uuid>",
    "access_version": 9,
    "requested_by_user_id": "<staff-user-uuid>",
    "requested_at": "<UTC-date-time>"
  }
}
```

Communications y Notifications borran solo los datos de los que son dueños y
publican estos receipts separados a través de `discordia.events`:

- `communications.server_history_deleted.v1` lleva `server_id`,
  `deletion_event_id` y `purged_at`.
- `notifications.server_state_deleted.v1` lleva `server_id`, `source_event_id`
  y `completed_at`.

Servers acepta un receipt solo cuando su servidor y su evento de origen coinciden
con la operación y la fila del outbox conservadas. La entrega duplicada preserva
el primer timestamp del servicio dueño. La operación recibe `completed_at` solo
después de que ambos servicios dueños confirmaron.

## Por qué

Llamar a bases de datos ajenas desde la solicitud administrativa podría exponer un
servidor como activo después de una eliminación parcial y haría que la
disponibilidad dependiera de tres servicios.
La transacción local es la barrera de autoridad inmediata; el outbox y los
receipts hacen que la limpieza remota sea durable y reintentable de forma
independiente.

Una raíz conservada con apariencia de activa y sin un lock de mutación compartido
permitiría que la inserción de un canal o de una categoría se commiteara después
de la limpieza. Borrar físicamente la raíz descartaría la idempotencia de creación
y obligaría a debilitar la foreign key existente del outbox.
La raíz terminal más un único lock compartido preserva ambas restricciones y a la
vez impide nuevos hijos operativos. Ningún camino de código limpia `deleted_at` ni
recrea su grafo.

## Falla y recuperación

- Una falla del broker deja pendiente la fila estable del outbox. El publisher
  reintenta con backoff acotado y el mismo UUID de evento.
- Los receipts inválidos o incompatibles van a la dead-letter queue existente de
  Servers. Las fallas transitorias de la base de datos vuelven a encolar el
  mensaje; Servers confirma (ack) solo después de que se commitea su transacción
  de receipt.
- Un reintento HTTP con el mismo nombre devuelve la operación conservada y el UUID
  del evento. Una confirmación que no coincide sigue siendo `409`, incluso después
  de que la eliminación se completó.
- El descubrimiento de staff y todos los caminos de acceso de miembros e internos
  excluyen las raíces terminales.
  Reintentar la solicitud de creación original devuelve `410`; no puede restaurar
  el servidor.
- Se quita la referencia al ícono, pero esta operación no borra los bytes en el
  proveedor. El manejo existente de huérfanos en el almacenamiento inmutable sigue
  siendo un asunto separado del proveedor.
- Deployá los consumers de Communications y Notifications y declará sus colas
  antes de habilitar el productor de Servers. Aplicá la migración
  `0008_server_deletion` antes de la nueva imagen de Servers. Una vez que se
  conserva alguna eliminación, el downgrade se rechaza deliberadamente; reparalo
  hacia adelante con la nueva versión en lugar de limpiar barreras, receipts o
  historial.

<a id="agreed-owner-api-v1--awaiting-dis-310"></a>

## API de owner v1

### Transporte y confirmación explícita

Los clientes llaman solo a Gateway. El nuevo comando de owner es
`POST /api/v1/servers/{server_id}/deletion`; la recuperación es un
`GET /api/v1/servers/{server_id}/deletion` sin cuerpo. Ambos usan el prefijo
protegido existente de Servers, así que no hace falta ningún cambio de ruteo en
Gateway. El
`DELETE /api/v1/servers/{server_id}` de staff mantiene su autorización, su
confirmación, su respuesta `202`, su `access_version` numérico y su comportamiento
de repetición administrativa.

El POST de owner acepta exactamente un string JSON requerido:

```json
{"confirm_server_name":"  Study group  "}
```

Reutilizar la semántica de confirmación de `DeleteServerRequest`: la longitud del
string crudo es de 1 a 100 caracteres antes de recortar; rechazar bytes nulos en
cualquier posición, después aplicar `str.strip()` de Python, rechazar contenido
vacío o con caracteres no imprimibles restantes, y preservar mayúsculas y
minúsculas, espacios internos y puntos de código Unicode. No hay case folding ni
normalización Unicode. En consecuencia, el espacio en blanco exterior que acepta
`strip()` se ignora, mientras que un tab o un salto de línea internos son
inválidos. Los campos faltantes/null/que no son string, los campos extra, la
entrada vacía y una longitud cruda excesiva reciben respuestas `422` seguras.
Una solicitud vacía no puede aceptar una eliminación. Cancelar antes del envío no
manda ningún comando. Cancelar la E/S local después del envío no puede revertir un
posible commit en el servidor; mantené ese resultado como incierto hasta que la
recuperación de solo lectura lo establezca.

La confirmación normalizada debe ser igual al nombre del servidor guardado actual
después de adquirir el lock de mutación. Una discrepancia es:

```json
{"detail":"Server name confirmation does not match"}
```

Esto es `409`, no expone un nombre de reemplazo y no hace ningún cambio. Volvé a
leer el servidor actual y pedí otra confirmación explícita; no reemplaces
automáticamente el nombre enviado. La normalización de creación existente y estas
reglas de confirmación son la base. Un futuro escritor de configuración/renombre
acordado en DIS-300 debe tomar el mismo lock del servidor; DIS-302 no agrega un
endpoint de renombre ni una revisión del nombre.

### Autorización y orden

Gateway provee el usuario autenticado actual. Nunca aceptar IDs de actor, IDs de
membresía, flags de staff ni datos de auditoría en el cuerpo. Los nuevos comandos
de owner requieren una membresía actual cuyo ID sea igual al
`owner_membership_id` del servidor activo.
El owner puede tener cero concesiones de roles; `administrator`, `manage_roles`,
los nombres de roles y la autoridad de staff de la plataforma no sustituyen a la
propiedad en la ruta de owner.
Un servidor activo no tiene ni suspensión ni estado de eliminación terminal.

La siguiente matriz describe un POST bien formado antes de la eliminación
terminal:

| Actor / estado del servidor | POST de owner | DELETE de staff existente |
| --- | --- | --- |
| Owner actual, servidor activo, confirmación correcta | `202`, una operación terminal | `403` salvo que también sea staff actual |
| Administrador o gestor de roles actual que no es owner | `403 Current owner required` | `403` salvo que también sea staff actual |
| Miembro común actual | `403 Current owner required` | `403` salvo que también sea staff actual |
| Ex owner que sigue siendo miembro | `403 Current owner required` | `403` salvo que también sea staff actual |
| Ex miembro, usuario ajeno o no miembro | `404 Server not found` | La política de staff se aplica de forma independiente |
| Staff actual que es miembro pero no owner | `403 Current owner required` | Se permite la eliminación confirmada existente |
| Staff actual sin membresía | `404 Server not found` | Se permite la eliminación confirmada existente |
| Servidor suspendido, incluido su owner actual | `404 Server not found` | El staff actual puede eliminarlo |
| Servidor faltante | `404 Server not found` | `404` existente después de la autorización de staff |

Servers debe resolver de nuevo la membresía actual y el owner bajo el lock de
mutación existente que empieza por el servidor, después de cualquier espera y
antes de comparar el nombre o escribir.
No autorizar a partir de indicios de App ni de un snapshot de membresía previo al
lock. Verificar el servidor/la membresía activos antes de reportar la denegación
de owner, y la propiedad antes de comparar el nombre. Los errores esperados del
POST de owner usan exactamente estos cuerpos seguros:

```json
{"detail":"Current owner required"}
```

```json
{"detail":"Server not found"}
```

El primero es `403`; el segundo es `404` para servidores faltantes, suspendidos o
inaccesibles y para no miembros. Las entradas de UUID/cuerpo malformadas son
`422`. Una identidad de usuario de confianza inválida usa el contrato `401`
existente. El GET de recuperación también valida el único header de staff de
confianza, canónico y existente, para decidir el acceso de staff actual; un header
de staff malformado/faltante/duplicado es el `401` existente.
Los errores de sesión/ingreso de Gateway conservan su significado existente.
Todos los nuevos éxitos y los errores esperados de validación, identidad y dominio
de Servers son `Cache-Control: no-store`; las respuestas de error nunca repiten la
confirmación enviada.

Si primero se commitea la aceptación de una transferencia de propiedad, su ex
owner ya no puede iniciar la eliminación: una membresía conservada recibe `403` y
una ausente recibe `404`. Si la eliminación adquiere primero el lock, su commit
quita la transferencia pendiente junto con el grafo; la aceptación de la
transferencia no puede resucitar el servidor. Un renombre commiteado primero de
`Study group` a `Study group II` hace que la confirmación anterior devuelva `409`.
Si la eliminación se commitea primero, un renombre posterior falla contra la
barrera terminal. El contrato confirma el nombre actual, no una revisión
histórica reservada; volver a renombrar al nombre idéntico no genera un conflicto
por sí mismo.

### Resultado y recuperación segura

Un nuevo POST de owner devuelve `202` solo después de que se commitea la
transacción local terminal.
Una repetición terminal exacta y autorizada también devuelve `202`, incluso si la
purga ya se completó. El GET de recuperación devuelve `200`. Ambas rutas nuevas
devuelven la misma representación de la operación, sin envoltorio y de seis
campos:

```json
{
  "server_id":"00000000-0000-4000-8000-000000000025",
  "deletion_event_id":"00000000-0000-4000-8000-000000000302",
  "access_version":"9007199254740993",
  "status":"pending",
  "requested_at":"2026-10-19T21:00:00Z",
  "completed_at":null
}
```

Los UUID son strings; los timestamps son instantes UTC con zona horaria.
`access_version` es un string decimal canónico de `"1"` a
`"9223372036854775807"`: sin signos, ceros a la izquierda, espacios en blanco,
fracciones ni desbordamiento. App debe conservarlo como string o entero sin
pérdida, nunca redondearlo pasando por `Number` de JavaScript. Esta proyección no
cambia el bigint guardado, la respuesta numérica existente de staff ni el payload
numérico del evento. `requested_at` es el instante registrado de la solicitud, no
una afirmación de que la transacción se commiteó exactamente en ese instante.

`status` es exactamente `pending` con `completed_at: null`, o `completed` con un
`completed_at` no nulo que no es anterior a `requested_at`. Estos son los únicos
campos: ningún nombre conservado, IDs de actor, timestamps por consumer ni grafo
operativo. Después de que se commitean ambos receipts correlacionados, la misma
operación puede verse así:

```json
{
  "server_id":"00000000-0000-4000-8000-000000000025",
  "deletion_event_id":"00000000-0000-4000-8000-000000000302",
  "access_version":"9007199254740993",
  "status":"completed",
  "requested_at":"2026-10-19T21:00:00Z",
  "completed_at":"2026-10-19T21:00:08Z"
}
```

El `ServerDeletion.requested_by_user_id` conservado, y no la membresía, autoriza
al solicitante original después de que la limpieza borra `owner_membership_id` y
quita las membresías. No hace falta ninguna búsqueda del owner histórico ni un
nuevo campo de auditoría.

| Actor después de la eliminación terminal | GET de recuperación | Repetición del POST de owner con el nombre conservado coincidente |
| --- | --- | --- |
| Solicitante conservado con una sesión actual válida | `200`, operación estable | `202`, operación estable, sin escrituras |
| Staff actual que no es el solicitante | `200`, operación estable | `404`; usar el DELETE de staff existente para la repetición administrativa |
| Ex owner/miembro que no es ni el solicitante ni staff actual | `404` que no revela información | `404` que no revela información |
| Otro usuario que conoce el UUID del servidor o del evento | `404` que no revela información | `404` que no revela información |
| Sin operación conservada | `404` que no revela información | Evaluar las reglas del comando nuevo para un owner activo |

El GET no tiene cuerpo de solicitud, confirmación de nombre, parámetro de ID de
evento ni efectos secundarios.
El UUID del servidor alcanza para recuperar una respuesta perdida; el UUID del
evento es una identidad de la operación, nunca una credencial bearer. El GET
devuelve el mismo `404 {"detail":"Server deletion not found"}` cuando no hay
operación y ante un acceso no autorizado. No recurre al descubrimiento de
servidores, de membresías ni de listas de staff.

El POST de owner terminal primero verifica la identidad del solicitante
conservado. Los demás actores reciben ese mismo `404` de eliminación que no revela
información antes de cualquier comparación con el nombre conservado; conocer el
nombre no da acceso. Solo el solicitante puede comparar la confirmación con
`server_name` y recibir el `409` de discrepancia existente.
Esto también permite que el solicitante registrado de una eliminación iniciada
por staff repita la operación ya terminal; no otorga autoridad para iniciar una
eliminación de owner.
El DELETE de staff existente sigue permitiendo que cualquier actor de staff
autorizado actualmente repita con el nombre conservado. La autoridad de staff
actual se verifica en cada solicitud; perder el estado de staff quita el acceso al
GET salvo que ese usuario sea el solicitante.

Las solicitudes concurrentes de owner se serializan en la barrera existente del
servidor. Después de no poder tomar el lock activo, volver a leer la operación
conservada para que un duplicado confirmado del mismo solicitante devuelva el UUID
del ganador. Las carreras entre owner y staff conservan una sola operación para el
servidor; el ganador pasa a ser `requested_by_user_id`. Un owner perdedor que no
es ese solicitante no puede descubrir una operación iniciada por staff. El GET
puede devolver brevemente `404` mientras una transacción de aceptación no se
commiteó; esto no prueba que el comando haya fallado.

Por ejemplo, Alice confirma la eliminación, el commit tiene éxito y la respuesta
HTTP se pierde. Después de volver a iniciar sesión como el mismo usuario, puede
hacer explícitamente un GET usando el UUID del servidor, aunque no tenga
membresía. Devuelve la operación pendiente o completada sin enviar otro comando
destructivo. Bob, un ex miembro que no es staff,
recibe solo `404` tanto de la recuperación terminal como de la repetición, incluso
con el nombre anterior. Si la falta de respuesta, datos de éxito malformados o un
`404` dejan a Alice en la duda, el cliente no debe afirmar el éxito ni reenviar el
POST automáticamente. Un nuevo intento separado requiere datos autoritativos
nuevos de owner/servidor y una confirmación explícita.
DIS-303 es dueño del estado detallado, el retiro de callbacks y las reglas de
limpieza de la plataforma.

### Limpieza durable, compatibilidad y rollback

Reutilizar `server_deletion.py`, `server_deletion_repository.py`, la raíz del
servidor conservada y la fila `ServerDeletion`. Una única transacción de
aceptación avanza la versión de acceso una vez, quita el grafo del que es dueño
Servers, registra al solicitante y el nombre conservado, y prepara un evento en el
outbox cuyo UUID es igual a `deletion_event_id`. No hay un nuevo espacio de
nombres de IDs de solicitud, un segundo flujo de purga, un borrado directo en
bases de datos ajenas ni un camino de restauración.

Las formas de transmisión de los eventos/receipts y las colas existentes
descriptas arriba no cambian.
`requested_by_user_id` significa el usuario autenticado que inició la operación,
que ahora puede ser un owner además de staff. Communications lo valida como UUID;
Notifications lo valida como UUID y lo conserva en su barrera. Ningún consumer
consulta la autoridad de staff ni convierte este campo en una decisión de
autorización. Servers es la fuente de la autorización de comandos. Los
comentarios de los consumers que lo describen como un usuario de staff no crean un
requisito de staff en tiempo de ejecución. Las versiones de los eventos no
cambian.

Para la misma operación, el evento de origen sin cambios lleva una revisión
numérica y el UUID de usuario del owner como solicitante:

```json
{
  "id":"00000000-0000-4000-8000-000000000302",
  "type":"servers.server_deleted.v1",
  "occurred_at":"2026-10-19T21:00:00Z",
  "payload":{
    "server_id":"00000000-0000-4000-8000-000000000025",
    "access_version":9007199254740993,
    "requested_by_user_id":"00000000-0000-4000-8000-000000000101",
    "requested_at":"2026-10-19T21:00:00Z"
  }
}
```

Para la operación de ejemplo, el receipt existente de Communications es:

```json
{
  "id":"00000000-0000-4000-8000-000000000226",
  "type":"communications.server_history_deleted.v1",
  "occurred_at":"2026-10-19T21:00:04Z",
  "payload":{
    "server_id":"00000000-0000-4000-8000-000000000025",
    "deletion_event_id":"00000000-0000-4000-8000-000000000302",
    "purged_at":"2026-10-19T21:00:04Z"
  }
}
```

El receipt existente de Notifications usa su propia clave de correlación, que es
distinta:

```json
{
  "id":"00000000-0000-4000-8000-000000000227",
  "type":"notifications.server_state_deleted.v1",
  "occurred_at":"2026-10-19T21:00:08Z",
  "payload":{
    "server_id":"00000000-0000-4000-8000-000000000025",
    "source_event_id":"00000000-0000-4000-8000-000000000302",
    "completed_at":"2026-10-19T21:00:08Z"
  }
}
```

Cualquiera de los dos receipts puede llegar primero; la operación sigue en
`pending`. La entrega duplicada preserva la primera confirmación registrada para
ese servicio dueño, y un duplicado después de completar preserva `completed_at`.
Solo los dos receipts que coinciden en `server_id` y en el UUID del evento de
origen pueden completar la operación. Un receipt desconocido o de un origen
equivocado se rechaza por el camino de dead-letter existente; no se trata como
progreso de otro servidor. Servers registra horarios locales de confirmación al
procesar el receipt; no copia los horarios del payload a su auditoría.

Por ejemplo, RabbitMQ no está disponible después del commit local. El POST igual
devuelve `202 pending`, la comunidad queda terminal y la fila estable del outbox
sigue siendo reintentable. Más tarde el publisher entrega ese mismo UUID.
Notifications puede terminar primero mientras Communications reintenta; el GET
sigue en pending hasta que se commitean ambas transacciones de receipt. Las
confirmaciones del publisher y las señales WebSocket `server_deleted` no son
evidencia de una purga completa. Un POST confirmado o un GET autorizado de la
operación establece la ausencia terminal local y permite retirar ese espacio de
trabajo; solo una operación `completed` validada permite mostrar la purga remota
completada.

Este contrato no requiere ninguna variable de entorno, dependencia, migración de
esquema/índices ni nueva notificación en tiempo real. Los campos de auditoría
existentes también permiten recuperar operaciones de staff antiguas sin backfill.
Deployá las nuevas rutas antes de que los clientes las usen; preservá el requisito
actual de deployar los consumers antes que el productor. Hacer rollback del código
del endpoint quita la disponibilidad de owner/estado sin deshacer raíces
terminales, purgas, auditoría, receipts ni trabajo pendiente del outbox. Nunca los
limpies para restaurar la disponibilidad: la recuperación después de una
eliminación es solo hacia adelante.

### Verificación

Los tests de política de eliminación, HTTP y PostgreSQL cubren la proyección
estricta de respuestas, las regresiones de staff, la recuperación privada
conservada, la correlación de receipts y las carreras por el lock del servidor.
`bash scripts/validate.sh` ejecuta todas las verificaciones de Servers contra una
base de datos de test aislada. El runner descartable
`scripts/assert-owner-server-deletion-contract.sh ENV_FILE COMPOSE_FILE`
usa sesiones reales de Users, Gateway, RabbitMQ y ambos consumers para probar la
aceptación local durante una caída del broker, la purga eventual, la finalización
correlacionada y la preservación de una comunidad vecina. Registra las revisiones
del código fuente usadas.
La secuencia canónica se mantiene en la
[arquitectura de Servers](../architecture.md#administrative-and-owner-server-deletion).

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro; la decisión anterior no cambia._

**Registrada** marca una opción que este registro o un documento enlazado ya
rechaza; el motivo se toma de ahí. No se agrega acá ninguna opción comparable que
esté fuera del registro.

- **Registrada — borrar los datos de los otros servicios desde la solicitud
  administrativa.** Llamar a bases de datos ajenas podría exponer un servidor como
  activo después de una eliminación parcial y haría que la disponibilidad
  dependiera de tres servicios ("Por qué").
- **Registrada — mantener una raíz con apariencia de activa sin un lock de
  mutación compartido.** La inserción de un canal o de una categoría podría
  commitearse después de la limpieza ("Por qué").
- **Registrada — borrar físicamente la fila raíz del servidor.** Descartaría la
  idempotencia de creación y obligaría a debilitar la foreign key del outbox
  ("Por qué").
- **Registrada — un nuevo espacio de nombres de IDs de solicitud, un segundo flujo
  de purga, un borrado directo en bases de datos ajenas o un camino de
  restauración para la API de owner.** La ruta de owner reutiliza el servicio de
  eliminación existente, la raíz conservada, la fila de la operación y el evento
  ("Limpieza durable, compatibilidad y rollback").
- **Registrada — reenviar automáticamente el POST destructivo después de una
  respuesta perdida.** La recuperación es un GET de solo lectura por UUID del
  servidor; el cliente no debe afirmar el éxito ni reenviar sin datos nuevos y una
  confirmación explícita ("Resultado y recuperación segura").
- **Registrada — el UUID del evento de eliminación como credencial bearer para la
  recuperación.** Es una identidad de la operación; la recuperación la autoriza el
  solicitante conservado o la autoridad de staff actual.
- **Registrada — una búsqueda del owner histórico o un nuevo campo de auditoría
  para autorizar la recuperación.** El `ServerDeletion.requested_by_user_id`
  conservado alcanza una vez que se quitan las membresías.
- **Registrada — la confirmación del publisher o la señal WebSocket
  `server_deleted` como prueba de la purga.** Solo los dos receipts
  correlacionados completan la operación.
- **Registrada — el downgrade o la restauración como rollback.** Una vez que se
  conserva una eliminación, el downgrade se rechaza y la recuperación es solo
  hacia adelante ("Falla y recuperación").

## Consecuencias

- La eliminación es terminal. La raíz conservada bloquea todos los caminos de
  acceso de miembros, de descubrimiento de staff e internos, y ningún camino de
  código restaura el servidor; reintentar la solicitud de creación original
  devuelve `410`.
- La aceptación solo prueba la barrera local. La operación sigue en `pending`
  hasta que se commitean los dos receipts coincidentes de los servicios dueños; la
  confirmación del publisher y la señal WebSocket `server_deleted` no son
  evidencia de purga.
- La limpieza remota es al menos una vez. Una caída del broker deja pendiente la
  fila estable del outbox, y el mismo UUID de evento puede entregarse otra vez.
- Se limpia la referencia al ícono, pero esta operación no borra los bytes en el
  proveedor.
- El orden de deploy es fijo: los consumers y sus colas antes que el productor, y
  la migración antes de la nueva imagen de Servers. Una vez que se conserva una
  eliminación, el downgrade se rechaza y la recuperación es solo hacia adelante.
