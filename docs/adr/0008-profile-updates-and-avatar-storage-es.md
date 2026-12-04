> Traducción al español de [`0008-profile-updates-and-avatar-storage.md`](0008-profile-updates-and-avatar-storage.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0008: Actualizaciones parciales de perfil y subidas inmutables de avatar

- Estado: propuesta junto con la implementación de perfil revisada
- Issue: DIS-109; configuración local: DIS-105

## Contexto

Las personas editan el texto de su propio perfil y su imagen de avatar a través de un único request
(`PATCH /api/v1/users/me/profile` en `app/modules/profile/router.py`). Los archivos de
avatar viven en un proveedor externo de imágenes, Cloudinary, al que se accede por
la red y que no puede participar en una transacción de base de datos. Los bytes subidos no son
confiables, así que no se puede confiar en su tipo y tamaño declarados, y dos ediciones del
mismo perfil pueden llegar al mismo tiempo. La identidad del llamador debe provenir
de la sesión validada por Gateway, y CI y el desarrollo local deben funcionar
sin una cuenta paga del proveedor.

## Decisión

Users es dueño de los datos de perfil y de las subidas de avatar. Los clientes envían requests PATCH multipart
a través de Gateway usando la sesión actual. Gateway quita el bearer y los encabezados de identidad
falsificados, valida el estado actual de la sesión y provee el ID de usuario
confirmado. La credencial de ingreso existente de Users protege ese encabezado en los
backends públicos de producción; un puerto local de diagnóstico sigue siendo un límite de red confiable.

El texto se valida antes del trabajo con el proveedor. El MIME se verifica contra los datos JPEG,
PNG o WebP decodificados; los límites de bytes y píxeles controlan los tamaños comprimidos y decodificados.
Los valores vacíos del formulario conservan su significado: una bio vacía la borra, un nombre vacío falla,
y la ausencia deja el campo sin cambios. Sin campos no hay escritura ni incremento de versión.

Las subidas a Cloudinary usan public IDs únicos e inmutables y credenciales por request.
Se rechazó sobrescribir en el lugar porque un rollback posterior de la base de datos igual
cambiaría el avatar que se muestra actualmente, y las subidas simultáneas podrían reemplazar
el contenido de las otras de forma independiente del orden de la base de datos. El repositorio bloquea
una fila de perfil, cambia solo los campos provistos, incrementa su versión y devuelve
un snapshot construido antes de liberar el bloqueo. Esto es escritura parcial
serializada, no coincidencia optimista de versiones del lado del cliente.

## Límites de fallas y recursos

La subida al proveedor precede a la transacción de base de datos, así que las fallas del proveedor dejan el
perfil intacto y no se mantiene ningún bloqueo de base de datos durante la E/S de red. Los perfiles inexistentes
se rechazan antes de subir y se vuelven a verificar durante la persistencia. Un commit de base de datos
fallido preserva la referencia y la imagen anteriores, pero puede dejar un nuevo asset
sin referencia. Los assets reemplazados y huérfanos se conservan; la política segura de retención/borrado
se posterga y no se pretende ninguna transacción distribuida.

El SDK sincrónico se ejecuta en un pool de workers acotado con un timeout de socket de dos segundos;
la cancelación no libera su capacidad hasta que ese worker termina. Esto es un
plazo de socket, no una garantía exacta de latencia de punta a punta. No hay reintentos implícitos de subida
en la aplicación. Las respuestas del proveedor deben contener una URL de entrega HTTPS
para la cuenta configurada; las excepciones y los detalles que llevan credenciales no
llegan al llamador. Las credenciales son opcionales como grupo completo, así que las capacidades
no relacionadas de Users y CI no dependen de una cuenta externa paga.

El Compose local de Infra puede seleccionar un pequeño origen HTTP de imágenes cuando faltan las credenciales
de Cloudinary. Implementa el mismo contrato de almacenamiento de avatares solo de creación
y guarda los archivos en un volumen de desarrollo persistente. Users autentica
las subidas sobre la red de Compose y persiste una URL de navegador de loopback separada,
o un origen exacto `CDN_ALLOWED_LAN_IPV4` para pruebas opcionales en dispositivos locales.
Infra descubre esa dirección y la actualiza antes del arranque; Users valida
el host exacto y la forma de la URL. La opción está prohibida en producción.
El origen local deliberadamente no tiene transformación de imágenes, cache en el borde ni política
de limpieza, y la configuración de producción lo rechaza. Las credenciales completas de Cloudinary
seleccionan el proveedor real cuando ambos están configurados para el desarrollo local.

## Verificación

Los tests cubren la decodificación real de imágenes, la presencia de campos, la identidad confiable, las fallas seguras
del proveedor, HTTP multipart real del SDK contra un stub local, los ID inmutables y la persistencia en
PostgreSQL, las subidas fallidas, las escrituras concurrentes disjuntas y los snapshots por request.
La verificación con la cuenta real del proveedor sigue separada del CI aislado. Los íconos de servidor
y la integración con la pantalla de edición del cliente no están implementados por esta capacidad de Users.

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro; la decisión anterior no cambia._

**Registrada** marca una opción que este registro o un documento vinculado ya rechaza;
el motivo se toma de allí. **Comparable** marca una opción técnicamente comparable
descartada por la restricción citada; el repositorio no registra que se haya
evaluado cuando se tomó la decisión.

- **Registrada — sobrescribir el avatar en el lugar bajo un public ID estable.** Un
  rollback posterior de la base de datos igual cambiaría el avatar mostrado, y
  las subidas simultáneas podrían reemplazar el contenido de las otras de forma independiente del
  orden de la base de datos ("Decisión").
- **Registrada — coincidencia optimista de versiones del lado del cliente.** El repositorio bloquea
  una fila de perfil y escribe solo los campos provistos; esto es escritura parcial
  serializada, no coincidencia de versiones.
- **Registrada — subir dentro de la transacción de base de datos.** La subida va
  primero, así que una falla del proveedor deja el perfil intacto y no se mantiene ningún bloqueo de base de datos
  durante la E/S de red ("Límites de fallas y recursos").
- **Registrada — una transacción distribuida o la limpieza automática de assets reemplazados y
  huérfanos.** No se pretende ninguna; la política de retención y borrado se posterga.
- **Registrada — reintentos automáticos de subida.** No hay reintentos implícitos
  en la aplicación; la llamada al SDK tiene un timeout de socket de dos segundos en un pool de workers acotado.
- **Registrada — credenciales del proveedor obligatorias.** Son opcionales como grupo
  completo para que las capacidades no relacionadas de Users y CI no dependan de una cuenta
  externa paga.
- **Registrada — confiar en el tipo MIME declarado.** El MIME se verifica contra los
  datos JPEG, PNG o WebP decodificados, con límites de bytes y píxeles.
- **Comparable — subidas directas del cliente al proveedor, con Users guardando solo la
  URL devuelta.** La decisión valida los datos de imagen decodificados y los límites de tamaño
  dentro de Users antes de cualquier trabajo con el proveedor, usa credenciales del proveedor por request
  en el servidor y acepta solo una URL de entrega para la cuenta configurada. Una
  subida directa haría que los bytes pasaran por fuera de esas verificaciones.

## Consecuencias

- Cada edición cambia solo los campos provistos bajo un bloqueo de una fila de perfil e
  incrementa la versión; un request sin campos no escribe nada.
- Cada nuevo avatar es un nuevo asset inmutable. Los assets reemplazados y los huérfanos de
  commits fallidos se acumulan hasta que exista una política de retención y borrado.
- Una falla del proveedor deja el perfil intacto y se informa sin
  detalles de credenciales (`502` desde `avatar_upload_error_handler` en
  `app/modules/profile/router.py`); no hay reintentos automáticos.
- El tiempo de subida está acotado por un plazo de socket de dos segundos, no de punta a punta, y un
  request cancelado conserva su lugar de worker hasta que termina la llamada al SDK.
- El origen local de imágenes de Compose no tiene transformación, cache en el borde ni limpieza,
  y la configuración de producción lo rechaza; el comportamiento real de Cloudinary se verifica
  por separado del CI.
