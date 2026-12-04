> Traducción al español de [`0010-server-settings-contract.md`](0010-server-settings-contract.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# Contrato HTTP y de consistencia en vivo de la configuración del servidor v1

Estado: contrato v1 aceptado. Están implementados los guardados HTTP atómicos de
nombre/ícono/banner, la publicación de la configuración por el outbox y la
compatibilidad con la admisión de navegación. La entrega de la configuración por
socket y la integración con las plataformas siguen pendientes. Este documento
es normativo para la capacidad completa; la [guía de implementación](../server-settings.md)
y el OpenAPI actual describen la etapa disponible. No habilites clientes que esperen
el contrato en vivo completo antes de que sus consumers y la integración con las
plataformas estén disponibles.

Servers es dueño de la configuración, la autorización, las revisiones y el outbox
transaccional. App Shared es dueño del mapeo de transporte, el estado de los
borradores y la reconciliación de observaciones; Web y Android son dueños de la
presentación y de la integración con archivos/ciclo de vida de cada plataforma.
Communications entrega invalidaciones autorizadas por membresía, no datos de
configuración. Gateway conserva el ruteo y la aplicación de sesiones. Notifications
no tiene consumer.

## Contexto

El owner o un administrador de un servidor edita su nombre, ícono y banner, y cada
miembro ve esos metadatos en listas, barras laterales y vistas abiertas, incluidos
servidores que no abrió. Dos editores pueden guardar al mismo tiempo, así que un
guardado desactualizado no debe sobrescribir uno más nuevo ni descartar un borrador
sin guardar. Las imágenes de reemplazo se suben a un proveedor externo, fuera de la
base de datos, y la autoridad, la propiedad o el propio servidor pueden cambiar
durante esa subida. El watch de navegación existente cubre un
servidor por socket y sigue revisiones de acceso, así que no puede transportar
revisiones de configuración independientes para muchos servidores visibles.

## Decisión y límites existentes

El refresco en vivo cubre cada entrada de servidor visible, incluido un servidor no
abierto en una barra lateral. Los guardados rechazan revisiones desactualizadas, y un
guardado remoto preserva los borradores modificados (dirty) hasta una recarga
explícita. La recarga sola no puede satisfacer este comportamiento en vivo.
El watch de navegación actual tiene un servidor por socket y usa revisiones de acceso;
la configuración necesita revisiones independientes y múltiples alcances (scopes).

Reutilizá el fence de mutación server-first existente, las sesiones con alcance de
operación, las lecturas de navegación de miembros, el almacenamiento inmutable de
imágenes, el outbox de comunidad, las colas de Communications por instancia y el
`/ws` autenticado de Gateway. No reinterpretes
`access_version`, `order_version` ni `servers.permissions_changed.v1` como metadatos.
El [contrato de navegación](https://github.com/discordia-is2/discordia-infra/blob/main/docs/contracts/server-navigation-v1.md)
existente sigue gobernando la visibilidad de canales y su watch separado.

El [contrato de media/datos](../contracts/server-settings-media-v1.md) hermano,
a cargo de DIS-301, define los datos de banner almacenados, la validación de media
decodificada, la entrada/recorte de imágenes, los límites del proveedor, el
esquema/readiness y el rollback de la migración. Ese perfil y este contrato HTTP/en
vivo deben revisarse juntos y coincidir antes de que empiece la implementación
dependiente.
Este documento es dueño de los paths de endpoints, los envoltorios/acciones HTTP, la
autorización, los nombres y la consistencia en vivo; el hermano no debe definir un
segundo transporte de configuración.

## Interfaz HTTP protegida

Los clientes llaman solo a Gateway. Gateway aporta la identidad autenticada a partir
de la sesión actual de Users; los campos de la request nunca aportan actor, owner,
condición de staff, URL de imagen, identidad del proveedor ni headers de confianza.
Los paths son:

| Método y path                                | Request                                 | Éxito                                          |
| -------------------------------------------- | --------------------------------------- | ---------------------------------------------- |
| `GET /api/v1/servers/{server_id}/settings`   | Sin body, sin campos de query           | `200`, configuración completa                  |
| `PATCH /api/v1/servers/{server_id}/settings` | JSON estricto o multipart (ver abajo)   | `200`, configuración completa ya commiteada    |

`server_id` es un UUID. Todo éxito y todo error esperado de validación, identidad o
dominio propio de Servers usa `Cache-Control: no-store`. Gateway conserva sus
errores existentes `invalid_session`, `session_validation_unavailable` y de ingreso.
Una identidad de confianza malformada conserva `401 {"detail":"Invalid user identity"}`.

### Respuesta completa y revisiones

GET y PATCH devuelven exactamente esta forma sin envolver; las URL son ejemplos, no subidas:

```json
{
  "server_id": "7a4e1543-7718-469d-8a54-28d19950ac71",
  "name": "Study Group",
  "icon_url": "https://images.example.test/server/icon-a.png",
  "banner_url": null,
  "settings_version": "7"
}
```

Los cinco campos son obligatorios. Las URL son referencias administradas por el
servidor o null. La revisión es un string JSON decimal canónico de `"1"` a
`"9223372036854775807"`: sin signos, ceros a la izquierda, espacios en blanco, cero,
fracción, valor numérico JSON ni desborde. Preservala como string o como entero sin
pérdida; nunca la pases por `Number` de JavaScript. Una fila nueva/heredada empieza
en 1, según lo especifican DIS-301/DIS-304. Las revisiones de acceso, de orden y de
roles no cambian.

### Matriz de request y de campos/acciones

JSON acepta exactamente `settings_version` (obligatorio), `name` opcional,
`icon_action` opcional y `banner_action` opcional. Multipart acepta esas mismas
partes de texto y las partes binarias opcionales `icon` y `banner`. Cada nombre de
parte aparece como máximo una vez; las revisiones en multipart son texto literal,
sin las comillas de un string JSON. Solo se admiten `application/json` y
`multipart/form-data`. Un tipo de media no admitido devuelve
`415 {"detail":"Expected a JSON or multipart settings request"}`.

| Entrada                                                                       | Significado y validación                                                          |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `name` omitido                                                                | Preserva el nombre actual.                                                        |
| `name` presente                                                               | String estricto; se normaliza/valida según lo indicado abajo. Null nunca elimina un nombre. |
| Acción de imagen omitida o `"keep"`                                           | Preserva la referencia; se prohíbe un archivo correspondiente.                    |
| Acción de imagen `"remove"`                                                   | Pone la referencia en null; se prohíbe un archivo correspondiente.                |
| Acción de imagen `"replace"`                                                  | Solo multipart; se requiere exactamente un archivo correspondiente no vacío.      |
| Acción null/desconocida, entrada de URL, campo extra, parte/clave duplicada   | Se rechaza con 422; no se persiste ninguna configuración.                         |

Aplicá las reglas de imagen de forma independiente al ícono y al banner. JSON no
puede reemplazar una imagen; los strings que contienen paths de archivos, URL o la
palabra `null` no son partes de archivo.
Rechazá un archivo sin acción de reemplazo y una acción de reemplazo sin su archivo.
Las entradas Blob de Web y URI/File de Android se mapean a esta misma representación
de cable en los adaptadores multipart existentes de cada plataforma; una URI nativa
nunca se envía como JSON.

Ejemplo de nombre/eliminación:

```json
{
  "settings_version": "7",
  "name": "  Study Group  ",
  "banner_action": "remove"
}
```

Esto preserva el ícono. El siguiente inventario de partes multipart reemplaza ambas
imágenes y el nombre en un solo guardado; los bytes reales de los archivos siguen DIS-301:

```text
Content-Type: multipart/form-data; boundary=settings-example

--settings-example
Content-Disposition: form-data; name="settings_version"

7
--settings-example
Content-Disposition: form-data; name="name"

Study Group
--settings-example
Content-Disposition: form-data; name="icon_action"

replace
--settings-example
Content-Disposition: form-data; name="banner_action"

replace
--settings-example
Content-Disposition: form-data; name="icon"; filename="icon.png"
Content-Type: image/png

<valid icon bytes, omitted from this illustrative inventory>
--settings-example
Content-Disposition: form-data; name="banner"; filename="banner.png"
Content-Type: image/png

<valid banner bytes, omitted from this illustrative inventory>
--settings-example--
```

El inventario no es una request de imagen literalmente válida. No fijes manualmente
el boundary multipart del navegador; lo construye la plataforma.

### Normalización exacta del nombre

Coincidí con el `CreateServerRequest.name` actual de `community/schemas.py`,
incluido su orden, en lugar de adoptar las reglas de nombres de roles:

1. Exigí un string de 1–100 code points Unicode **antes** del recorte.
2. Rechazá un byte nulo en cualquier parte de ese string original.
3. Aplicá `str.strip()` de Python al espacio en blanco exterior; rechazá un resultado vacío.
4. Exigí que cada code point restante cumpla `str.isprintable()` de Python;
   rechazá los retornos de carro, saltos de línea y tabulaciones restantes.

Preservá las mayúsculas y el espaciado interno imprimible. Los nombres no son únicos.
Por ejemplo, `"  Study Group  "` almacena `"Study Group"`, el `"Study\nGroup"` interno
falla, y un salto de línea/tabulación exterior se elimina según la regla de creación existente.
Una entrada de 101 code points falla aunque el recorte la acortaría. Los clientes deben
coincidir con el conteo de code points Unicode y con la semántica de espacio en
blanco/imprimibilidad, no con la longitud UTF-16 de JavaScript ni con una regla más
estrecha solo ASCII. No cambies la validación de creación como parte de la
implementación de la configuración.

## Autoridad, ciclo de vida y orden de las transacciones

GET y PATCH requieren una membresía actual en un servidor activo y que esa
membresía sea `owner_membership_id` o tenga `administrator` en la unión actual de
sus grants explícitos de roles asignados. La selección del rol por defecto no es una
asignación implícita. No existe un permiso `manage_server`. `manage_roles`,
`manage_channels`, los nombres de roles, la jerarquía, la identidad del creador y la
condición de staff de la plataforma son insuficientes. No se requiere un grant de
`view_channels`. Un silenciamiento (mute) no retira la autoridad sobre la configuración.

Los servidores inexistentes, suspendidos o terminales y los no miembros reciben
`404 {"detail":"Server not found"}`. Un miembro actual sin autoridad sobre la
configuración recibe `403 {"detail":"Missing required permission"}`. Autorizá antes
de comprobar una revisión almacenada o de revelar la configuración. La validación
estructural puede rechazar primero una entrada malformada, pero no debe realizar
descubrimiento de recursos.

GET usa una única transacción repeatable-read de solo lectura para membresía,
autoridad, configuración y revisión, reutilizando la disciplina existente de lectura
de navegación/miembros. La respuesta es una observación, no un lease para un guardado futuro.

Para guardados sin archivos de reemplazo, adquirí y refrescá la raíz del servidor
activo, después leé la membresía/el owner/los grants actuales y compará la revisión
de configuración enviada. El fence server-first debe serializarse con la aceptación
de la propiedad, la revocación de asignaciones/grants, la salida/ban de la
membresía, la suspensión y la eliminación. No reutilices hechos cargados antes de
esperar el lock.

Para guardados con reemplazo:

1. Parseá la request completa y aplicá la validación acotada de entrada/decodificación
   de DIS-301 antes de cualquier subida al proveedor. No subas nada después de un campo inválido.
2. Bajo el fence del servidor, comprobá el ciclo de vida activo, la autoridad actual y
   la revisión; liberá esa transacción y los recursos de sesión antes del I/O externo.
3. Subí los objetos inmutables de reemplazo a través del límite de almacenamiento
   existente de Servers, con las reglas de timeout, cancelación y no sobrescritura de DIS-301.
4. Iniciá la transacción final de la operación, bloqueá/refrescá el servidor y repetí
   las comprobaciones de ciclo de vida, membresía, autoridad y revisión. Ningún grant anterior es un lease.
5. Persistí todos los cambios de nombre/ícono/banner solicitados, un incremento de
   revisión y una intención de outbox de configuración en esa transacción. Devolvé la
   respuesta solo después del commit.

Una eliminación concurrente no puede deshacerse por la finalización tardía de una
subida. Una pérdida de autoridad sobre la configuración ordenada primero hace que
falle la comprobación final; un ex owner que todavía tenga `administrator` de forma
independiente sigue autorizado. Un guardado ordenado primero hace commit antes de
ese cambio. Una falla en la segunda subida o en el commit hace rollback de
todas las referencias de configuración y del nombre. Los objetos subidos pueden quedar
sin referencia, incluso después de una comprobación final desactualizada; no se
introduce ninguna compensación automática, sobrescritura, purga en el proveedor ni
proyecto de limpieza de huérfanos.

Compará la revisión antes de detectar un no-op. Con la revisión actual, los campos
omitidos/keep, la eliminación de una imagen que ya es null o un nombre normalizado
sin cambios devuelven la representación actual completa sin cambiar la revisión,
`updated_at` ni el outbox. Reemplazar una imagen crea una nueva referencia inmutable y
es un cambio real aunque sus bytes coincidan con los de la imagen anterior. Todo
guardado real avanza la revisión una vez, sin importar cuántos campos cambiaron. Las
revisiones de acceso/orden no avanzan. En la revisión máxima, un cambio real devuelve
`409 {"detail":"Server settings version exhausted"}` sin subir ni escribir;
un no-op comprobado sigue siendo válido.

### Ejemplos de errores, conflictos y refresco

| Situación                                                                                                   | Respuesta exacta de Servers                                | Efecto persistido |
| ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ----------------- |
| Nombre en blanco, media inválida, revisión numérica, campo extra/duplicado o acción inconsistente           | `422 {"detail":"Invalid server settings request"}`         | Ninguno           |
| Membresía inexistente/ajena, servidor suspendido o eliminado                                                | `404 {"detail":"Server not found"}`                        | Ninguno           |
| Miembro común actual o miembro que solo es staff                                                            | `403 {"detail":"Missing required permission"}`             | Ninguno           |
| Revisión desactualizada, incluido un guardado por lo demás idéntico                                         | `409 {"detail":"Server settings version conflict"}`        | Ninguno           |
| Proveedor de reemplazo no disponible                                                                        | `503 {"detail":"Server settings uploads are unavailable"}` | Ninguno           |
| Falla del proveedor de reemplazo antes del commit final                                                     | `502 {"detail":"Server settings upload failed"}`           | Ninguno           |

Las respuestas de validación nunca repiten los bytes subidos ni entradas sensibles rechazadas.
La validación del cliente puede identificar campos de forma temprana; el 422 seguro del
servidor da feedback de validación global y preserva el borrador. Las fallas
inesperadas de persistencia y las fallas genéricas de Gateway/red no prometen un
resultado de mutación conocido.

Ejemplo de guardado desactualizado: Alice y Bob leen la revisión `"7"`. La request de
nombre/eliminación de Alice de arriba hace commit del nombre `"Study Group"`, el banner
null y la revisión `"8"`.
Para un cambio real, la respuesta exacta PATCH 200 es:

```json
{
  "server_id": "7a4e1543-7718-469d-8a54-28d19950ac71",
  "name": "Study Group",
  "icon_url": "https://images.example.test/server/icon-a.png",
  "banner_url": null,
  "settings_version": "8"
}
```

El `{"settings_version":"7","name":"Old Draft"}` de Bob devuelve la respuesta de
conflicto; no se guarda ninguno de los campos de Bob. Incluso reenviar la request
idéntica de Alice con `"7"` genera conflicto. Un reintento comprobado con `"8"` y los
mismos valores es un no-op 200 que devuelve la revisión `"8"`.

Un PATCH 200 en la revisión `"8"` seguido de un GET de navegación fallido significa que
el guardado fue confirmado y que falló el refresco. Conservá los metadatos confirmados y
mostrá feedback de desactualización/lectura; reintentá solo el GET. Un GET posterior
puede devolver legítimamente la revisión `"9"` después de otro guardado. Si la respuesta
del PATCH se perdió, se canceló o llegó malformada, mostrá un resultado incierto,
reconciliá mediante una lectura autorizada nueva y nunca reenvíes automáticamente. La
igualdad con los valores deseados es una observación, no una prueba de qué actor los
commiteó. No hay historial de replay por ID de request.

## Proyecciones de lectura y mapeo en App

Los ítems de la lista para miembros y el `server` anidado existente del detalle
conservan `id`, `name`, `icon_url` y `owner_membership_id`, y agregan `banner_url`
nullable y `settings_version` obligatorio como string decimal. Sus formas y su
paginación existentes se mantienen.
El detalle agrega el booleano de primer nivel `can_manage_server_settings`, calculado
con los mismos hechos actuales de owner/admin que el snapshot de lectura. Los miembros
actuales con cero roles siguen viendo los metadatos del servidor y arrays vacíos de
canales/categorías, como hoy. El listado de staff conserva su forma existente y lee
naturalmente los nombres actuales.

Las entradas JSON/multipart de creación y el envoltorio de acknowledgement/replay
conservan sus campos y su semántica existentes. DIS-301 agrega campos de banner/revisión a
`CreateServerResponse.server` y también a los objetos de servidor de lista/detalle; la
creación no empieza a aceptar un banner ni exige que los clientes envíen una revisión.
El replay lee las referencias/revisión actuales; nunca restaura los valores del momento
de creación. Abrí el detalle después de la creación para obtener la navegación
autoritativa. No parsees los canales iniciales (bootstrap) de la creación como
navegación completa. Los objetos de servidor normales conservan `id`; la
representación completa del endpoint de configuración de arriba usa `server_id`.

Shared mapea los nuevos campos de proyección a `bannerUrl`, `settingsVersion` y
`canManageServerSettings`, junto a los campos actuales de resumen/detalle. Para
backends más viejos, la ausencia de banner significa que no hay banner, la ausencia de
capacidad significa false, y la ausencia de revisión significa no disponible en lugar
de un `"1"` fabricado. Rechazá los campos presentes inválidos y las respuestas de
configuración completa malformadas. Deshabilitá las capacidades de configuración/en
vivo cuando su contrato de backend no esté disponible; la creación existente y las
lecturas comunes de lista/detalle siguen siendo utilizables. Los clientes más viejos
ignoran los campos aditivos.

DIS-307 agrega una superficie de adaptador dedicada de lectura/guardado de configuración
junto a las operaciones existentes de `ServersAdapter`: `readSettings(serverId)` y
`updateSettings(serverId, input)`, que devuelven el resultado completo de configuración
de Shared (`serverId`, `name`, `iconUrl`/`bannerUrl` opcionales, `settingsVersion`). Su
entrada reutiliza los fragmentos `ServerSettingsInput` y `ServerImageOperation` de DIS-301.
Ambos métodos validan en tiempo de ejecución las respuestas no confiables; la
actualización captura su entrada/revisión hasta el acknowledgement o la reconciliación
basada en lectura. Este documento no agrega nuevos exports ni métodos de Shared.

La capacidad es solo de presentación. Entrar al editor obtiene un GET de configuración
nuevo y autorizado, y cada guardado vuelve a autorizar en Servers. Los avisos en vivo
nunca autorizan la edición. Un editor limpio puede reemplazar su línea base con una
lectura nueva de la configuración. Un editor modificado (dirty) conserva sus entradas y
su revisión original cuando llega una observación más nueva, marca el conflicto y
bloquea el guardado hasta una recarga/descarte explícito. Un guardado en curso conserva
su entrada/revisión capturada aun cuando llega un aviso. Una denegación en vivo retira
el estado protegido del editor; el reemplazo de la sesión retira las lecturas, los
guardados, las vistas previas y las observaciones protegidas pendientes.

## Evento de configuración y controles de socket

La nueva routing key y tipo es `servers.settings_changed.v1` en el
`discordia.events` existente. Un guardado real hace commit de una fila de outbox con un
UUID de evento estable; la publicación es posterior, reintentable y al menos una vez. El
payload exacto tiene solo `server_id` y `settings_version`; el envoltorio mantenido
aporta la hora:

```json
{
  "id": "2a7c0df1-5bc3-48d3-94c1-0b771c001002",
  "type": "servers.settings_changed.v1",
  "occurred_at": "2026-10-19T21:00:00Z",
  "payload": {
    "server_id": "7a4e1543-7718-469d-8a54-28d19950ac71",
    "settings_version": "8"
  }
}
```

En el evento no viajan nombres, URL, grants ni listas de destinatarios. El publisher
existente selecciona explícitamente este evento con timestamp solo en el envoltorio, sin
agregar claves de timestamp al payload. Sus mapeos de eventos heredados conservan su
normalización existente de timestamps en el payload. La migración de configuración
admite el tipo; la admisión en el almacenamiento, la publicación y la entrega completa a
los consumers siguen siendo capacidades distintas.

Cada instancia de Communications vincula la nueva key a su cola de revocación durable y
única existente; nunca uses una cola compartida con consumers competidores para la
entrega local por socket. Su coordinador de configuración selecciona solo los alcances
suscriptos locales, valida el envoltorio y vuelve a comprobar en Servers la membresía
activa actual y su encarnación antes de la entrega. Extendé de forma aditiva el éxito
del `POST /internal/v1/server-navigation-access-decisions` interno existente con
`settings_version` como string decimal; mantené sin cambios su revisión de acceso y la
forma existente de la denegación. No se requiere visibilidad de canal ni un grant de
administración de la configuración para observar metadatos. Una revisión no es ni
autoridad de membresía ni un fence de acceso.

### Controles v1 exactos

Usá el subprotocolo de credenciales de Web / handshake bearer nativo existentes en el
`/ws` de Gateway. Ningún control del cliente aporta identidad de usuario/sesión/membresía.
Los controles son objetos estrictos: rechazá campos extra, UUID malformados o contadores
inválidos.

| Dirección | Tipo                              | Exactamente los campos además de `type`      |
| --------- | --------------------------------- | -------------------------------------------- |
| Cliente   | `server.settings.subscribe.v1`    | `server_ids`: 1–100 strings UUID únicos      |
| Cliente   | `server.settings.unsubscribe.v1`  | `server_ids`: 1–100 strings UUID únicos      |
| Servidor  | `server.settings.ready.v1`        | `server_id`, `settings_version`              |
| Servidor  | `server.settings.invalidated.v1`  | `server_id`, `settings_version`              |
| Servidor  | `server.settings.unsubscribed.v1` | `server_id`                                  |
| Servidor  | `server.settings.unavailable.v1`  | `server_id`                                  |

Subscribe agrega alcances en lugar de reemplazar otros; como máximo 500 alcances únicos
activos o pendientes por socket. Comprobá la validez estructural y el tope resultante
antes de cambiar cualquier suscripción. Rechazá todo el lote malformado/por encima del
tope con el frame `error` seguro existente, código `validation_error`. Un subscribe
repetido vuelve a comprobar la admisión y envía ready sin duplicar el alcance.
Unsubscribe es idempotente y confirma cada ID solicitado aunque no estuviera suscripto.
Usá resultados por alcance para un lote válido: los alcances denegados/ausentes/suspendidos/eliminados
reciben el mismo control `unavailable` mientras los demás alcances siguen siendo utilizables.

Registrá los alcances pendientes antes de que la admisión espere y serializá ready antes
de los cambios encolados. La admisión devuelve la revisión de configuración actual; un
evento que compite con ella se bufferea/coalesce a la revisión pendiente más alta. Antes
de un aviso, volvé a comprobar la membresía actual, la encarnación exacta y los fences de
ciclo de vida existentes. Una denegación confirmada retira ese alcance y emite
unavailable, sin revelar el motivo ni cerrar alcances no relacionados. La remoción de la
membresía/revocación de la sesión conservan su comportamiento existente de limpieza de
sockets; la limpieza por suspensión/eliminación también debe incluir las suscripciones de
configuración. Los resultados tardíos no pueden restaurar alcances retirados.

Una falla del proveedor no es una denegación confirmada. Suprimí la entrega, propagá la
falla transitoria a la ruta de reintento existente del consumer durable y reportá un
feedback seguro `error`/`delivery_unavailable` con el `server_id` afectado cuando se conozca.
Los clientes marcan ese alcance como desactualizado y restablecen su línea base
autorizada. Los eventos malformados del broker usan el manejo existente de eventos
fallidos; no pueden crear avisos. Usá como máximo ocho llamadas concurrentes de admisión
de entrega por proceso. Todas las escrituras de socket comparten el lock de escritura
existente y el deadline de cuatro segundos; las escrituras fallidas cierran el socket y
limpian las suscripciones para que la reconexión repare sus observaciones.
La pérdida del consumer/cola local del broker cierra los sockets del feed de configuración
y exige volver a vincular antes de una nueva línea base ready. HTTP sigue siendo utilizable.

### Reconciliación de alcances visibles y ciclo de vida

App Shared es dueño de un coordinador de metadatos con alcance de sesión y de las
observaciones compartidas que usan las listas, las barras laterales y las vistas abiertas
de detalle/canal. Observá la unión de todos los IDs de servidores renderizados más el
servidor seleccionado, deduplicados entre consumers.
Quitá un alcance solo cuando su último consumer visible lo libera. Enviá lotes de
100; particioná más de 500 alcances en sockets adicionales, cada uno con su propio
conjunto acotado de alcances. No omitas silenciosamente entradas visibles ni enumeres
todas las membresías del usuario solo para suscribirte.

Ready se compara contra la revisión de configuración de una observación HTTP autoritativa.
Una observación igual o más nueva puede reutilizarse; de lo contrario, emití el GET de
detalle existente. Una invalidación más nueva que la observación marca el alcance como
dirty y solicita ese GET. Compará las revisiones sin pérdida e ignorá los avisos
duplicados/más viejos.
La respuesta de detalle actualiza juntos los metadatos coincidentes del resumen, la barra
lateral y la vista abierta; no usa los metadatos en lugar de la autorización de canales.
Nunca permitas que una respuesta más vieja de lista/detalle sobrescriba una revisión
confirmada u observada más nueva.

Serializá las lecturas por alcance con como máximo ocho refrescos concurrentes en todo el
coordinador. Un aviso durante una lectura activa un único flag de seguimiento. Si una
respuesta es más vieja que la revisión solicitada más alta, mantené el alcance como dirty
y reconciliá; no lo marques como actual a partir de ese snapshot anterior. Preservá la
paginación/los cursors de la lista al reemplazar un resumen coincidente. No reemplaces
automáticamente el borrador de un editor dirty con la observación compartida. Un guardado
exitoso fusiona inmediatamente su acknowledgement completo y después reconcilia la
navegación de forma independiente.

Ante una falla temporal de HTTP/socket, conservá los metadatos con feedback de
desactualización y ofrecé reintentar la lectura. Un unavailable/404 confirmado quita ese
alcance protegido de las observaciones visibles y del estado del editor. Las pestañas
ocultas de Web y Android en segundo plano retiran las conexiones del feed; volver/enfocar
establece una admisión nueva y reconcilia los alcances visibles. La renovación del token
reemplaza la conexión y la línea base sin cambiar la identidad de guardado de la misma
sesión; el reemplazo por logout/login retira las generaciones viejas.
Reutilizá las demoras de reconexión de socket de la navegación, de 1, 2, 4 y luego 30
segundos, y el deadline de ready de diez segundos. Estos timers reconectan sockets; nunca
hacen polling HTTP.

Los cambios commiteados en condiciones normales refrescan todas las entradas visibles sin
acción del miembro. La publicación/entrega y la descarga de imágenes son asincrónicas: no
hay promesa de latencia cero ni de entrega acotada durante fallas del broker/proveedor/red.
Un socket conectado no prueba que el publisher se haya puesto al día. Las lecturas por
foco/reconexión/manuales siguen siendo caminos de recuperación, y los eventos demorados
provocan lecturas actuales en lugar de restaurar valores viejos. Los metadatos en vivo
son independientes de los gates y contadores de no leídos.

```mermaid
sequenceDiagram
    actor Admin
    participant Gateway
    participant Servers
    participant DB as Servers PostgreSQL
    participant Broker as Existing RabbitMQ
    participant Comms as Each Communications instance
    participant App as Shared Web / Android observations
    App->>Gateway: /ws settings subscribe for visible server IDs
    Gateway->>Comms: Trusted session and scope request
    Comms->>Servers: Current membership/incarnation/revision admission
    Comms-->>App: Per-scope ready, then queued invalidations
    Admin->>Gateway: PATCH settings with observed revision and actions
    Gateway->>Servers: Trusted actor, strict settings request
    Note over Servers,DB: Replacement uploads use precheck, release, upload, final fenced recheck
    Servers->>DB: Commit all settings, revision and one outbox intent
    Servers-->>Admin: 200 complete committed settings
    Servers->>Broker: Retryable servers.settings_changed.v1
    Broker->>Comms: Durable copy to every instance
    Comms->>Servers: Recheck subscribed membership incarnation
    Comms-->>App: Content-free settings invalidated revision
    App->>Gateway: Existing detail GET for changed scope
    Gateway->>Servers: Fresh membership-authorized read
    Servers-->>App: Current settings projection
    Note over Admin,App: Merge visible metadata, retain dirty drafts, failed refresh never resends PATCH
```

## Responsabilidad de la entrega, compatibilidad y evidencia

| Responsable / issue                                   | Implementación y evidencia requeridas                                                                                                                                                                 |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Servers DIS-304 + DIS-301                             | Esquema de banner/revisión, vocabulario de eventos/readiness, proyecciones aditivas y limpieza de referencias terminales; migrar las filas viejas sin cambiar los contratos de creación existentes.    |
| Servers DIS-305                                       | GET y guardado de nombre para owner/admin, política de snapshot/fence, conflictos/no-ops, revisión/outbox atómicos y revisión en la admisión interna.                                                 |
| Servers DIS-306                                       | Multipart/eliminación coordinados, dos fases de autorización y guardado atómico de media/nombre; evidencia de fallas de proveedor/commit/carreras.                                                    |
| App DIS-307                                           | Tipos/adaptadores de runtime, estado compartido de borradores/recuperación, coordinador de metadatos de alcances visibles y fusión sin pérdida.                                                        |
| App DIS-308                                           | Bindings de Web y Android, presentación visible de lista/barra lateral/detalle y aceptación en las dos plataformas; el editor de media sigue DIS-301.                                                |
| Communications DIS-319 | Nuevo binding de eventos, parseo de la admisión interna, controles de socket multialcance, limpieza de ciclo de vida y entrega multiinstancia. Requerido antes de la aceptación en vivo. |

Deployá el esquema compatible/el soporte de revisión en Servers antes de habilitar los
clientes de configuración; deployá todos los consumers de Communications antes de que se
habilite la producción de eventos de configuración. Las implementaciones de solo nombre y
de media deben respetar un único contrato, no exponer como completo un guardado
implementado parcialmente. Acá no se especifica ningún feature flag nuevo: coordiná el
rollout de productor/cliente para que los consumers requeridos estén presentes.
Los clientes viejos mantienen las lecturas comunes; un Communications viejo no puede
proveer la entrega en vivo de la configuración. Revertir el cliente elimina el refresco
proactivo de metadatos. Un rollback del backend debe conservar los datos de
configuración/outbox commiteados y respetar los límites de compatibilidad de esquema de
DIS-301; no hagas rollback del esquema como compensación automática.

El parser de admisión actual de Communications acepta una revisión de configuración
opcional por compatibilidad entre Servers viejos y nuevos, pero no implementa los
controles de configuración multialcance, el binding del evento ni la entrega descriptos
arriba. DIS-319 es dueño de esa implementación; la compatibilidad del parser por sí sola
no satisface la aceptación en vivo.

El contrato cambia interfaces futuras de HTTP/eventos/socket, pero DIS-300 edita solo
documentación. Acá no cambian símbolos/docstrings del código fuente, configuración,
dependencias ni migraciones. Variables de entorno: **Ninguna**. Migraciones agregadas:
**Servers 0, App 0**. Se reutiliza la configuración existente de imágenes y del broker;
los cambios futuros de esquema/readiness deben ser reportados por la implementación responsable.

La revisión del contrato y la aceptación de la implementación deben cubrir:

- La matriz exacta de JSON/partes/acciones, el orden del nombre/los límites Unicode, las
  imágenes nullable, el máximo de revisión/el rechazo de números inseguros y la
  compatibilidad con clientes viejos.
- Éxito para owner y admin explícito; denegación para miembro común, solo staff y solo
  manage-role; visibilidad de metadatos para miembros con cero roles; casos sin escritura
  en servidores suspendidos/terminales.
- Dos editores en la revisión 7: un commit y un conflicto; guardado idéntico
  desactualizado, no-op comprobado, preservación del borrador dirty y recarga explícita
  antes de volver a guardar.
- Segunda imagen inválida, proveedor no disponible, segunda subida fallida, commit
  fallido, revocación de permisos/cambio de propiedad/eliminación durante la subida: sin
  guardado parcial ni resurrección; las limitaciones de las subidas sin referencia siguen
  siendo explícitas.
- Guardado confirmado más refresco fallido, respuesta perdida y reemplazo de sesión: sin
  reintento automático de la mutación, sin callback desactualizado que restaure estado protegido.
- Dos instancias de Communications con colas distintas y sesiones reales de Gateway:
  otro miembro en la otra instancia observa los cambios tanto en el servidor abierto como
  en un servidor visible no abierto de la barra lateral, en Web y en builds instaladas de Android.
- Lotes de 100, 500 alcances/socket, partición adicional de alcances visibles, eventos
  duplicados/viejos, carreras entre admisión y eventos, encarnaciones revocadas,
  reconexión, caída del broker y lectura de seguimiento durante una invalidación sin polling HTTP.

Para este cambio de documentación, revisá los links relativos/entre repositorios, los
ejemplos de JSON y multipart, la matriz y la sintaxis de Mermaid; después ejecutá la
validación completa documentada de Servers y `npm run validate` de App. Registrá los
comandos, los códigos de salida y los chequeos no disponibles. Esos chequeos validan la
implementación existente y la estructura de la documentación; no prueban la futura
funcionalidad en runtime ni que DIS-36 esté terminado.

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro; la decisión de arriba no cambia._

**Registrada** marca una opción que este registro o un documento enlazado ya rechaza;
el motivo se toma de ahí. No se agrega acá ninguna opción comparable ajena al
registro.

- **Registrada — refrescar la configuración solo al recargar.** El refresco en vivo debe
  cubrir cada entrada de servidor visible, incluida una no abierta en una barra lateral; la
  recarga sola no puede satisfacer eso ("Decisión y límites existentes").
- **Registrada — reutilizar el watch de navegación, o leer `access_version`,
  `order_version` o `servers.permissions_changed.v1` como revisión de metadatos.**
  El watch de navegación tiene un servidor por socket y usa revisiones de acceso; la
  configuración necesita su propia revisión y varios alcances.
- **Registrada — un permiso `manage_server`.** No existe; solo el owner actual o un
  grant explícito de `administrator` autoriza la configuración ("Autoridad, ciclo de
  vida y orden de las transacciones").
- **Registrada — reemplazar una imagen mediante JSON, una URL o un path de archivo.** Un
  reemplazo es solo multipart, con exactamente un archivo; los campos de la request nunca
  aportan una URL de imagen ni la identidad del proveedor.
- **Registrada — mantener abierta la transacción de la base de datos durante la subida
  al proveedor.** El guardado comprueba bajo el fence del servidor, libera la transacción
  antes del I/O externo y después repite cada comprobación en la transacción final; ningún
  grant anterior es un lease.
- **Registrada — compensación automática o limpieza de huérfanos para subidas sin
  referencia.** Los objetos sin referencia pueden quedar; no se introduce ninguna
  sobrescritura, purga en el proveedor ni proyecto de limpieza.
- **Registrada — historial de replay por ID de request para los guardados.** No existe;
  después de una respuesta perdida, el cliente reconcilia mediante una lectura autorizada
  nueva y nunca reenvía automáticamente.
- **Registrada — nombres, URL, grants o listas de destinatarios en el evento.** El evento
  transporta solo `server_id` y `settings_version`; los clientes leen la configuración
  actual a través de la ruta HTTP autorizada ("Evento de configuración y controles de socket").
- **Registrada — una única cola compartida con consumers competidores para la entrega por
  socket.** Cada instancia de Communications es dueña de sockets distintos, así que cada
  una vincula la key a su propia cola durable.
- **Registrada — polling HTTP, o suscribirse a cada membresía.** Los timers solo
  reconectan sockets, y el cliente observa los IDs de servidores renderizados en lugar de
  enumerar todas las membresías ("Reconciliación de alcances visibles y ciclo de vida").
- **Registrada — normalización de nombres de roles para los nombres de servidores.** La
  regla coincide con el orden existente de `CreateServerRequest.name` para que la creación
  y la configuración coincidan ("Normalización exacta del nombre").

El código fuente cambió desde que se escribió este registro, sin cambiar la decisión:
Communications ahora implementa los controles de configuración multialcance y vincula
`servers.settings_changed.v1` (`app/modules/realtime/settings.py` y
`app/integrations/rabbitmq.py` en `discordia-communications`), así que las líneas de
estado que llaman pendiente a la entrega por socket describen una etapa anterior.

## Consecuencias

- Cada guardado real hace commit conjunto de todos los cambios solicitados, un incremento
  de `settings_version` y una intención `servers.settings_changed.v1` sin contenido; los
  no-ops comprobados no cambian nada. En la revisión máxima, un cambio real devuelve
  `409` en lugar de escribir.
- Un guardado desactualizado genera un conflicto en lugar de sobrescribir, y un guardado
  remoto deja los borradores dirty en su lugar hasta una recarga explícita.
- Las subidas de reemplazo ocurren fuera de la transacción de la base de datos, así que
  los objetos subidos pueden quedar sin referencia después de un guardado fallido o
  desactualizado; no se introduce limpieza automática.
- El refresco en vivo es asincrónico y al menos una vez, sin promesa de latencia acotada
  durante fallas del broker, del proveedor o de la red; el foco, la reconexión y las
  lecturas manuales siguen siendo los caminos de recuperación.
- Todos los consumers de Communications deben estar deployados antes de que se produzcan
  eventos de configuración. Un rollback del backend conserva los datos de configuración y
  de outbox commiteados y no debe hacer rollback del esquema como compensación.
