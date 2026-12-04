> Traducción al español de [`README.md`](README.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# discordia-users

Es dueño de las cuentas, la autenticación, las sesiones y los perfiles de usuario de Discordia.

Los datos de cuenta y de perfil comparten un servicio y una base de datos PostgreSQL porque
forman un único límite de identidad y se leen o modifican juntos en los flujos
comunes. Las capacidades de perfil pertenecen a un módulo dedicado dentro de este servicio;
no son un deploy ni una base de datos separados.

Revisá la [Arquitectura](docs/architecture-es.md) antes de agregar módulos o contratos
entre servicios.

## Requisitos

- Python 3.13
- `uv` 0.12.5 o compatible
- PostgreSQL 17
- RabbitMQ 4 cuando está habilitada la publicación de recuperación o de revocación de sesiones

## Configuración inicial

```bash
cp .env.example .env
uv sync --locked --all-groups
```

Antes de ejecutar localmente, reemplazá los dos placeholders de contraseña en `.env` por las
credenciales de ejecución y de migración de Users correspondientes, provistas a través de la
[configuración de Infra](../discordia-infra/README.md#configuration). Mantené `.env` ignorado;
usá credenciales separadas para los tests de integración.

Generá una vez el par de claves RS256 local desde Infra antes de iniciar Users:

```bash
(cd ../discordia-infra && bash scripts/prepare-users-auth-keypair.sh generate .secrets/auth/users)
```

La clave privada ignorada la carga solo Users. Su mitad pública está reservada para
la verificación en Gateway. Ver el [registro de decisión de autenticación](docs/adr/0001-authentication-and-session-identity-es.md)
para el fundamento de los tokens, las sesiones, la rotación y el almacenamiento en el cliente.

Users realiza los hashes y las verificaciones de contraseñas con Argon2id en hilos worker sin mantener
recursos de base de datos. `AUTH_PASSWORD_VERIFY_CONCURRENCY` acota su trabajo combinado
intensivo en memoria por proceso; protege los recursos locales pero no reemplaza los límites
por cuenta/IP de Gateway. El nombre de variable establecido se conserva por compatibilidad con los deploys.

El manejo de solicitudes de recuperación de contraseña está desactivado por defecto. Habilitar
`RECOVERY_ENABLED` requiere `RECOVERY_ENVELOPE_KEY_ID` y una `RECOVERY_ENVELOPE_KEY`
en Base64URL sin padding que se decodifique en exactamente 32 bytes. Infra debe proveer la misma
clave dedicada a Notifications; nunca la commitees ni reutilices una clave de firma de access tokens.
Las solicitudes habilitadas se limitan a una emisión aceptada por cuenta por minuto, crean un
token de una hora y devuelven la misma respuesta genérica para cuentas conocidas, desconocidas, suspendidas y
en throttle. El rate limiting de recuperación por Gateway/IP sigue siendo una política de borde separada.
Ver el [registro de decisión de solicitudes de recuperación](docs/adr/0004-password-recovery-request-acceptance-es.md)
para el fundamento del token, la concurrencia, la transacción y el aspecto entre servicios.

La aplicación y la sonda de readiness usan la identidad de ejecución configurada mediante
`DATABASE_USER` y `DATABASE_PASSWORD`. Alembic usa la identidad separada
`DATABASE_MIGRATION_USER` y `DATABASE_MIGRATION_PASSWORD`. Ambas comparten
`DATABASE_HOST`, `DATABASE_PORT` y `DATABASE_NAME`. El ejemplo apunta al
puerto de base de datos publicado por `discordia-infra`; Compose inyecta su dirección interna.
`HEALTH_READINESS_TIMEOUT_SECONDS` controla solo el plazo de la sonda de dependencias.

## Migraciones

Aplicá las migraciones antes de iniciar el servicio:

```bash
uv run alembic upgrade head
uv run alembic check
```

Generá una revisión después de agregar o cambiar modelos:

```bash
uv run alembic revision --autogenerate -m "change description"
```

## Ejecución

```bash
uv run uvicorn app.main:app --host 127.0.0.1 --port 8000
```

El entorno Docker lo gestiona el repositorio `discordia-infra`.
Las URL directas de abajo son para diagnóstico y desarrollo local; evitan pasar por Kong.
Los clientes de la aplicación deben usar el gateway.

| Endpoint | Proceso local | Docker Compose |
| --- | --- | --- |
| Liveness | `http://127.0.0.1:8000/livez` | `http://127.0.0.1:18000/livez` |
| Readiness | `http://127.0.0.1:8000/readyz` | `http://127.0.0.1:18000/readyz` |
| OpenAPI | `http://127.0.0.1:8000/docs` | `http://127.0.0.1:18000/docs` |
| Registro | `http://127.0.0.1:8000/api/v1/users` | `http://127.0.0.1:18000/api/v1/users` |
| Solicitud de recuperación | `http://127.0.0.1:8000/api/v1/users/password-recovery-requests` | `http://127.0.0.1:18000/api/v1/users/password-recovery-requests` |
| Restablecimiento de contraseña | `http://127.0.0.1:8000/api/v1/users/password-resets` | `http://127.0.0.1:18000/api/v1/users/password-resets` |
| Login | `http://127.0.0.1:8000/api/v1/users/sessions` | `http://127.0.0.1:18000/api/v1/users/sessions` |
| Enrolamiento de PIN | `http://127.0.0.1:8000/api/v1/users/me/pin-credentials` | `http://127.0.0.1:18000/api/v1/users/me/pin-credentials` |
| Login con PIN | `http://127.0.0.1:8000/api/v1/users/sessions/pin` | `http://127.0.0.1:18000/api/v1/users/sessions/pin` |
| Estado de 2FA | `http://127.0.0.1:8000/api/v1/users/me/two-factor` | `http://127.0.0.1:18000/api/v1/users/me/two-factor` |
| Configuración de TOTP | `http://127.0.0.1:8000/api/v1/users/me/two-factor/totp` | `http://127.0.0.1:18000/api/v1/users/me/two-factor/totp` |
| Login con 2FA | `http://127.0.0.1:8000/api/v1/users/sessions/two-factor` | `http://127.0.0.1:18000/api/v1/users/sessions/two-factor` |
| Refresh | `http://127.0.0.1:8000/api/v1/users/sessions/refresh` | `http://127.0.0.1:18000/api/v1/users/sessions/refresh` |
| Logout | `http://127.0.0.1:8000/api/v1/users/sessions/current` | `http://127.0.0.1:18000/api/v1/users/sessions/current` |
| Bloqueos de usuarios | `http://127.0.0.1:8000/api/v1/users/me/blocks` | `http://127.0.0.1:18000/api/v1/users/me/blocks` |
| Suspensión de cuentas | `http://127.0.0.1:8000/api/v1/users/admin/{user_id}/suspensions` | `http://127.0.0.1:18000/api/v1/users/admin/{user_id}/suspensions` |

`POST /internal/v1/session-validations` es el contrato interno de Gateway y no debe
publicarse como ruta para clientes. El refresh/logout por cookie requiere
`AUTH_REFRESH_COOKIE_ALLOWED_ORIGINS`;
las operaciones nativas con token en el cuerpo no usan la autoridad ambiental del navegador.
Las cookies de navegador por HTTPS son Secure, SameSite=None y Partitioned para que Web y Gateway
puedan usar hosts de Render distintos; HTTP local mantiene SameSite=Lax. Mantené el origen
exacto del navegador en la allowlist para el deploy HTTPS.
La producción en Render requiere el `GATEWAY_SERVICE_CREDENTIAL`, solo de ejecución, tanto en
las rutas de clientes como en las de validación de sesiones. Kong lo inyecta después de quitar cualquier
valor provisto por el cliente; liveness y readiness siguen siendo públicas.

## Bloqueos de usuarios y política de contacto privado

Los usuarios autenticados gestionan solo sus propios bloqueos dirigidos a través de Gateway:

- `PUT /api/v1/users/me/blocks/{target_user_id}` crea un bloqueo y devuelve un
  `204` vacío. Los requests repetidos y concurrentes son no-ops exitosos. Un destino
  desconocido devuelve `404`; bloquearte a vos mismo devuelve `422`.
- `DELETE /api/v1/users/me/blocks/{target_user_id}` elimina un bloqueo y devuelve
  `204`, incluso cuando la relación ya no existe.
- `GET /api/v1/users/me/blocks/{target_user_id}` devuelve `{"blocked": true|false}`.
- `GET /api/v1/users/me/blocks` devuelve una página, de más nuevo a más viejo, como
  `{"blocks": [{"user_id": "...", "blocked_at": "..."}], "next_cursor": "..."}`.
  `limit` es 50 por defecto y está acotado entre 1 y 100. Un cursor eliminado o ajeno
  devuelve `422`; los clientes reinician desde la primera página.

La dirección guardada importa: si A bloquea a B, B no puede iniciar un contacto privado
con A. La dirección inversa no cambia. Las conversaciones existentes no se borran,
y esta capacidad no termina llamadas ni modifica perfiles. Todos los resultados públicos son
no cacheables y derivan al dueño de la relación del encabezado de usuario canónico de Gateway;
los llamadores no pueden proveer otro ID de quien bloquea.

Communications consume `POST /internal/v1/contact-decisions` con
`{"initiator_user_id": "...", "recipient_user_id": "..."}` y recibe solo
`{"allowed": true|false}`. Se rechaza exactamente cuando el destinatario bloqueó al
iniciador. La existencia de la cuenta, la admisión a conversaciones, el historial de mensajes y el estado de las llamadas
siguen en sus servicios dueños. Esta ruta no es una API para clientes y usa la
credencial separada `INTERNAL_SERVICE_CREDENTIAL` en `INTERNAL_SERVICE_AUTH_HEADER`, que por defecto
es `X-Service-Authorization`. El arranque en producción requiere esa credencial; la configuración
local vacía depende del aislamiento de red.

La migración `0002_user_blocks` agrega una tabla vacía, así que no necesita backfill de datos y
no reescribe las filas de cuentas existentes. Le otorga al rol de ejecución solo `SELECT`,
`INSERT` y `DELETE`. El downgrade elimina todas las relaciones de bloqueo y, por lo tanto, es
destructivo de datos. El contrato y el fundamento de la dirección están registrados en el
[ADR 0010](docs/adr/0010-directed-user-blocks-es.md).

## Bloqueo del login con contraseña

Users cuenta las contraseñas incorrectas consecutivas por cuenta. La quinta bloquea el login
con contraseña de esa cuenta por 15 minutos; durante el bloqueo se rechaza incluso la contraseña
correcta. Una contraseña correcta fuera de un bloqueo borra el conteo, y también lo hace un
restablecimiento de contraseña. Todo rechazo es el mismo `401 invalid_credentials` no cacheable, así que la
respuesta nunca dice si la cuenta existe o está bloqueada. El inicio de sesión con Google y con PIN de dispositivo
no se ve afectado por este bloqueo.

Esta es la mitad por cuenta del rate limiting del login; Gateway aplica la mitad por IP.
Aplicá la única migración nueva `0012_password_login_lockout` antes de iniciar esta
versión: la readiness requiere esa revisión. Agrega dos columnas a `users`, no reescribe
filas y no necesita ningún permiso, variable de entorno ni dependencia nuevos. El downgrade
elimina las columnas y cualquier bloqueo activo. La regla, sus alternativas y el costo
aceptado (cualquiera que conozca un email puede mantener bloqueado su login con contraseña) están en el
[ADR 0015](docs/adr/0015-per-account-password-login-lockout-es.md).

## Acceso con PIN ligado al dispositivo

Un cliente nativo autenticado enrola una instalación con
`POST /api/v1/users/me/pin-credentials` y `{"pin":"123456"}`. Los PIN contienen solo
de 6 a 64 dígitos ASCII. Users vuelve a verificar que la cuenta esté activa, guarda material
verificador protegido y devuelve una única vez un `device_credential` de 43 caracteres. El cliente
debe guardar esa credencial en el almacenamiento seguro de la plataforma; no es un ID público del dispositivo
y no debe registrarse en logs, sincronizarse ni ubicarse en el almacenamiento común de la aplicación.
Volver a llamar al enrolamiento crea otra credencial de instalación independiente; el listado de
dispositivos y la eliminación remota quedan fuera de DIS-323.

`POST /api/v1/users/sessions/pin` acepta la credencial del dispositivo y el PIN y devuelve
la respuesta de sesión nativa existente, incluido un refresh token en el cuerpo de la respuesta. No
acepta email ni contraseña. Una instalación distinta no tiene credencial y,
por lo tanto, no puede usar el PIN. Esto es una vinculación con el dispositivo basada en la posesión, no una
atestación de hardware: un compromiso de la plataforma que copie ambos valores puede hacerse pasar por ese dispositivo.

Users guarda solo el SHA-256 de la credencial aleatoria del dispositivo y el Argon2id de una
combinación inequívoca de credencial y PIN. Cinco intentos incorrectos consecutivos bloquean
esa credencial por 15 minutos. El quinto intento y los posteriores devuelven el no cacheable
`423 pin_temporarily_locked` con `retry_at`, dirigiendo al cliente a la autenticación completa
con email/contraseña. Las fallas anteriores, las credenciales desconocidas, el estado de seguridad
de la cuenta modificado y las cuentas suspendidas devuelven el mismo `401 invalid_pin_credentials`.
Un intento exitoso borra las fallas previas. Un restablecimiento de contraseña u otro cambio de versión
de seguridad a nivel de cuenta invalida las credenciales enroladas bajo la versión anterior.

Estas rutas son contratos de Users. La exposición y los rate limits en Gateway y el almacenamiento seguro
y la UI de Android pertenecen a subissues posteriores de DIS-19; hasta que se integren, las URL
directas son solo para diagnóstico y tests del servicio. No se requiere ninguna variable de entorno ni
dependencia nueva. El fundamento de seguridad y concurrencia está en el
[ADR 0012](docs/adr/0012-device-bound-pin-authentication-es.md).

## Autenticación de dos factores con TOTP

Un usuario autenticado inicia un enrolamiento pendiente de diez minutos con
`POST /api/v1/users/me/two-factor/totp`. Users devuelve una URI de aprovisionamiento `otpauth://`;
Web o Android generan la imagen QR. La semilla sigue cifrada en PostgreSQL
y no afecta el login hasta que `POST /api/v1/users/me/two-factor/totp/confirmation`
acepta un código actual de seis dígitos. La confirmación activa TOTP y devuelve diez
códigos de recuperación aleatorios exactamente una vez. En la base de datos quedan solo sus digests SHA-256.

Cuando el 2FA está activo, un request válido de email/contraseña a `POST /api/v1/users/sessions`
devuelve `202` con un challenge opaco de cinco minutos y ninguna credencial de acceso ni de refresh.
`POST /api/v1/users/sessions/two-factor` acepta ese challenge con exactamente un código TOTP
o de recuperación. El éxito consume el challenge y crea la sesión común en
una transacción. El consumo del código de recuperación es parte de esa transacción, y el último
contador TOTP aceptado impide el replay. Cinco códigos incorrectos consumen el challenge y
requieren un nuevo login con contraseña. Las sesiones existentes no se revocan cuando se habilita
o deshabilita el 2FA.

`DELETE /api/v1/users/me/two-factor` requiere la contraseña actual y elimina la
configuración, los códigos de recuperación restantes y los challenges pendientes. Configurá
`TWO_FACTOR_ENABLED`, `TWO_FACTOR_ENCRYPTION_KEY_ID` y una `TWO_FACTOR_ENCRYPTION_KEY`
dedicada de 32 bytes en Base64URL antes de exponer estas rutas. Nunca reutilices la clave del
sobre de recuperación ni la del JWT. Aplicá la migración `0005_two_factor_authentication`; su
downgrade destruye toda configuración de 2FA y todo código de recuperación. El contrato completo de requests,
respuestas y errores está en [Autenticación de dos factores](docs/two-factor-authentication.md),
con el fundamento de seguridad en el [ADR 0013](docs/adr/0013-totp-challenges-and-recovery-codes-es.md).

## Suspensión administrativa de cuentas

`POST /api/v1/users/admin/{user_id}/suspensions` suspende una cuenta existente.
No tiene cuerpo de request y devuelve un `204` vacío cuando la cuenta fue suspendida o
ya estaba suspendida. Los clientes de la aplicación, incluido Backoffice, deben llamar a esta
ruta a través de Gateway; las URL directas de Users de arriba son solo para diagnóstico y
desarrollo local, y el puerto privado de Users no es una API para clientes.

Gateway valida la sesión actual del llamador, elimina los encabezados de identidad provistos por el cliente
y le provee a Users la identidad canónica y el contexto de staff. Users igualmente
autoriza el flag de staff antes de buscar el destino, así que un llamador autenticado que no es staff
recibe `403 staff_required` sin enterarse de si esa cuenta existe.
Un contexto de identidad de Gateway ausente, ambiguo o no canónico recibe `401`;
un llamador de staff autorizado recibe `404 account_not_found` para un destino desconocido;
y un UUID de destino inválido recibe la respuesta segura estándar `422 invalid_request`.
Toda respuesta es `Cache-Control: no-store`.

La primera transición exitosa establece el estado del destino en `suspended`, avanza su
versión de seguridad una vez, registra una acción de auditoría atribuida al staff, revoca cada sesión
activa con el motivo `suspension` y crea una fila de outbox
`users.session_revoked.v1` con el formato existente por cada sesión que cambió. Estas escrituras
hacen commit juntas. Las solicitudes de suspensión repetidas y concurrentes son idempotentes:
devuelven `204` sin otro avance de versión, acción de auditoría, revocación ni evento.
La verificación sincrónica de sesión de Gateway rechaza las credenciales anteriores después del commit; el
publisher del outbox luego le pide a Communications que desaloje los sockets ya abiertos y puede
demorarse mientras RabbitMQ no está disponible.

Una solicitud de recuperación habilitada acepta `{"email":"learner@example.com"}` y siempre
devuelve HTTP `202` con un mensaje genérico para una entrada válida. Users guarda solo el
hash SHA-256 del token. El destinatario y el bearer en texto plano se sellan en memoria usando el
contrato AES-256-GCM versión uno mantenido por Notifications, y la fila de restablecimiento más la
intención de outbox protegida hacen commit de forma atómica. Cuando `RECOVERY_PUBLISHER_ENABLED` es true,
un worker en segundo plano acotado publica ese trabajo durable en RabbitMQ con enrutamiento
obligatorio y confirmaciones del publisher. Las fallas del broker se registran y se reintentan sin
hacer fallar la API de solicitudes; al trabajo confirmado o vencido se le borran los bytes protegidos.
Gateway todavía no expone esto como una ruta de aplicación no autenticada ni aplica su
límite de borde específico de recuperación. Por lo tanto, las URL directas de arriba son solo para diagnóstico
y tests hasta que se complete esa integración.

La aceptación de solicitudes y la publicación son interruptores independientes para que el trabajo ya aceptado pueda
drenarse mientras las nuevas solicitudes de recuperación están desactivadas. El host, el puerto, la credencial de ejecución,
el virtual host, el timeout de conexión y el timeout de confirmación de publicación de RabbitMQ usan las variables
`RABBITMQ_*` documentadas en `.env.example`. DIS-114 es dueño de habilitarlas y mapearlas en el
flujo de Compose deployado. La transacción de publicación, la ventana de duplicados, el calendario de reintentos,
el comportamiento ante el vencimiento y el límite de sesión se explican en el
[ADR 0007](docs/adr/0007-recovery-outbox-publication-es.md).

Cuando `SESSION_REVOCATION_PUBLISHER_ENABLED` es true, un worker acotado separado reclama
solo filas `users.session_revoked.v1` y las reintenta hasta que RabbitMQ confirma el enrutamiento.
Este camino asincrónico cierra los WebSockets que se autenticaron antes del logout; los nuevos
requests HTTP y handshakes se rechazan de forma sincrónica por la validación de sesión actual.

El consumo del restablecimiento de contraseña sigue disponible de forma independiente de la emisión de nuevas solicitudes, para que un
enlace de una hora ya emitido no se invalide al desactivar la entrega. El cliente envía
el ID de restablecimiento, el bearer de 43 caracteres, la nueva contraseña y la confirmación a
`POST /api/v1/users/password-resets`. Un `204` exitoso y no cacheable consume el enlace,
cambia la contraseña, avanza la versión de seguridad de la cuenta y revoca toda sesión
existente sin crear un login de reemplazo. Los enlaces vencidos, revocados, consumidos, desconocidos y
que no coinciden comparten un único resultado `400 invalid_recovery_link`. Ver el
[registro de decisión del restablecimiento de contraseña](docs/adr/0006-password-reset-consumption-es.md) para el
fundamento de la transacción, la concurrencia, los errores y la invalidación de sesiones.

## Listado administrativo de usuarios

El staff usa `GET /api/v1/users/admin` a través de Gateway. Users autoriza al staff
global antes de consultar cuentas; los roles de comunidad no otorgan esta capacidad.
Gateway valida la sesión actual y provee los encabezados de identidad canónicos.
Los deploys públicos directos requieren el `GATEWAY_SERVICE_CREDENTIAL` existente;
los entornos locales sin él deben mantener el aislamiento de red.

Parámetros de consulta:

- `q`: prefijo literal opcional de email **o** de nombre visible, sin distinguir mayúsculas de minúsculas y
  con los espacios circundantes eliminados. La longitud máxima es de 254 caracteres. Una entrada vacía
  lista todas las cuentas. `q=ada` coincide con `Ada Lovelace` o `ada@example.test`, pero
  `q=lovelace` no coincide con ese nombre. `%`, `_` y la barra invertida son literales.
- `status`: opcional, `active` o `suspended`; se combina con el prefijo de búsqueda.
- `limit`: por defecto 50, mínimo 1, máximo 100.
- `cursor`: el UUID devuelto como `next_cursor` en la página anterior.

La respuesta es `{"users": [...], "next_cursor": "<UUID>"}`. Cada resumen contiene
solo `id`, `email`, `name`, `status` y `created_at`. Nunca incluye contraseñas,
sesiones, datos de recuperación, versiones de seguridad ni historial de auditoría. Los resultados usan
momento de creación y UUID descendentes; no hay conteo total. La última página tiene
`next_cursor: null`; sin coincidencias devuelve `users: []`.

Reiniciá la paginación después de cambiar `q` o `status`. Un cursor desconocido, o un ancla
que ya no coincide por un cambio de nombre del perfil o de estado de la cuenta, devuelve
`422`. Cada lectura refleja los datos confirmados actuales; las páginas no congelan un snapshot
entre requests. Una identidad ausente o ambigua devuelve `401`, quien no es staff recibe
`403 {"detail": "Platform staff required"}`, y los cursores desactualizados devuelven
`422 {"detail": "Invalid user list cursor"}`. Los parámetros de consulta inválidos o desconocidos usan la
respuesta depurada `422 invalid_request` de Users. El éxito y los errores esperados usan
`Cache-Control: no-store`.

Los índices existentes de creación/estado de cuentas y de prefijo de email/nombre soportan este contrato.
No se requiere ninguna migración, variable de entorno, dependencia ni ruta de Gateway nueva.
Backoffice consume la API en DIS-244; la suspensión sigue siendo un trabajo separado en DIS-237.

Verificá el login real, los filtros, la paginación, el rechazo de encabezados falsificados, la pérdida de autoridad de staff,
el logout y el rechazo de actores suspendidos con este runner aislado:

```bash
bash tests/integration/assert-admin-users-flow.sh
```

Construye Users y Gateway reales, usa bases de datos descartables y puertos dinámicos,
y elimina solo su propio stack. También verifica la reactivación con una suspensión
solo de fixture, el rechazo de los access/refresh anteriores y un login/perfil nuevo. Los casos de PostgreSQL se ejecutan con
`RUN_POSTGRES_INTEGRATION_TESTS=1` y los fixtures de integración existentes.

## Expediente de investigación del staff

El staff lee la parte de Users de un expediente de investigación con
`GET /api/v1/users/admin/{user_id}` a través de Gateway. La respuesta contiene:

- `account`: el resumen del directorio (`id`, `email`, `name`, `status`, `created_at`);
- `activity`: `start_date`/`end_date` para los últimos 30 días UTC inclusive que terminan hoy,
  los `active_days` distintos en esa ventana (los más nuevos primero) y `tracking_started_at`.
  Los días anteriores al inicio del seguimiento son desconocidos, no inactivos;
- `account_actions`: las 20 acciones de plataforma más nuevas (`suspended`, `reactivated`,
  `staff_granted`, `staff_revoked`) con `origin`, `actor_user_id` anulable, el
  nombre visible actual del actor y `created_at`, más `more_account_actions`.

Users autoriza al staff antes de buscar el destino: una identidad ausente o ambigua
devuelve `401`, quien no es staff recibe `403 {"detail": "Platform staff required"}`, una
cuenta desconocida `404 {"detail": "Account not found"}` y un UUID mal formado el depurado
`422 invalid_request`. Toda respuesta es `Cache-Control: no-store`. Nunca se devuelven las versiones
de seguridad, los motivos, las sesiones ni las credenciales. Los días de actividad solo
dicen que ese día ocurrió un request validado o un inicio de sesión. Las membresías en servidores,
los reportes y la moderación de comunidades vienen de Servers; Backoffice los compone.
No se agrega ninguna migración, variable de entorno, dependencia ni ruta de Gateway.

## Reactivación administrativa de cuentas

El staff envía `POST /api/v1/users/admin/{user_id}/reactivations` a través de Gateway;
no se requiere cuerpo de request. Users reutiliza la identidad administrativa confiable
y autoriza al staff global antes de buscar la cuenta destino. Un rol de
comunidad no otorga esta capacidad. El enrutamiento protegido existente de Gateway cubre
este endpoint sin cambios de configuración.

El éxito devuelve un `204` no cacheable sin cuerpo, incluso cuando la cuenta
ya está activa. Una identidad ausente o inválida devuelve `401`, quien no es staff recibe
`403 {"detail": "Platform staff required"}`, un destino desconocido autorizado devuelve
`404 {"detail": "Account not found"}`, y un UUID inválido devuelve el existente
y depurado `422 invalid_request`. Estas respuestas usan `Cache-Control: no-store`.

Para una cuenta suspendida, una transacción con bloqueo de cuenta primero restaura `active`,
avanza la versión de seguridad, actualiza el timestamp de la cuenta y registra una acción
`reactivated` del staff en la nueva versión. También revoca cualquier sesión restante
no revocada con el motivo existente `suspension` y escribe un evento de outbox estándar
`users.session_revoked.v1` por cada sesión recién revocada. Se preservan los timestamps
y motivos de revocación existentes. Todas las escrituras hacen commit o rollback
juntas. El publisher existente entrega estos eventos cuando está habilitado.

Los access tokens y las credenciales de refresh anteriores siguen siendo inválidos; la reactivación no
crea una sesión. El usuario debe volver a iniciar sesión antes de acceder a su perfil.
La reactivación repetida o concurrente de una cuenta activa no cambia su
versión, su auditoría ni sus sesiones, incluido un login nuevo creado después de la reactivación.
No se agrega ninguna migración, dependencia ni variable de entorno. La suspensión en sí
y la UI de confirmación de Backoffice siguen siendo capacidades separadas.

## Otorgamiento de staff de plataforma

El registro siempre crea cuentas que no son staff y toda ruta administrativa
requiere un llamador de staff, así que la primera cuenta de Backoffice no puede crearse a través de
la API. Un operador promueve una cuenta **ya registrada** con un único comando.
Para un proceso local, lee la configuración de migraciones del `.env` creado en
[Configuración inicial](#configuración-inicial):

```bash
uv run python -m app.modules.identity.administration.grant_staff learner@example.com
```

Stack local de Compose (desde `discordia-infra`, con el stack construido a partir de esta versión
y en ejecución). El job de migración de un solo uso ya lleva la configuración correcta:

```bash
docker compose run --rm --no-deps users-migrations \
  python -m app.modules.identity.administration.grant_staff learner@example.com
```

En producción se ejecuta de la misma forma en que se aplican las migraciones de producción: desde una
estación de trabajo confiable con un checkout de la revisión deployada de Users. Exportá `DATABASE_HOST`,
`DATABASE_PORT`, `DATABASE_NAME`, `DATABASE_MIGRATION_USER`,
`DATABASE_MIGRATION_PASSWORD` y `DATABASE_RUNTIME_ROLE` para la base de datos deployada,
exactamente como para `uv run alembic upgrade head`, y ejecutá el primer comando. Exportá las
seis: las variables exportadas sobrescriben un `.env` local, y si falta una se usaría
silenciosamente su valor local. Nunca escribas estos valores en un archivo commiteado, un
ticket ni un chat.

El comando se conecta con la identidad de migración, no con la de ejecución. Los permisos
de la migración inicial también le permitirían al rol de ejecución hacer estas escrituras, así que esto
no es un límite aplicado por la base de datos. Se usa la configuración de migraciones porque es
lo que un operador ya tiene, y está completa con esas seis variables;
la configuración de ejecución requeriría además la clave de firma y los demás secretos de
la API. La API nunca ejecuta este código: no es una ruta ni un paso del arranque.

Lo que hace un otorgamiento exitoso, en una única transacción que bloquea primero la
cuenta (el mismo orden que el login, el refresh, la suspensión y la reactivación):

- establece `users.is_staff`, avanza la versión de seguridad y actualiza el timestamp;
- agrega una acción de cuenta `staff_granted` con origen `bootstrap` y sin actor,
  que el expediente de investigación del staff lista como cualquier otra acción;
- revoca las sesiones abiertas de la cuenta con el motivo `staff_change` y escribe una
  fila de outbox `users.session_revoked.v1` por cada sesión revocada.

**La cuenta debe volver a iniciar sesión.** La validación de sesiones lee `is_staff` de la
cuenta en cada request y ningún token lo lleva, pero el otorgamiento termina deliberadamente
las sesiones abiertas antes de él, así que las credenciales de acceso y de refresh anteriores dejan de
funcionar. El siguiente login devuelve `is_staff: true`.

El comando es idempotente: una cuenta que ya es staff se informa y se deja
intacta (sin nueva versión, acción, revocación ni evento), y dos ejecuciones concurrentes
registran una única transición. A una cuenta suspendida se le puede otorgar staff pero igual no puede
iniciar sesión hasta que se la reactive; la salida lo indica. La salida nombra la cuenta solo por
UUID y nunca imprime el email, la dirección de la base de datos ni las credenciales.

| Código de salida | Significado |
| --- | --- |
| `0` | Se otorgó staff, o la cuenta ya era staff |
| `1` | No hay ninguna cuenta registrada con ese email; no cambió nada |
| `2` | Falta el argumento de email, o faltan o son inválidas las variables `DATABASE_*` (se listan los nombres) |
| `3` | La base de datos no estaba alcanzable, rechazó el login o agotó el timeout en el bloqueo de la cuenta; volvé a ejecutarlo |

No hay ningún comando para revocar el staff. No se agrega ninguna migración, dependencia ni variable
de entorno.

## Perfiles públicos (DIS-24)

`GET /api/v1/users/{target_user_id}/profile`, autenticado, devuelve exactamente
`user_id`, `name`, `avatar` anulable y `description`. Cualquier cuenta autenticada
actual puede leer un destino explícito; no se requiere una comunidad compartida. Los destinos desconocidos
y suspendidos producen el mismo 404 que no revela nada. Una falla de dependencias es
503, no evidencia de que un destino no esté disponible. Las respuestas controladas son
`Cache-Control: no-store`. El email, el registro, el estado personalizado, la preferencia manual
de actividad, las credenciales y los mensajes quedan excluidos de la proyección.

Users es dueño solo de la identidad/foto/descripción y de la disponibilidad de cuentas activas.
Servers es dueño de las comunidades en común actuales; Communications es dueño de la presencia
efectiva. El cliente combina esos contratos sin una llamada de Users a Servers,
una nueva proyección ni una escritura de perfil. Ver el [ADR0014](docs/adr/0014-public-profile-visibility-es.md)
y el [contrato canónico](../discordia-infra/docs/contracts/public-profile-v1.md).
Este cambio no agrega migraciones, variables de entorno ni dependencias.

`bash tests/integration/assert-public-profile-flow.sh` construye servicios reales y descartables de
Users/Servers/Gateway, verifica la aplicación de sesiones, los campos mínimos,
la membresía mutua/salida/reingreso y la paridad ante suspensiones, y elimina su propio stack.
Configurá `DISCORDIA_INFRA_ROOT`, `DISCORDIA_SERVERS_ROOT` y `DISCORDIA_GATEWAY_ROOT`
solo para seleccionar fuentes de test hermanas. Los nombres DNS de servicios no usados resuelven a un
eco de fixture; esto no prueba mensajería, medios, proveedores ni UI de dispositivos.

## Perfiles y subidas de avatar

`POST /api/v1/users/profile-names`, autenticado, acepta `{"user_ids": ["<UUID>"]}`
con 1 a 50 entradas, incluidos duplicados. Devuelve una lista JSON solo de resúmenes
`{"user_id": "<UUID>", "name": "<current name>", "avatar": null, "custom_status": ""}`, una vez por ID conocido en
el orden de la primera solicitud. Los ID desconocidos se omiten; si todos son desconocidos devuelve `[]`.
Los lotes inválidos/vacíos/demasiado grandes y los campos extra reciben una respuesta 422 segura.
Las respuestas usan `Cache-Control: no-store`.

Los nombres, los estados personalizados y las URL de avatar anulables son visibles para cualquier cuenta con una sesión
autenticada por Gateway válida actualmente, incluidas las cuentas sin un canal compartido. Esta ruta no revela
la presencia de voz ni otorga acceso a canales; Communications/Servers son dueños de esas verificaciones.
Usá los ID de usuario de la presencia autorizada, no ID temporales de participante ni de sesión.
El campo aditivo `avatar` es la URL de la imagen guardada actualmente o `null`; los clientes existentes
que solo usan nombres pueden ignorarlo. Esta operación de resumen no devuelve bytes de imagen, descripciones, emails ni fechas
de registro. No hay búsqueda por nombre. Ver el
[ADR 0009](docs/adr/0009-authenticated-profile-name-lookup-es.md).

Desde este repositorio, `bash tests/integration/assert-profile-names-flow.sh`
construye un stack de Compose aislado y verifica la búsqueda usando el ID de usuario de un participante
de voz realmente admitido, la visibilidad entre cuentas, los perfiles renombrados, los límites del lote,
la identidad falsificada y el rechazo después del logout. Requiere Docker y los checkouts hermanos de
Infra, Gateway, Servers y Communications. Usa credenciales de test descartables
y limpia su propio stack sin cambiar los deploys existentes.

El Compose local de Infra provee un pequeño origen de imágenes para probar avatares sin una
cuenta de Cloudinary. Envía las subidas a través de `CDN_UPLOAD_URL` con el `CDN_UPLOAD_CREDENTIAL`
solo de ejecución y persiste las URL de navegador bajo `CDN_PUBLIC_URL`. Las tres
deben configurarse juntas; la URL pública debe ser HTTP de loopback o coincidir con la
dirección exacta, no secreta, de pruebas locales `CDN_ALLOWED_LAN_IPV4` provista por Infra.
Esta configuración opcional está vacía por defecto; no descubre adaptadores dentro
del servicio. Producción rechaza tanto la opción de LAN como el origen local.
Un proceso directo de Users sin configuración de almacenamiento puede
igual editar el texto del perfil pero no puede subir un avatar. Las credenciales completas de Cloudinary
tienen prioridad sobre el origen local cuando se proveen ambos.

`GET /api/v1/users/me/profile`, autenticado por Gateway, devuelve `name`, `avatar`,
`description`, `custom_status` y `registered_at`. `PATCH` en el mismo path acepta los campos
multipart `name`, `description`, `custom_status` y `avatar`. Los campos omitidos no cambian;
las descripciones vacías borran la bio, y los nombres vacíos o con solo espacios se rechazan.
Los nombres se recortan y se limitan a 100 caracteres; las descripciones permiten 500. Los caracteres
nulos se rechazan. Un PATCH vacío devuelve el perfil existente sin cambios.

El estado personalizado se recorta y se limita a 64 code points Unicode (no unidades UTF-16).
Un `custom_status` omitido lo conserva; uno vacío o con solo espacios lo borra. Sin estado
configurado es el string vacío en los resúmenes propios y entre cuentas. Es texto plano,
independiente de la disponibilidad en línea/ausente, sin vencimiento ni evento de perfil en vivo.
Los clientes aplican su propio resultado guardado de inmediato y refrescan los de los demás al entrar
a la vista o recuperar el foco. Los clientes anteriores ignoran este campo aditivo; los clientes nuevos toleran su
ausencia en backends anteriores.

Aplicá la única migración nueva `0007_custom_status` y deployá Users antes que los clientes.
Los perfiles existentes y los escritores anteriores usan por defecto un estado vacío. La readiness requiere
esta revisión. No se necesitan nuevas variables de entorno ni tablas. Hacé rollback de la
aplicación antes de hacer downgrade de esta columna; el downgrade descarta los estados guardados.

Los avatares deben decodificarse como JPEG, PNG o WebP, coincidir con el tipo MIME declarado, entrar en
5 MiB y contener como máximo 16 megapíxeles. Una entrada inválida devuelve 422 sin ninguna
escritura en el perfil. Los perfiles inexistentes devuelven 404 y las fallas del proveedor devuelven un
502 seguro. Las respuestas no son cacheables. Este endpoint no acepta un ID de usuario destino.

Configurá las tres variables `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY` y
`CLOUDINARY_API_SECRET` para un proceso local directo de Users. Para Compose, usá los
nombres `USERS_CLOUDINARY_*` en el `.env` ignorado de Infra. Dejarlos vacíos en
Compose selecciona el origen local de imágenes; las credenciales parciales hacen fallar el arranque.
Nunca expongas estos secretos a los clientes. El SDK tiene un timeout de socket de dos segundos
y dos lugares de subida concurrentes por proceso. Ninguna subida externa se reintenta
implícitamente. CI no necesita acceso real al proveedor.

Ver las [decisiones de actualización de perfil](docs/adr/0008-profile-updates-and-avatar-storage-es.md)
para las escrituras concurrentes, las subidas inmutables y los assets conservados en el proveedor.

## Tests

```bash
uv run ruff check .
uv run ruff format --check .
uv run pytest --cov=app --cov-report=term-missing
```

Ejecutá el test de integración con PostgreSQL después de iniciar el entorno de test desde
`discordia-infra/compose.test.yaml`:

```bash
RUN_POSTGRES_INTEGRATION_TESTS=1 SKIP_POSTGRES_SCHEMA_RESET=1 uv run pytest tests/integration
```

Con el servicio aislado de RabbitMQ de test en ejecución, verificá también la ruta real del productor:

```bash
RUN_POSTGRES_INTEGRATION_TESTS=1 SKIP_POSTGRES_SCHEMA_RESET=1 \
RUN_RABBITMQ_INTEGRATION_TESTS=1 \
TEST_DATABASE_ENV_FILE=../discordia-infra/.env.test \
uv run pytest tests/integration/test_recovery_rabbitmq.py
```

## Login con Google

El login opcional con Google reutiliza el ciclo de vida normal de sesiones. Configurá el
`GOOGLE_CLIENT_ID` público, aplicá la migración `0002_federated_identity` y registrá ante Google
los orígenes de los clientes y la información de firma de los paquetes. Una primera vinculación con una
cuenta existente requiere su contraseña de Discordia; la recuperación por email también puede establecer la
primera contraseña de una cuenta solo de Google. Ver el [contrato HTTP y la configuración](docs/google-login.md)
y el [registro de decisión breve](docs/adr/0011-google-login-and-account-linking-es.md).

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
El [contrato compartido](../discordia-infra/docs/contracts/global-metrics-v1.md) y la
[configuración de Datadog](../discordia-infra/docs/observability/datadog.md) definen la cobertura,
la configuración, las limitaciones del proveedor, el despliegue y la aceptación integrada.

El historial de actividad global solo avanza. Usá `SKIP_POSTGRES_SCHEMA_RESET=1` al
reutilizar una base de datos de test aislada ya aprovisionada; CI hace lo mismo después de las verificaciones de migraciones.
Para un esquema de test nuevo, recreá solo la base de datos de test descartable de Infra en lugar
de hacer downgrade del historial de métricas conservado. Nunca reinicies una base de datos deployada para hacer pruebas.

## Existencia interna de destinatarios

Communications llama a `POST /internal/v1/account-existence` con
`{"user_id":"<UUID>"}`. Devuelve solo `{"exists":true}` o `{"exists":false}`,
incluida la existencia de cuentas suspendidas. El middleware interno requiere la
`INTERNAL_SERVICE_CREDENTIAL` existente en `INTERNAL_SERVICE_AUTH_HEADER`, por defecto
`X-Service-Authorization`, antes de parsear la entrada. A diferencia de la consulta heredada de bloqueos
local, esta ruta rechaza una credencial configurada vacía. No se expone a través de
Gateway, no otorga ningún permiso de contacto y no devuelve atributos de perfil/cuenta.
Las respuestas no son cacheables; los campos mal formados o extra reciben errores 422 seguros.
No se agrega ninguna migración, dependencia ni variable de entorno nueva de Users. Verificalo con
`.venv/bin/pytest tests/test_account_directory.py`; el runner aislado de mensajes directos de Communications
también ejercita este contrato contra la persistencia real de cuentas.

## Preferencia de actividad

`GET /api/v1/users/me/profile` devuelve la `activity_preference` de la cuenta
autenticada. El PATCH multipart existente acepta `automatic`,
`do_not_disturb` o `invisible`; la omisión conserva el valor actual y un texto vacío,
`null` o desconocido se rechaza. Esta preferencia es independiente del estado personalizado
y nunca se incluye en `profile-names`. No cambia el comportamiento de las notificaciones.

Los servicios confiables usan `POST /internal/v1/activity-preferences` con un array `user_ids`
de 1 a 50 UUID. La respuesta es un array de perfiles existentes que contiene `user_id`,
`activity_preference` y `activity_preference_version` como string decimal. La credencial
de servicio interna existente protege este endpoint. No es una ruta para clientes.

Cada cambio real de preferencia incrementa su propia revisión y confirma una fila de outbox
en la misma transacción de perfil. Cuando las credenciales de RabbitMQ están configuradas, un worker
publica `users.activity_preference_changed.v1` en `discordia.events` en lotes de
10 con reintentos persistentes, despertado por la inserción confirmada y no por polling. Un éxito HTTP confirma el
commit, no la entrega por socket. Las confirmaciones del broker no garantizan el procesamiento por el consumer;
son posibles los duplicados y los eventos fuera de orden. Communications debe consultar a Users al
arrancar y después de interrupciones, tolerar duplicados e ignorar revisiones desactualizadas.
Deployá su cola y su binding antes de habilitar este publisher.

Aplicá la migración `0008_activity_preference` antes de iniciar esta versión. Los valores por defecto mantienen
compatibles a los escritores de perfil anteriores, pero las sondas de readiness anteriores rechazan la nueva revisión.
Preferí una reparación hacia adelante después de usarla: el downgrade rechaza preferencias no predeterminadas, revisiones
avanzadas y eventos de preferencia conservados. No se necesitan nuevas variables de entorno.
El contrato compartido y la secuencia de despliegue están en el
[contrato de preferencia de actividad](../discordia-infra/docs/contracts/activity-preference-v1.md) de Infra.

Para ejecutar las verificaciones focalizadas de PostgreSQL, HTTP interno autenticado y recuperación de RabbitMQ
con dependencias descartables y puertos asignados dinámicamente:

```bash
bash tests/integration/assert-activity-preference-flow.sh
```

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

El [contrato compartido](../discordia-infra/docs/contracts/platform-status-v1.md) registra el flujo, la semántica de reintentos,
la precedencia de estados y el despliegue coordinado. No se agregan variables de entorno.

## Observabilidad

### Logs

El proceso escribe un objeto JSON por línea en la salida estándar, incluidas
las líneas de servidor y de acceso de Uvicorn:

```json
{"timestamp": "2026-12-04T12:00:00.123Z", "level": "INFO", "logger": "app.modules.identity.sessions.router", "message": "Password login succeeded", "service": "users", "request_id": "6f1f6a0e-5f0b-4a53-9c57-0f0d2a8f6b11", "user_id": "0b0e3a4c-7f55-4c0e-9d41-2f6f6f0f8a10", "session_id": "c1b6a6f2-3f0a-4f3e-8a55-7d0f4b2e9a77"}
```

`timestamp` (UTC), `level`, `logger`, `message` y `service` (`users`) siempre están
presentes. `request_id` aparece mientras se maneja un request, `trace_id` y `span_id`
mientras hay un span de traza activo, y `exception` contiene un traceback. Los demás miembros son
identificadores agregados por la llamada de log.

| Variable | Por defecto | Significado |
| --- | --- | --- |
| `LOG_LEVEL` | `INFO` | Nivel más bajo que escribe el código propio de Users: `DEBUG`, `INFO`, `WARNING` o `ERROR`, en mayúsculas o minúsculas. Cualquier otro valor detiene el proceso al arrancar. |

Los niveles significan: `ERROR` una falla que impidió la operación, `WARNING` una anomalía
que el servicio sorteó (un proveedor inalcanzable, una conexión del listener perdida),
`INFO` una acción que inició un usuario o el sistema (registro, resultado del login,
refresh, logout, recuperación, segundo factor, suspensión), y `DEBUG` contexto
técnico en los límites del listener del outbox, RabbitMQ, Google y el almacenamiento de avatares.
`LOG_LEVEL` gobierna solo los loggers `app.*`. Las bibliotecas quedan en `WARNING` y Uvicorn
en `INFO` incluso con `LOG_LEVEL=DEBUG`, porque su salida de debug no está revisada
en cuanto a datos personales.

Los logs nunca contienen direcciones de email, contraseñas, tokens, códigos, enlaces de recuperación,
encabezados de credenciales ni cuerpos de request: las llamadas de log pasan solo identificadores (UUID) y
resultados. Las líneas de acceso se escriben sin el query string y sin la
dirección del peer.

### Correlación de requests

Users lee `X-Request-ID` (establecido por el plugin `correlation-id` de Kong), lo vincula a
cada línea de log de ese request y lo devuelve en el encabezado de respuesta `X-Request-ID`.
Un valor ausente, repetido o mal formado (cualquier cosa distinta de 8 a 128
letras, dígitos, `.`, `_` o `-`) se reemplaza por un UUID nuevo. Los eventos se publican
más tarde desde workers en segundo plano y no llevan el identificador del request; el
`event_id` registrado por el request y por el publisher (en `DEBUG`) une a ambos.

### Trazas (tracing)

El tracing de OpenTelemetry está apagado salvo que `OTEL_EXPORTER_OTLP_ENDPOINT` esté configurada en el
entorno del proceso (no en `.env`). Cuando está apagado, no se crea ningún exporter, hilo ni parche
de biblioteca. Cuando está encendido, se exportan spans con OTLP sobre HTTP para los requests
entrantes (excepto `/livez` y `/readyz`), las sentencias SQL (texto con placeholders,
nunca valores), el HTTP saliente a través de `httpx`, `urllib3` y `urllib`, y la publicación en
RabbitMQ. Los query strings de los requests se quitan de los spans. Los nombres son los
estándar de OpenTelemetry y el SDK los lee por sí mismo:

| Variable | Por defecto | Significado |
| --- | --- | --- |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | sin configurar (tracing apagado) | URL base de un collector OTLP/HTTP. |
| `OTEL_EXPORTER_OTLP_HEADERS` | sin configurar | Encabezados de autenticación del collector. Secreto. |
| `OTEL_SERVICE_NAME` | `discordia-users` | Nombre del servicio en los spans exportados. |
| `OTEL_TRACES_SAMPLER`, `OTEL_TRACES_SAMPLER_ARG` | Valor por defecto del SDK (`parentbased_always_on`) | Muestreo. |

Los gauges diarios de Datadog descritos en [Métricas globales de actividad](#métricas-globales-de-actividad)
son independientes y no cambian. Ver la [Arquitectura](docs/architecture.md#observability)
para el diseño y sus límites.
