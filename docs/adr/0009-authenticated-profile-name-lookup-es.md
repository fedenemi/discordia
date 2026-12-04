> Traducción al español de [`0009-authenticated-profile-name-lookup.md`](0009-authenticated-profile-name-lookup.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0009: Búsqueda autenticada de nombres de perfil

- Estado: aceptada
- Fecha: 2026-10-03

## Contexto

La presencia de voz identifica a las personas por ID de usuario y de participante; no lleva
nombres. Los nombres visibles, las referencias de avatar y los estados personalizados son de Users
y pueden cambiar en cualquier momento. Por lo tanto, un cliente que muestra un roster necesita convertir
varios ID de usuario en resúmenes de perfil actuales de una sola vez. Users no puede verificar
la membresía compartida en un canal sin un nuevo contrato de autorización con Servers.
Un request o consulta por participante crecería con cada roster, y la lectura
no debe exponer email, descripciones ni datos de registro.

## Decisión

Cualquier usuario con una sesión válida actualmente puede resolver ID de usuario explícitos a los nombres
visibles actuales, incluso sin un canal compartido. Gateway valida la sesión;
Users devuelve solo `user_id`, `name`, `avatar` anulable y `custom_status`. El estado personalizado y las referencias de avatar
comparten la misma visibilidad autenticada entre cuentas, aprobada explícitamente incluso
sin membresía compartida. Las descripciones, el email y los datos de registro siguen excluidos. Communications y Servers autorizan
por separado la presencia de voz usando `view_channels`.

`POST /api/v1/users/profile-names` acepta de 1 a 50 ID antes de la deduplicación, devuelve
los resúmenes de perfil conocidos una sola vez en el orden solicitado y omite los ID desconocidos. Una única consulta
de perfil acotada evita un request/consulta por participante. Las respuestas usan `no-store`;
los nombres, estados personalizados y referencias de avatar siguen siendo de Users y nunca se copian en una proyección de presencia.

## Alternativa y consecuencia

Restringir los nombres o avatares a canales compartidos requeriría un nuevo contrato de autorización
con Servers. Esa restricción no se selecciona: los nombres y las referencias de avatar son visibles para las cuentas
autenticadas, mientras que el email y los demás campos del perfil siguen siendo privados para esta operación.
El límite del lote acota cada consulta, no las búsquedas repetidas ni la prueba de participación.
No hay búsqueda por nombre. Los nombres visibles son mutables y no necesitan ser únicos; los clientes
unen los resultados por `user_id`, nunca por nombre, ID de sesión ni ID temporal de participante.

HTTP provee el resultado inmediato. RabbitMQ sigue coordinando la presencia
transitoria entre instancias de Communications; no tiene ningún rol en esta lectura de perfiles.

## Compatibilidad y frescura

La ruta y los límites del request no cambian. `avatar` es aditivo y anulable;
los clientes existentes que solo usan nombres lo ignoran. Deployá Users antes que los clientes que usan fotos.
La proyección lee las referencias confirmadas actuales en una consulta con alcance de operación.
No verifica la disponibilidad del origen de imágenes ni promete notificaciones de perfil en vivo.
Los clientes muestran un fallback con el contorno de un usuario ante perfiles inexistentes, URL nulas o fallas
de imagen. Web conserva los resúmenes solo en su alcance de canal/login o de intento de observador
y refresca los ID representados al recuperar el foco, volver a entrar a la vista, reconectar y guardar el
perfil propio, sin polling ni reconstrucción de medios. Un resultado exitoso omitido/nulo borra
los metadatos anteriores; una falla de lectura transitoria puede conservar el último snapshot exitoso.
Hacer rollback de Users restaura las respuestas solo con nombres; los clientes nuevos tratan los campos de avatar
ausentes como nulos. El estado personalizado extiende este mismo contrato de visibilidad y refresco como texto plano;
no es un indicador de disponibilidad. El string vacío significa ausente, y los backends
anteriores pueden omitir el campo aditivo. La migración `0007_custom_status` agrega una
columna de 64 caracteres con un valor por defecto vacío; no se introduce configuración nueva.
Aplicala y deployá Users antes que los clientes. Hacé rollback de la aplicación antes de
eliminar la columna; eliminarla descarta los estados guardados.
