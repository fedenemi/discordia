> Traducción al español de [`architecture.md`](architecture.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# Arquitectura de Users

Users es dueño de la identidad de Discordia: cuentas, autenticación, sesiones, recuperación,
estado global de staff, perfiles de usuario y bloqueos dirigidos entre usuarios. Los perfiles y las decisiones
de bloqueo comparten este límite de identidad.

Users no es dueño de la membresía en comunidades, los permisos de canal, el historial de mensajes,
las conexiones en tiempo real ni la entrega de notificaciones. Otros servicios consumen contratos explícitos
de Users y nunca consultan su base de datos directamente.

## Límites de la aplicación

`app/modules/identity` es la raíz del contexto acotado, no un contenedor plano de funcionalidades. Sus
paquetes de capacidad son:

- `accounts`: política de registro, transporte, esquemas y persistencia atómica de cuenta/perfil/
  sesión inicial;
- `sessions`: login, validación, refresh, logout, transporte de sesiones, entrega de
  credenciales y persistencia con bloqueo de cuenta/sesión; y
- `pin`: enrolamiento de credenciales de dispositivo, verificación de PIN numérico, bloqueo por instalación
  y establecimiento de la sesión nativa estándar;
- `two_factor`: enrolamiento TOTP cifrado, challenges del login con contraseña, códigos de recuperación
  de un solo uso y establecimiento atómico de la sesión estándar;
- `recovery`: aceptación de solicitudes, preparación de la entrega protegida, transporte, esquemas
  y persistencia de restablecimiento/outbox; y
- `administration`: transiciones globales de estado de cuenta autorizadas por staff, empezando por
  la suspensión de cuentas, su historial de auditoría y la intención de revocación de sesiones asociada;
  y
- `blocks`: política de bloqueos propiedad del llamador, transporte público, lecturas acotadas, persistencia
  y el contrato privado de decisión de contacto consumido por Communications.

`identity/models.py` sigue siendo el mapa relacional compartido importado por Alembic y los
repositorios de las capacidades. `identity/security.py` contiene los adaptadores concretos de contraseñas, refresh
y access tokens reutilizados cuando el registro y el login establecen sesiones. El comportamiento de negocio
nuevo pertenece a un paquete de capacidad y no a otro archivo con prefijo en
la raíz de identidad. Las capacidades de recuperación y de sesiones tienen políticas de reclamo de outbox separadas
mientras comparten un único adaptador serializado de RabbitMQ. Los handlers de perfil y los workers de limpieza
siguen pendientes.

- `app/main.py` es el punto de entrada del proceso y expone la aplicación creada por
  la factory.
- `app/core` es dueño de la configuración, la composición de la aplicación, el comportamiento de health y la
  política técnica compartida por los módulos concretos.
- `app/db` es dueño del engine de SQLAlchemy, las sesiones con alcance de operación, la metadata declarativa
  de modelos y el ciclo de vida de la base de datos.
- `app/integrations` contiene adaptadores para sistemas externos cuando un caso de uso concreto
  los requiere.
- `app/modules/<context>/<capability>` es dueño de una capacidad de negocio vertical. Los routers
  manejan el transporte, los servicios coordinan los casos de uso, los repositorios implementan la persistencia,
  los esquemas definen los datos de transporte y los modelos definen el estado de base de datos propio.

Las reglas de negocio pertenecen a su módulo dueño, no a la factory de la aplicación,
los health checks, los adaptadores de SQLAlchemy ni los handlers de rutas.

## Bloqueos dirigidos entre usuarios

`identity/blocks` es dueño de una relación dirigida `(blocker_user_id, blocked_user_id)`.
La clave primaria compuesta hace que las repeticiones converjan, y una restricción check de la base de datos rechaza una
autorrelación incluso fuera del camino normal del servicio. Ambas columnas referencian cuentas de
Users con borrado restringido. Los comandos públicos derivan el bloqueador del contexto
de identidad estricto de Gateway; los clientes nunca eligen al dueño de la relación.

Bloquear verifica que el destino exista e inserta ignorando conflictos en una
transacción. Desbloquear borra solo esa arista propiedad del llamador y es idempotente.
El llamador puede leer el estado de un destino o una página acotada, de más nuevo a más viejo, de sus propias
relaciones. Los cursores de página tienen alcance del llamador y resuelven el estado confirmado actual;
eliminar un ancla requiere una primera página nueva. Estas operaciones no copian datos de perfil,
no borran conversaciones previas ni modifican el estado de Communications.

`POST /internal/v1/contact-decisions` es una consulta sincrónica autenticada por servicio.
Para el iniciador B y el destinatario A, rechaza exactamente cuando existe `(A, B)`. La respuesta
contiene solo `allowed`, lo que evita exponer la identidad de quien bloquea a los clientes.
Communications sigue siendo responsable de aplicar esa decisión antes de nuevos mensajes
directos y llamadas privadas, además de su propia política de existencia, admisión y ciclo de vida.
La ruta privada usa una credencial separada de la del ingreso por Gateway y rechaza
los requests no autenticados antes de parsear el cuerpo. Ver el
[ADR 0010](adr/0010-directed-user-blocks-es.md).

## Autenticación e identidad de sesión

`POST /api/v1/users` valida y normaliza la entrada de la cuenta, hashea la contraseña con
trabajo Argon2id acotado e inserta de forma atómica el usuario, el perfil y la primera sesión.
La restricción de email de la base de datos selecciona un único ganador para los intentos duplicados concurrentes.
El registro devuelve el mismo access token y la misma entrega excluyente del refresh por cookie/cuerpo
que el login, pero solo después de que la transacción hace commit. El fundamento del registro se
mantiene en el [ADR 0003](adr/0003-account-registration-es.md).

Si una respuesta se pierde después de ese commit, Users no puede reconstruir la credencial de refresh
inicial porque guarda solo su hash. El cliente puede usar el contrato de login existente
para obtener una sesión distinta para la misma cuenta; esto no crea
otro usuario ni perfil y no cambia el contrato de registro `409`/`422`.
Gateway y el cliente compartido restringen esa recuperación al límite documentado de timeout
del registro en el [ADR 0005 de Gateway](../../discordia-gateway/docs/adr/0005-registration-outcome-recovery-es.md).

La política de registro, la traducción HTTP, los esquemas y la persistencia atómica viven juntos
bajo `identity/accounts`. El login y la posterior política de ciclo de vida de sesiones, el transporte, los esquemas
y el SQL viven bajo `identity/sessions`; `delivery.py` es dueño de la política de entrega de credenciales
por cookie/cuerpo reutilizada por el registro y el login. Los motivos de este layout por
capacidad se mantienen en el [ADR 0005](adr/0005-capability-packages-inside-identity-es.md).

`POST /api/v1/users/sessions` autentica credenciales normalizadas de email/contraseña,
crea una sesión de base de datos de siete días y devuelve un access token RS256 de 15 minutos.
Los refresh tokens de navegador usan una cookie HttpOnly; los refresh tokens nativos usan la entrega
en el cuerpo de la respuesta para el almacenamiento seguro de la plataforma. Solo se guarda el hash SHA-256 del refresh token.
El servicio de aplicación depende de un contrato de unidad de trabajo de login en lugar de
SQLAlchemy. Su snapshot inicial de la cuenta libera la conexión a la base de datos antes de una
verificación Argon2id acotada en un hilo worker; una transacción nueva es dueña de la reverificación bajo bloqueo y
de la inserción de la sesión.

Esa misma transacción bajo bloqueo mantiene el bloqueo de contraseña por cuenta guardado en la
fila de `users`. Una contraseña incorrecta para una cuenta existente confirma una falla más y
la quinta establece un bloqueo de 15 minutos; una contraseña correcta fuera de un bloqueo, o un
restablecimiento de contraseña, borra ambos campos. Todo rechazo, incluida una cuenta bloqueada, es el mismo
`401 invalid_credentials`. El límite por IP de Gateway acota a un cliente; este límite
acota los intentos contra una cuenta desde cualquier cantidad de clientes. Los motivos y el
costo aceptado de que un extraño pueda bloquear la cuenta están en el
[ADR 0015](adr/0015-per-account-password-login-lockout-es.md).

`POST /internal/v1/session-validations` resuelve los claims de usuario/sesión/versión verificados por Gateway
contra el estado actual de la cuenta, la versión de seguridad, el vencimiento y la revocación.
El refresh rota el hash de forma condicional sin extender la sesión de siete días, y
el logout confirma la revocación con un evento de outbox. Las mutaciones por cookie requieren un origen
de navegador permitido exacto.

El publisher de revocación de sesiones reclama solo filas `users.session_revoked.v1`
confirmadas. Una falla del broker reprograma el evento estable con backoff acotado; la confirmación
lo marca como publicado. La entrega es al menos una vez, así que Communications trata las revocaciones
repetidas como desalojos de sockets idempotentes. Este camino de eventos es asincrónico y existe
para las conexiones que ya hicieron upgrade; la validación de Users por request de Gateway sigue siendo la
autoridad sincrónica para el tráfico nuevo.

El fundamento de la emisión y las claves se mantiene en el [ADR 0001](adr/0001-authentication-and-session-identity-es.md);
las decisiones de validación, rotación, revocación, origen y concurrencia se mantienen en el
[ADR 0002](adr/0002-session-validation-refresh-and-revocation-es.md).

## Autenticación con PIN ligada al dispositivo

`identity/pin` agrega un factor de autenticación nativo alternativo sin agregar un segundo
sistema de sesiones. El enrolamiento requiere el ID de usuario canónico autenticado por Gateway y
bloquea la cuenta activa antes de insertar una credencial para esa instalación. El login
usa la posesión de la credencial aleatoria devuelta más el conocimiento de su PIN numérico,
y luego crea la misma fila de `sessions`, credencial de refresh, access token RS256, vencimiento
y comportamiento de ciclo de vida que el login con contraseña.

La credencial de dispositivo visible para el cliente son 256 bits aleatorios codificados como Base64URL
canónico sin padding. La persistencia guarda su clave de búsqueda SHA-256 y un hash Argon2id de una
vinculación credencial/PIN con prefijo de longitud. Se rechazó hashear solo el PIN porque un
valor de seis dígitos sería barato de probar offline después de una filtración de la base de datos. La
credencial nunca se convierte en un identificador público estable del dispositivo y se devuelve solo en el
enrolamiento para el almacenamiento seguro de Android.

La autenticación libera la conexión de su snapshot antes del trabajo Argon2id. La fase de escritura
bloquea primero la cuenta y después la credencial, vuelve a verificar el hash de la credencial, el hash del PIN,
la cuenta activa y la versión de seguridad del enrolamiento, y luego actualiza el estado de fallas o inserta una
sesión. Cinco fallas establecen un bloqueo persistente de 15 minutos sobre esa credencial. Un PIN válido
no puede saltear un bloqueo activo; después del vencimiento, una falla inicia una nueva ventana y un éxito
la borra. El restablecimiento de contraseña, la suspensión y otras transiciones de versión de seguridad invalidan
las credenciales enroladas anteriores sin copiar el estado de revocación en una segunda tabla.

Pueden coexistir varias credenciales de instalación y las fallas de un dispositivo no bloquean
a los demás. El inventario de dispositivos, la eliminación remota de credenciales, la atestación de hardware, el acceso con PIN
en Web, la exposición de rutas en Gateway y la presentación en Android quedan fuera de este
subissue de Users. Ver el [ADR 0012](adr/0012-device-bound-pin-authentication-es.md).

## Challenges TOTP y códigos de recuperación

`identity/two_factor` es dueño de la configuración TOTP opcional de la cuenta y de la prueba
entre la verificación de la contraseña y la creación de la sesión. Una configuración está pendiente
con un vencimiento de diez minutos o activa con un momento de confirmación y el último contador TOTP
aceptado. La semilla TOTP se cifra con AES-256-GCM vinculado a la cuenta y una clave de ejecución
dedicada. Los códigos de recuperación contienen 128 bits aleatorios; solo se guardan sus digests SHA-256,
porque Users nunca necesita recuperar su texto plano.

El login con contraseña lee el estado activo con el snapshot de la cuenta y lo vuelve a verificar mientras
bloquea la cuenta. Una configuración activa cambia el resultado de la transacción:
inserta un challenge de cinco minutos guardado solo como digest con la entrega del refresh solicitada y
no inserta una sesión. El challenge es la prueba opaca y de un solo uso de que la
contraseña ya tuvo éxito y registra la versión de seguridad que se probó. Por lo tanto, un restablecimiento
de contraseña, una suspensión u otra transición de seguridad intermedia lo invalida. Un enrolamiento pendiente nunca cambia el login.

La verificación del segundo factor resuelve el dueño del challenge sin bloquear, y luego bloquea
la cuenta, el challenge, la configuración y una fila de código de recuperación coincidente, en ese orden.
Una transacción ganadora consume el challenge, avanza el contador de replay de TOTP o
consume el código de recuperación, e inserta la sesión normal, todo junto. Por lo tanto, un intento
concurrente no puede reutilizar ninguna de las dos pruebas. Los códigos incorrectos incrementan un contador persistente
por challenge; el quinto consume el challenge sin crear una sesión.
Los challenges vencidos, desactualizados, agotados o ya consumidos fallan cerrado.

La desactivación verifica la contraseña actual fuera de la transacción, y luego bloquea y
vuelve a verificar la cuenta sin cambios antes de borrar todo el estado de 2FA. Deliberadamente deja
intactas las sesiones existentes. TOTP no se aplica al login con Google ni con PIN en este alcance.
El enrutamiento en Gateway, la generación del QR en el cliente y la interacción en Web/Android siguen en sus
repositorios dueños. Ver [el contrato HTTP](two-factor-authentication.md) y el
[ADR 0013](adr/0013-totp-challenges-and-recovery-codes-es.md).

## Suspensión administrativa de cuentas

`identity/administration` es dueño de la política del lado de Users para los cambios del staff sobre el estado global
de las cuentas. Su router consume el mismo ID de usuario estricto autenticado por Gateway que
la capacidad de perfil y acepta exactamente un flag de staff canónico provisto por Gateway.
Gateway es responsable de quitar los encabezados públicos de identidad, pero Users sigue siendo el
dueño de la autorización: un actor que no es staff es rechazado antes de descubrir el destino.

Para `POST /api/v1/users/admin/{user_id}/suspensions`, el servicio abre una
transacción propia de Users y bloquea la cuenta destino antes que las filas de sesión. Luego
cambia una cuenta activa a `suspended`, avanza `security_version`, revoca solo
las sesiones previamente activas con el motivo `suspension`, registra una `AccountAction`
atribuida al staff y prepara una fila de outbox `users.session_revoked.v1` por cada sesión
modificada. El orden de cuenta primero coincide con el login, el refresh y el restablecimiento de contraseña: un login
que hizo commit primero queda incluido en la revocación, mientras que un login que espera debe
volver a verificar la cuenta ya suspendida. Un request repetido o concurrente observa el
estado suspendido bajo bloqueo y no realiza ninguna escritura duplicada.

La transacción de base de datos hace atómicos el estado de la cuenta, el registro de auditoría, las revocaciones de sesiones
y la intención de evento durable. La publicación en RabbitMQ y el desalojo de sockets en Communications
son asincrónicos y al menos una vez; sus consumers deben seguir tolerando
duplicados, y una falla temporal del broker puede demorar el desalojo de un socket ya abierto.
La validación de sesión actual sin cache de Gateway sigue siendo el límite sincrónico para
los nuevos requests HTTP protegidos y los handshakes de WebSocket. El fundamento completo está en el
[ADR 0002](adr/0002-session-validation-refresh-and-revocation-es.md).

## Recuperación de contraseña

`POST /api/v1/users/password-recovery-requests` normaliza y valida el email
enviado, y luego devuelve un único resultado `202` genérico y no cacheable para toda cuenta válida conocida,
desconocida, suspendida o en throttle. La recuperación está desactivada por defecto para que los deploys
actuales no requieran un secreto compartido antes de que Infra conecte el flujo completo.
La exposición en Gateway como ruta no autenticada y su límite de borde específico de recuperación
siguen pendientes, así que los clientes de la aplicación todavía no pueden usar este contrato directo de Users.

Para una cuenta activa elegible, `identity/recovery/service.py` bloquea la cuenta,
aplica una emisión aceptada por minuto y prepara un bearer de 256 bits con un vencimiento
exacto de una hora. `identity/recovery/repository.py` revoca el token pendiente anterior,
cancela y borra cualquier trabajo de email predecesor todavía no publicado e inserta el nuevo
hash del token más la fila de outbox en la misma transacción. El bloqueo de la cuenta serializa
las solicitudes que compiten y los cambios de seguridad de la cuenta; el rollback deja al predecesor utilizable
y publicable.

`identity/recovery/security.py` no guarda ningún bearer utilizable. Sella el destinatario
normalizado y el token Base64URL sin padding usando la clave AES-256-GCM dedicada y el contrato
de datos asociados versión uno mantenido en el
[`ADR 0001`](../../discordia-notifications/docs/adr/0001-recovery-email-delivery-es.md) de Notifications.
El ID estable del outbox se convierte en el ID del evento; el JSONB contiene solo el ID de restablecimiento, el vencimiento,
la versión del sobre y el nonce, mientras que las columnas tipadas existentes conservan el texto cifrado y el ID de clave.
El publisher de recuperación bloquea una fila vencida, publica el contenido protegido guardado con
confirmación de RabbitMQ y registra de forma atómica el éxito o un reintento acotado. Las filas confirmadas,
expiradas e inválidas pierden sus bytes protegidos. La publicación es al menos una vez:
una confirmación seguida de un rollback de la base de datos puede duplicar el evento estable, que
Notifications deduplica. El fundamento y la línea de tiempo de fallas se mantienen en el
[ADR 0007](adr/0007-recovery-outbox-publication-es.md). DIS-113 es dueño del consumo atómico del token,
el reemplazo de la contraseña, la revocación de sesiones y el avance de la versión de seguridad.
El fundamento de la aceptación de solicitudes, las reglas de concurrencia y las alternativas rechazadas se
mantienen en el [ADR 0004](adr/0004-password-recovery-request-acceptance-es.md).

`POST /api/v1/users/password-resets` consume el ID de restablecimiento más el bearer canónico y
devuelve un `204` no cacheable sin crear una sesión de reemplazo. La aplicación
valida la confirmación y la misma política de contraseñas que el registro, y luego realiza
el hash Argon2id acotado antes del trabajo con la base de datos. El servicio de aplicación también decide la
validez del token bloqueado y ordena explícitamente el consumo del token, el reemplazo de la contraseña,
el avance de la versión de seguridad, la revocación de sesiones con el motivo `password_reset` y la
creación de los eventos de revocación estándar. El repositorio expone los bloqueos de cuenta primero
y las lecturas/escrituras individuales necesarias para ejecutar esa secuencia en una transacción atómica;
no esconde la política de restablecimiento detrás de una única llamada de persistencia.

Los access tokens anteriores fallan la validación de sesión actual por su versión de seguridad desactualizada;
las credenciales de refresh anteriores fallan por la revocación explícita de sesiones. Los enlaces inválidos, vencidos,
revocados, consumidos, desconocidos y que no coinciden comparten una única respuesta segura. El consumo está
conectado de forma independiente de la configuración de emisión, así que desactivar el nuevo trabajo de email no cancela
un enlace de una hora ya emitido. El contrato detallado, las alternativas rechazadas y el recorrido
por el código se mantienen en el [ADR 0006](adr/0006-password-reset-consumption-es.md).

## Descubrimiento administrativo de cuentas

`identity/administration` es dueño de `GET /api/v1/users/admin` y
`POST /api/v1/users/admin/{user_id}/reactivations`, de forma independiente del registro
de cuentas y de la edición del perfil propio. El servicio autoriza al
actor de staff global confirmado por Gateway antes de leer un cursor o cuentas. Su
`AdministrativeActor` y su `StaffRequiredError` son el contrato administrativo
compartido que reutiliza la reactivación; el comportamiento de suspensión sigue separado.
La dependencia compartida del ID de usuario canónico vive junto a la autenticación de ingreso en
`core/gateway_auth.py` y también la usan los perfiles.

Gateway ya valida las sesiones actuales, elimina los encabezados de identidad falsificados e
inyecta el estado actual de staff. Users requiere un único booleano canónico de staff y un UUID
de usuario dentro del ingreso confiable existente. Los encabezados ausentes o ambiguos fallan cerrado;
quien no es staff no puede enumerar emails. No se introduce ninguna revalidación de JWT ni una segunda llamada
entre servicios. El acceso directo requiere la credencial de ingreso configurada o
el aislamiento de la red local, exactamente como las rutas de perfil existentes.

El repositorio proyecta solo el ID de cuenta, el email, el nombre visible, el estado de la cuenta y el
momento de creación a partir de las filas de cuenta/perfil propias de Users. La búsqueda es un prefijo literal,
sin distinguir mayúsculas de minúsculas, del email O del nombre visible, combinado con un estado opcional.
PostgreSQL pasa a minúsculas el patrón y el nombre visible bajo la misma collation;
el email ya normalizado queda sin modificar para preservar su índice de prefijo existente.
Los caracteres comodín y de escape se escapan, y un carácter nulo se rechaza en el
transporte. Los índices existentes soportan la consulta acotada sin cambio de esquema.

Las páginas seleccionan `limit + 1` filas ordenadas por `(created_at, id)` descendente y exponen
solo la página solicitada, con su UUID final como continuación cuando existe una fila
de anticipación. La resolución del cursor aplica los mismos filtros de búsqueda y estado. Renombrar,
eliminar o cambiar el estado de un ancla puede requerir una primera página nueva con `422`.
Las lecturas del cursor y de la página son snapshots de sentencias separadas y no bloquean cuentas
ni prometen consistencia entre requests. No hay conteo no acotado, proyección
de perfil copiada, búsqueda N+1 ni revelación de campos de credenciales/seguridad/auditoría.

El [contrato administrativo](../README.md#administrative-user-listing) documenta
los parámetros y los errores seguros y no cacheables. El runner aislado de Users/Gateway usa
autenticación real y el enrutamiento existente, sin cambiar otros repositorios.

## Expediente de investigación del staff

`identity/administration` también es dueño de `GET /api/v1/users/admin/{user_id}`, la parte de Users
de un expediente de investigación de Backoffice. El servicio reutiliza el actor de staff
administrativo y autoriza antes de leer el destino, así que los llamadores que no son staff no pueden
averiguar la existencia de cuentas. Su repositorio lee la proyección del directorio, los días de
actividad y `account_actions` sin bloqueos como sentencias acotadas separadas; el expediente
es una observación actual, no un único snapshot.

La actividad se restringe a los últimos 30 días UTC para que la clave primaria `(day, user_id)`
acote el escaneo; no hay índice de actividad por usuario y una lectura de "última vez visto" de toda la vida
escanearía todo el historial. El límite de cobertura singleton permite que los clientes separen los días
desconocidos de los inactivos. Las acciones de cuenta usan su índice `(user_id, created_at, id)`
y unen el nombre visible actual del actor desde el mismo dueño. Las versiones de seguridad y los
motivos siguen siendo privados. Servers y Communications sirven sus propias partes del expediente y
Backoffice las compone; Users nunca los llama.

## Reactivación administrativa de cuentas

La reactivación de cuentas autoriza al staff antes de descubrir el destino, y luego mantiene el
bloqueo de la fila de la cuenta durante toda la transición. La aplicación decide si la
cuenta necesita cambios; el adaptador de SQLAlchemy expone escrituras individuales y un único
contexto de transacción. Cambiar `suspended` a `active`, avanzar la versión de
seguridad, registrar la acción de auditoría del staff, revocar las sesiones residuales y preparar
sus eventos de revocación estándar hacen commit o rollback juntos. El bloqueo de cuenta primero
coincide con el login, el refresh y el restablecimiento de contraseña, lo que serializa sus decisiones.

El avance de versión invalida los access tokens previos, pero el refresh, por lo demás, usa
la versión actual de la cuenta. Por lo tanto, la reactivación también revoca explícitamente cualquier
sesión restante con el motivo `suspension`, preservando las filas ya revocadas.
Solo las sesiones recién revocadas reciben eventos de outbox a través del builder y el
publisher existentes. Las cuentas ya activas no hacen nada: los reintentos no pueden duplicar la auditoría
ni revocar un login posterior. La reactivación no emite credenciales. El
runner aislado de Users/Gateway verifica este contrato usando una suspensión solo de fixture,
sin requerir el endpoint separado de suspensión administrativa.

## Otorgamiento de staff por un operador

`identity/administration/grant_staff.py` es la única transición administrativa
sin actor de staff y sin ruta: un comando que ejecuta un operador para darle a una
cuenta existente, encontrada por email normalizado, autoridad global de staff. Existe
porque toda transición HTTP requiere un llamador de staff, así que el primero no puede
crearse a través de la API. Su autoridad es la posesión de la configuración de migraciones
de la base de datos; nada en la factory de la aplicación ni en el arranque lo importa.

El comando solo compone un engine de un solo uso y traduce los resultados en códigos de
salida. `grant_staff_by_email` en el servicio de administración es dueño de la política y
el adaptador de SQLAlchemy es dueño de las escrituras, en la misma transacción de cuenta primero que
la suspensión y la reactivación: establecer `is_staff`, avanzar `security_version`, registrar una
acción `staff_granted` con origen `bootstrap` y sin actor en la nueva versión,
revocar las sesiones abiertas con el motivo `staff_change` y preparar sus eventos de
revocación estándar. El avance de versión es obligatorio además de deseado, porque
`account_actions` permite una acción por versión de cuenta. Una cuenta que
ya es staff no hace nada. El uso está en el
[README](../README.md#granting-platform-staff).

## Persistencia y ciclo de vida

Users es dueño de la base de datos PostgreSQL `discordia_users`. Las operaciones de la API usan la
identidad de ejecución y una sesión con alcance nueva; Alembic usa una identidad de migración
separada. Importar módulos no debe conectarse a PostgreSQL, y el arranque de la aplicación
no debe llamar a `create_all()` ni aplicar migraciones.

La aplicación es dueña de un único engine reutilizable y lo descarta durante el apagado.
`/livez` informa la salud del proceso sin E/S externa. `/readyz` verifica PostgreSQL
con un timeout acotado, verificando la revisión de Alembic esperada y la presencia de las tablas
requeridas. No audita cada columna, restricción, índice o permiso.

## Lectura autenticada del perfil público

La capacidad de perfil existente es dueña de una lectura mínima separada junto a la edición del perfil propio
y los resúmenes por lotes. `ProfileService.get_public_profile` acepta solo
una cuenta activa. `find_public_profile` une las claves primarias de cuenta/perfil
y selecciona solo los campos públicos de identidad más el estado interno de la cuenta en un único
snapshot SQL con alcance de operación. No se serializa ninguna fila de cuenta, email, credenciales ni DTO del perfil
propio. El resultado público desacoplado descarta el estado antes del transporte;
las cuentas desconocidas/suspendidas comparten un 404, mientras que las fallas de la dependencia SQL son un 503 seguro.

La lectura no realiza acceso a medios, subidas, escrituras ni llamadas entre servicios. Su
snapshot no promete un lease distribuido frente a una suspensión concurrente.
Gateway autentica al observador, Servers intersecta de forma independiente las membresías
actuales y la presencia existente de Communications provee la actividad efectiva.
Ver el [ADR0014](adr/0014-public-profile-visibility-es.md) y el
[contrato canónico](../../discordia-infra/docs/contracts/public-profile-v1.md).
No se requiere ningún cambio de esquema, entorno ni dependencias.

## Actualizaciones del perfil propio

`POST /api/v1/users/profile-names` reutiliza el módulo de perfil y la dependencia de identidad
confiable de Gateway. Cualquier cuenta autenticada puede resolver de 1 a 50 ID explícitos a los
nombres visibles, estados personalizados y referencias de avatar anulables actuales; la autorización de canales queda fuera de esta operación.
El servicio acota la entrada antes de la deduplicación y restaura el orden de la primera solicitud.
El repositorio selecciona solo los ID de perfil, nombres, estados personalizados y referencias de avatar en una consulta; los perfiles desconocidos se
omiten. Las respuestas no son cacheables, sin datos de identidad copiados ni una nueva proyección persistida.
Ver el [ADR 0009](adr/0009-authenticated-profile-name-lookup-es.md) para el compromiso de visibilidad.

`profile/router.py` consume el encabezado de usuario verificado por Gateway, nunca el bearer
token quitado. El middleware de ingreso existente autentica a Gateway en los deploys
públicos de producción. Los deploys locales sin credencial de ingreso dependen del
aislamiento de red y no deben exponer públicamente el puerto de diagnóstico del backend.

El servicio de perfil valida el texto, verifica la existencia y luego sube un avatar
inmutable antes de que una transacción del repositorio bloquee y actualice los campos provistos.
Los contratos del repositorio mantienen SQLAlchemy fuera de la política de aplicación. Las respuestas capturan
el snapshot de esa transacción antes de liberar el bloqueo; un PATCH vacío es de solo lectura.
`profiles.custom_status` guarda como máximo 64 code points Unicode, recortados antes de la
persistencia. Vacío significa ausente y borra explícitamente; omitido significa conservar.
Comparte la visibilidad autenticada y la semántica de refresco HTTP del nombre, sin
proyección de presencia, vencimiento ni evento nuevo. La migración `0007_custom_status` agrega
la columna no nula con valor por defecto vacío y avanza la readiness; migrá Users antes que los
clientes. No cambia ninguna variable de entorno.
Cloudinary recibe credenciales por operación, con concurrencia de workers acotada
y plazos de socket. Pillow valida el contenido subido antes de las escrituras externas.
Ver el [ADR 0008](adr/0008-profile-updates-and-avatar-storage-es.md).

## Identidad de Google y establecimiento de la sesión

`identity/federation` es dueño de los challenges de un solo uso, la identidad de Google verificada y la
política de primera vinculación. Su servicio prueba la contraseña de la cuenta existente antes de
vincular y vuelve a verificar el estado de seguridad bajo el orden de bloqueo existente de cuenta primero.
Las cuentas nuevas no tienen hash de contraseña. Reutiliza los emisores de sesión existentes,
la entrega y el ciclo de vida; los tokens del proveedor nunca se guardan. El adaptador de Google
obtiene solo las claves públicas de firma de Google, fuera de las transacciones de base de datos.

```mermaid
sequenceDiagram
    participant C as Web or Android
    participant U as Users through Gateway
    participant G as Google sign-in
    participant DB as Users PostgreSQL
    C->>U: Request login challenge
    U->>DB: Store nonce digest and five-minute expiry
    U-->>C: Challenge and nonce
    C->>G: Sign in with nonce
    G-->>C: Signed identity proof
    C->>U: Proof, challenge, optional first-link password
    U->>U: Verify Google proof and any required password
    U->>DB: Recheck account; commit link, consumed challenge and session
    U-->>C: Normal Discordia session
```

El [ADR 0011](adr/0011-google-login-and-account-linking-es.md) registra las alternativas y
[Login con Google](google-login.md) define el contrato público y la configuración.

## Métricas globales de actividad

El staff lee `GET /api/v1/users/admin/metrics?start_date=YYYY-MM-DD&end_date=YYYY-MM-DD`
a través de Gateway. Users une las creaciones de sesión exitosas con filas únicas de
usuario/día validadas y cuenta personas distintas a lo largo de todo el intervalo. Todo inicio de sesión
exitoso también materializa su día de actividad en la misma transacción, así que la limpieza de credenciales
preserva el historial de participación. Las validaciones HTTP y los handshakes de WebSocket
cuentan; un socket inactivo que sigue abierto, no.

Aplicá la migración `0006_global_activity_metrics` con los procesos anteriores drenados antes de
iniciar esta imagen. Agrega tablas vacías de actividad/cobertura, un índice global de momento de inicio de sesión,
permisos de actividad solo de insert/select y cobertura de solo lectura. La readiness requiere
la nueva revisión, los objetos y la cobertura guardada. El historial no se completa retroactivamente; los períodos
parciales son explícitos y se rechaza un downgrade destructivo.

Las opcionales `DATADOG_SITE` / `DATADOG_API_KEY` habilitan gauges diarios cada cinco minutos. Solo Users
acepta `DATADOG_EMBED_BASE_URL` / `DATADOG_EMBED_CREDENTIAL` como un par opcional completo
para `GET /api/v1/users/admin/metrics/datadog-embed`. Las credenciales quedan solo en el servidor;
las URL firmadas de un solo uso no son cacheables y nunca deben registrarse en logs ni persistirse.
El [contrato compartido](../../discordia-infra/docs/contracts/global-metrics-v1.md) y la
[configuración de Datadog](../../discordia-infra/docs/observability/datadog.md) definen la cobertura,
la configuración, las limitaciones del proveedor, el despliegue y la aceptación integrada.

Para el desarrollo local, el perfil opcional `datadog-local` de Infra selecciona el emulador
HTTP fijo usando `DATADOG_LOCAL_EMULATOR_ENABLED`. Todo entorno distinto de
`development` rechaza ese interruptor, incluso cuando la ingesta está desactivada. Las exportaciones locales
reconcilian los datos reales del dueño cada cinco segundos; producción mantiene 300 segundos. El
emulador cachea solo agregados y no es dueño de persistencia de dominio ni de migraciones.

## Directorio interno de destinatarios

La capacidad de cuentas provee a Communications una consulta de existencia por clave primaria
autenticada por servicio, usando la sesión de SQLAlchemy con alcance de request de Users. Devuelve
solo un booleano sin copiar datos de identidad en Communications. Las cuentas suspendidas
siguen existiendo; la validación de sesiones y las decisiones privadas de bloqueo conservan sus contratos
independientes. El middleware interno rechaza las credenciales ausentes, duplicadas, incorrectas o no configuradas
antes de parsear el cuerpo de la consulta de existencia. No intervienen escrituras en la base de datos, migraciones ni una
ruta pública de Gateway. Ver el [contrato](../README.md#internal-recipient-existence).

### Responsabilidad sobre la preferencia de actividad

Users es dueño de la preferencia manual de actividad de la cuenta autenticada, de forma separada del
estado personalizado. Las escrituras de perfil se serializan en el bloqueo de fila existente; una transición real
incrementa su revisión dedicada y agrega una fila al outbox de identidad en la misma
transacción. Communications, como servicio confiable, lee snapshots acotados mediante la credencial
de servicio interna; `profile-names` excluye intencionalmente esta elección privada.

El publisher de preferencias comparte el adaptador de RabbitMQ con confirmaciones pero reclama solo su
propio tipo de evento. Sus intentos acotados y bajo bloqueo persisten el estado de reintentos, y una confirmación
seguida de un commit fallido en la base de datos puede producir duplicados. Los eventos son pistas y no
un snapshot completo: Communications debe volver a consultar a Users después de interrupciones e
ignorar las revisiones anteriores. El cálculo de presencia y la distribución por sockets pertenecen a
Communications, no a Users. Ver el
[contrato de preferencia de actividad](../../discordia-infra/docs/contracts/activity-preference-v1.md) de Infra.

## Estado declarado de la plataforma

Users es dueño de un módulo `platform_status` separado y de incidentes conservados en PostgreSQL.
Las cuentas autenticadas actuales leen; el staff actual de la plataforma publica y resuelve.
Aplicá `0009_platform_incidents` antes de iniciar esta versión; la readiness espera ese
head. La ejecución no puede borrar incidentes; el rollback preserva los registros conservados.

## Avisos en vivo a los clientes conectados

La revisión `0011_live_dispatch` permite que `identity_outbox` contenga filas `users.live_dispatch.v1`
(solo amplía la restricción check del tipo de evento). Users escribe una en la misma
transacción que el cambio que anuncia, y `app/modules/live` la publica en
`discordia.events`; Communications la retransmite por el socket de la sesión
(`discordia-infra/docs/contracts/realtime-gateway-v1.md`).

| Evento del cliente | Se escribe cuando | Audiencia | Datos |
| --- | --- | --- | --- |
| `user.profile.updated` | se edita el nombre, la descripción, el avatar o el estado personalizado | todos | `user_id` |
| `user.blocks.changed` | la cuenta bloquea o desbloquea a alguien | las propias sesiones de quien bloquea | ninguno |
| `platform.status.changed` | un incidente se publica por primera vez o se resuelve por primera vez | todos | ninguno |

Cada aviso les dice a los clientes que vuelvan a leer a través de los endpoints existentes; ninguno
lleva estado, así que las reglas de visibilidad quedan en esas lecturas y un aviso perdido o repetido
no puede dejar datos incorrectos en pantalla. A la cuenta bloqueada nunca se le avisa. Las filas
en vivo se publican sin enrutamiento obligatorio, se borran una vez que RabbitMQ las
confirma y se descartan después de cinco intentos fallidos, porque un aviso tardío es una noticia vieja
y los clientes vuelven a leer al reconectarse. Aplicá `0011_live_dispatch` antes de iniciar
esta versión: la readiness espera ese head. El downgrade borra las filas en vivo pendientes
y restaura la restricción check anterior.

## Despertar del outbox al hacer commit

La revisión `0010_outbox_notify` agrega un trigger `AFTER INSERT` a nivel de sentencia sobre
`identity_outbox` que llama a `pg_notify('identity_outbox', '')`. PostgreSQL entrega
la notificación solo cuando la transacción que inserta hace commit. Una conexión
dedicada por proceso la escucha (`app/db/outbox_wake.py`) y despierta a los publishers de
recuperación, revocación de sesiones y preferencia de actividad, así que un evento sale
justo después de su commit y un proceso inactivo no emite consultas periódicas al outbox.

La notificación es una pista, no el registro del trabajo: la tabla del outbox sigue siendo la
fuente de verdad. Los publishers también se despiertan en cada (re)conexión del listener, ante
un reintento que programaron ellos mismos y en un barrido de seguridad.
`RECOVERY_PUBLISHER_POLL_INTERVAL_SECONDS` y
`SESSION_REVOCATION_PUBLISHER_POLL_INTERVAL_SECONDS` ahora configuran solo ese barrido
(por defecto 30 segundos); un deploy que todavía los configure en `1` sigue haciendo polling cada
segundo. Aplicá `0010_outbox_notify` antes de iniciar esta versión: la readiness espera
ese head y el trigger habilitado. El downgrade elimina solo el trigger y su
función. No se requiere ninguna variable de entorno ni dependencia nueva.

El [contrato compartido](../../discordia-infra/docs/contracts/platform-status-v1.md) registra el flujo, la semántica de reintentos,
la precedencia de estados y el despliegue coordinado. No se agregan variables de entorno.

## Observabilidad

Tres módulos en `app/core` implementan las reglas de logs, correlación y trazas compartidas
por los servicios backend de Discordia. No agregan comportamiento de negocio, ningún miembro
del cuerpo HTTP ni ningún campo de evento.

**Logs (`app/core/logs.py`).** `app/main.py` instala un único formatter JSON en el logger
raíz antes de que se cree la aplicación y hace que los loggers de Uvicorn propaguen
hacia él, así que cada línea del proceso tiene los mismos miembros. Esto se hace en el punto de entrada
del proceso, no en la factory de la aplicación, porque cambia estado de todo el proceso
y Uvicorn ofrece ese único momento entre la instalación de sus propios handlers y la escritura de
su primera línea. `LOG_LEVEL` lo lee una pequeña clase de configuración propia por el
mismo motivo: el logging debe funcionar antes de que se valide el objeto de configuración completo.

Users maneja credenciales, enlaces de recuperación y segundos factores, así que el formatter
elimina las filtraciones que no dependen de un punto de llamada. Las líneas de acceso se reconstruyen a partir del
método, el path y el estado sin el query string (la búsqueda de cuentas del staff recibe
un prefijo de email o nombre en `q`) y sin la dirección del peer. Los campos estructurados `extra`
se emiten solo para los loggers `app.*` y no pueden reemplazar un miembro compartido.
`LOG_LEVEL` se aplica solo a `app.*`; los loggers de bibliotecas quedan en `WARNING` y Uvicorn
en `INFO`, así que la salida de debug de terceros no revisada nunca está a una variable de distancia del
flujo de logs. Los puntos de llamada siguen una regla: identificadores y resultados, nunca un
email, contraseña, token, código, prueba de recuperación, encabezado de credenciales ni cuerpo de request.
Una dirección de recuperación desconocida o una contraseña rechazada se registran sin ningún identificador
de cuenta, en línea con la respuesta pública indistinguible.

Las líneas Info marcan los casos de uso de identidad después de que su transacción hace commit:
registro, resultado del login con contraseña/PIN/Google/segundo factor, refresh de sesión,
logout y revocación, solicitud de recuperación y restablecimiento de contraseña, enrolamiento
y eliminación del segundo factor, y suspensión o reactivación por el staff (registradas donde se
prepara la fila de auditoría, a la que solo llega una transición real). Las líneas Debug marcan los
límites de integración: la conexión a RabbitMQ y la publicación confirmada, la conexión `LISTEN`
del outbox, la verificación de la prueba de Google y el almacenamiento de avatares. El login con contraseña
se registra en el router de sesiones y no en `LoginService`.

**Correlación de requests (`app/core/request_context.py`).** Un middleware ASGI simple,
registrado último para que también envuelva las verificaciones de credenciales de Gateway y de servicios
internos, acepta un único `X-Request-ID` bien formado o crea un UUID4, lo guarda en una
variable de contexto mientras dura el request y lo devuelve en el encabezado de
la respuesta. El alfabeto y la longitud aceptados impiden que un llamador que llega directamente al puerto
del backend inyecte texto en el flujo de logs. El valor sigue vinculado cuando
un request falla con una excepción no manejada, así que la línea de traceback del servidor nombra
su request; Starlette escribe esa respuesta 500 genérica fuera de todo middleware
registrado, así que no tiene un `X-Request-ID` de Users (Kong agrega el suyo).

Users no llama a ningún otro servicio de Discordia, no sirve WebSocket y no consume
eventos, así que no hay a quién reenviarle el identificador. Los eventos se publican
solo desde workers de outbox en segundo plano, fuera de cualquier request: no se establece ningún `correlation_id`
de AMQP, el sobre JSON no cambia e `identity_outbox` no tiene ninguna columna de metadatos
para persistir el identificador sin una migración. Un request se une a sus
eventos a través de `event_id`, que el request registra cuando prepara un evento de recuperación o de
revocación de sesión y que el publisher registra en Debug cuando RabbitMQ lo
confirma. Las filas de avisos en vivo y de preferencia de actividad no se registran al prepararse.

**Trazas (tracing) (`app/core/tracing.py`).** OpenTelemetry está conectado pero inerte salvo que
`OTEL_EXPORTER_OTLP_ENDPOINT` esté presente en el entorno del proceso; la factory
entonces construye un único objeto `Tracing`. Sin esa variable, no existe ningún tracer provider, hilo de exporter
ni parche de biblioteca. El provider se pasa a cada instrumentación
de forma explícita en lugar de instalarse globalmente, así que un proceso puede construir varias
aplicaciones (como hacen los tests) sin compartir el estado del exporter. FastAPI se
instrumenta cuando se construye la aplicación; el exporter OTLP/HTTP (por lotes en
su propio hilo) y las instrumentaciones de SQLAlchemy, `httpx`, `urllib3`, `urllib` y aio-pika
arrancan con el lifespan y se quitan cuando termina.

El SQL se traza a través de SQLAlchemy porque su dialecto asyncpg usa sentencias
preparadas, que la instrumentación de asyncpg no observa; los spans contienen el
texto de la sentencia con placeholders, nunca los valores vinculados. Los spans de servidor excluyen las
sondas `/livez` y `/readyz` y los spans hijos ASGI por mensaje, y su
destino de request se guarda sin el query string. La instrumentación de aio-pika
agrega entradas de contexto de traza W3C a los encabezados de los mensajes AMQP, no al sobre JSON;
como la publicación ocurre en un worker en segundo plano, esos spans inician su propia
traza en lugar de continuar la del request. El origen local de avatares de desarrollo se
llama a través de `http.client` y no se traza. El flush al apagar espera
al collector como máximo el timeout de exportación OTLP.

Los gauges diarios de Datadog (`app/integrations/datadog.py`) son una métrica de producto,
no telemetría de requests, y no cambian.
