> Traducción al español de [`architecture.md`](architecture.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# Arquitectura del Backoffice

## Propósito y propiedad

El Backoffice es la aplicación React para el staff de Discordia. Consume las APIs del backend
solo a través del Gateway. Users es dueño de las cuentas y las sesiones; el servicio dueño de una
operación administrativa tiene que autorizarla contra la identidad de staff actual y confiable.

## Fronteras del código

- `src/app`: router y composición global. `/login` es pública; las rutas administrativas
  viven bajo `SessionGate`. La vista general, `/servers`, `/users` y los expedientes en
  `/servers/:serverId` y `/users/:userId` reutilizan el layout administrativo.
- `src/pages`: composición de rutas y UI. Ninguna página envía solicitudes HTTP crudas.
- `src/features/auth`: suscripción a la sesión, guard de rutas y mensajes seguros para la UI.
- `src/lib/auth`: ciclo de vida de la sesión y validación en runtime de las respuestas de Users.
- `src/lib/api/http.ts`: transporte acotado hacia el Gateway y categorías estables de `ApiError`.
- `src/lib/api/client.ts`: el cliente autenticado que usan las futuras funcionalidades administrativas.
- `src/lib/config`: configuración pública validada; nunca credenciales de servicios.
- `src/components/ui`: el marco compartido del Backoffice, incluido el header reutilizado por
  el login, el feedback de sesión y la administración. Sus estilos monocromáticos son independientes
  de los clientes públicos. `AdministrationLayout` comparte la navegación, el logout y el feedback
  de sesión entre la vista general y los directorios administrativos.
- `src/features/users`: directorio de cuentas del staff, estado de cursor/filtros, validación en runtime
  de las respuestas y suspensión y reactivación confirmadas. Reutiliza el cliente autenticado sin
  ser dueño de la auth. La selección por UUID sigue disponible desde la vista general.
- `src/features/servers`: adaptador del directorio de staff, validación en runtime de las respuestas,
  estado de cursor/búsqueda, presentación, y suspensión y eliminación confirmadas. Nunca es dueño de
  la autenticación, la cantidad de miembros, la aplicación del acceso ni la limpieza entre servicios.
- `src/features/investigations`: expedientes de usuarios y servidores compuestos a partir de lecturas
  independientes de Users, Servers y Communications, con validación en runtime y paneles de
  suspensión/eliminación reutilizados; sin autorización, agregación ni persistencia.
- `src/features/metrics`: lecturas de métricas independientes, selección de período en UTC, validación
  en runtime del contrato e iframe firmado opcional de Datadog; sin propiedad de la auth ni de la agregación.

## Flujo de la sesión

```mermaid
sequenceDiagram
    participant Browser as Backoffice
    participant Gateway
    participant Users
    participant Owner as Resource owner
    Browser->>Gateway: POST /api/v1/users/sessions (cookie delivery)
    Gateway->>Users: credentials
    opt Account with two-factor authentication
        Users-->>Browser: 202 challenge, no session or cookie
        Browser->>Gateway: POST /api/v1/users/sessions/two-factor (challenge + one code)
        Gateway->>Users: challenge and TOTP or recovery code
    end
    Users-->>Browser: access token + identity; HttpOnly refresh cookie
    Note over Browser: Admit staff UI; retain access token only in memory
    Browser->>Gateway: protected operation with Bearer token
    Gateway->>Users: validate current session after verifying JWT
    Users-->>Gateway: current identity and is_staff
    Gateway->>Owner: operation + trusted identity
    Note over Owner: Authorize the administrative action
    Owner-->>Browser: result or safe rejection
    Browser->>Gateway: refresh or logout with cookie and browser Origin
    Gateway->>Users: session lifecycle request
    Users-->>Browser: rotated credentials or confirmed logout
```

La recarga restaura mediante la cookie antes de mostrar la UI protegida. Las respuestas de quienes no son staff
se rechazan y su sesión se revoca. Los refrescos en la misma pestaña se agrupan; los locks del navegador
serializan las mutaciones de cookies del mismo origen. Un marcador no secreto en el almacenamiento limpia la UI
desactualizada en otras pestañas. No otorga permisos. Consultá el
[ADR 0001](adr/0001-browser-staff-session-es.md) para las alternativas y las limitaciones.

## Contrato consumido

| Operación         | Ruta en el Gateway                       | Resultado                                                   |
| ----------------- | ---------------------------------------- | ----------------------------------------------------------- |
| Login             | `POST /api/v1/users/sessions`            | 201; cookie más JSON de acceso/vencimiento/identidad        |
| Login, 2FA        | `POST /api/v1/users/sessions`            | 202; `two_factor_required`, `challenge`, `expires_at`       |
| Segundo factor    | `POST /api/v1/users/sessions/two-factor` | 201; el mismo JSON de sesión y la misma cookie que un login |
| Restaurar/renovar | `POST /api/v1/users/sessions/refresh`    | 200; cookie rotada más la identidad actual                  |
| Logout            | `DELETE /api/v1/users/sessions/current`  | 204; revoca la sesión de la cookie actual y borra la cookie |

Las llamadas del ciclo de vida de la cookie incluyen credenciales, sin refresh token en JSON ni requisito de
access token. El login envía `email`, `password`, `refresh_token_delivery: "cookie"`.
Users define el esquema de respuesta en su transporte de sesión; `contract.ts` valida
esa forma consumida, incluidos el booleano `is_staff`, los IDs, el token y los metadatos de vencimiento.
El navegador nunca llama a la ruta interna de validación de Users.

Cuando la cuenta tiene autenticación de dos factores, Users responde a la contraseña con un
challenge en lugar de una sesión. `contract.ts` lo reconoce por `two_factor_required`
y rechaza uno que además lleve credenciales. Después, la pantalla de login pide el
código de 6 dígitos del autenticador o, a pedido, un código de recuperación de un solo uso, y envía
`challenge` con exactamente uno de `totp_code` o `recovery_code`. El challenge conserva
la entrega por cookie elegida en el paso de la contraseña y se mantiene solo en la memoria del
store de sesión. La sesión resultante pasa el mismo chequeo de staff que cualquier login.
El [contrato de dos factores](../../discordia-users/docs/two-factor-authentication.md) de Users
es dueño del vencimiento, el límite de cinco intentos, la protección contra repeticiones y el consumo de códigos de recuperación.

| Falla                                                | Comportamiento compartido                                                       |
| ---------------------------------------------------- | ------------------------------------------------------------------------------- |
| Login 401 `invalid_credentials`                      | Mostrar un rechazo genérico de credenciales                                     |
| Segundo factor 401 `invalid_two_factor_code`, 422    | Conservar el challenge; pedir otro código                                       |
| Segundo factor 429 del Gateway (sin código de Users) | Conservar el challenge; pedirle al staff que espere antes de otro intento       |
| Segundo factor 401 `invalid_two_factor_challenge`    | Descartar el challenge; volver al paso de la contraseña                         |
| Segundo factor 429 `two_factor_attempts_exceeded`    | Descartar el challenge; volver al paso de la contraseña                         |
| Segundo factor 503, red/timeout, 201 mal formado     | Descartar el challenge, nunca repetir; volver al paso de la contraseña          |
| 401 protegido `invalid_session`                      | Una renovación compartida, una repetición; limpiar la auth ante otro rechazo    |
| Refresh 401                                          | Limpiar la auth local; no repetir un refresh de un solo uso                     |
| 403                                                  | Propagar el rechazo; sin renovación ni logout automáticos                       |
| Refresh 403 `untrusted_origin`                       | Bloquear el panel y explicar el error de configuración                          |
| 503, red/timeout, respuesta exitosa mal formada      | Informar la falla; conservar las credenciales existentes; no repetir mutaciones |
| Logout fallido                                       | Informar la revocación no confirmada y permitir reintentar                      |

## Suspensión de usuarios

La administración acepta un UUID completo y revisa el objetivo fijo antes de enviar
el `POST /api/v1/users/admin/{id}/suspensions` sin cuerpo a través de `apiRequest`.
Users autoriza al staff y es dueño de forma atómica de la suspensión, la auditoría, las revocaciones de sesiones
y los eventos del outbox. El `204` vacío confirma la suspensión, incluso de un objetivo
ya suspendido. La UI informa el resultado de ese comando; no consulta periódicamente cambios de estado posteriores.

Cancel no envía nada, un envío pendiente deshabilita ambas acciones y el desmontaje aborta
el trabajo del cliente sin afirmar que deshace un commit en el servidor. Los errores seguros 401/403/404/422/503
nunca muestran cuerpos del upstream. Un resultado incierto de red o de respuesta mal formada
requiere una nueva confirmación deliberada. La renovación/rechazo de la sesión sigue siendo una política compartida.

Las nuevas solicitudes protegidas fallan de forma sincrónica a través de Users/Gateway. La expulsión de los sockets
existentes sigue los eventos asincrónicos de revocación del backend; la UI no espera
ni promete el cierre inmediato de los sockets. Consultá el [ADR 0002](adr/0002-confirmed-user-suspension-es.md).
El directorio de usuarios provee el descubrimiento de cuentas y reutiliza esta confirmación con
un UUID fijo y el snapshot de nombre/email devuelto. La vista general sigue aceptando un
UUID conocido.

## Reactivación de usuarios

Una fila suspendida en el directorio de usuarios, o una cuenta suspendida en su expediente, ofrece
Reactivate. `UserReactivation` muestra el snapshot fijo de nombre, email y UUID y envía
el `POST /api/v1/users/admin/{id}/reactivations` sin cuerpo a través de `apiRequest` solo
después de una confirmación explícita. Users autoriza al staff y es dueño de la transición de estado
y de su entrada de auditoría. El `204` vacío confirma que la cuenta puede iniciar sesión, incluso
una cuenta que ya estaba activa. Las sesiones revocadas por la suspensión siguen siendo inválidas,
así que la confirmación le indica al staff que el usuario tiene que volver a iniciar sesión.

El comando sigue las reglas de la suspensión: Cancel no envía nada, una guarda sincrónica
y los controles deshabilitados evitan los envíos duplicados, el desmontaje aborta el trabajo del cliente sin
afirmar que deshace un commit en el servidor, los mensajes seguros 401/403/404/422/503 nunca muestran
cuerpos del upstream, y un resultado incierto requiere una nueva confirmación deliberada. No hay
paso de ingreso de UUID, porque solo se puede seleccionar una cuenta ya leída como suspendida.

## Directorio de usuarios del staff

`/users` está restringida al staff y lee `GET /api/v1/users/admin` a través de `apiRequest`.
`directory.ts` valida los campos consumidos `id`, `email`, `name`, `status`, `created_at`
con zona horaria y `next_cursor`. Las fechas de registro se muestran en UTC. Users es dueño del
prefijo literal de email o nombre, del filtro de estado combinado y del orden descendente por
creación/UUID; consultá su [contrato](../../discordia-users/README.md#administrative-user-listing).

La búsqueda se envía explícitamente. Cada solicitud lee como máximo 50 filas; Next/Previous conserva
el historial de cursores en lugar de páginas cacheadas o un total. Los cambios en la consulta ocultan de inmediato
las filas anteriores, abortan las lecturas reemplazadas e ignoran los resultados tardíos. Una continuación fallida
ofrece un reinicio en la primera página; las otras fallas ofrecen un reintento deliberado con mensajes seguros.
Un 403 nunca limpia la auth ni renueva las credenciales por sí solo.

Seleccionar una fila activa reutiliza la confirmación de suspensión, y seleccionar una fila suspendida
abre la confirmación de reactivación; cualquiera de las dos deshabilita la selección en el directorio hasta
la cancelación/finalización. Un comando confirmado vuelve a consultar la página uno con los filtros aplicados:
una cuenta cambiada puede desaparecer del estado filtrado o invalidar un ancla. Una
falla en el refresco no puede convertir un comando confirmado en uno fallido. Los cambios hechos por
otras sesiones de staff llegan mediante las [actualizaciones en vivo](#actualizaciones-en-vivo). No se agrega consulta periódica ni
copia optimista de la cuenta. Consultá el [ADR 0004](adr/0004-staff-user-directory-es.md).

## Directorio de servidores del staff

`/servers` vive bajo el `SessionGate` existente. `features/servers/servers.ts`
usa `apiRequest` para `GET /api/v1/servers/admin?q=...&limit=20&cursor=...`.
Servers autoriza la identidad de staff actual que provee el Gateway antes de leer los datos.
Este es el directorio global, no la navegación de servidores del usuario actual.

El adaptador valida los IDs, los nombres, los conteos no negativos, las fechas de creación/suspensión
con zona horaria y la continuación consumidos antes de renderizar. La interfaz muestra las fechas en
UTC y la cantidad de miembros provista por Servers, incluido el owner. No
infiere presencia en línea ni el estado de la cuenta. Consultá el [contrato de Servers](../../discordia-servers/README.md#administrative-server-listing)
para la semántica autoritativa del prefijo, el orden y los conteos.

La búsqueda se envía explícitamente e inicia un historial de cursores nuevo. Las páginas anteriores
se vuelven a consultar, no se cachean como snapshots. Las lecturas reemplazadas/desmontadas se abortan;
los resultados tardíos se ignoran y las filas viejas se ocultan apenas cambia la consulta.
Un `422` ofrece un reinicio en la primera página con el prefijo aplicado. Los otros errores esperados
usan mensajes seguros y reintento deliberado; la renovación compartida de la sesión y el comportamiento ante `403`
no cambian. Consultá el [ADR 0003](adr/0003-staff-server-directory-es.md).
No se introduce ningún backend, evento, variable de producción, dependencia ni migración nuevos.

## Suspensión de servidores

El directorio consume el campo anulable `suspended_at` para mostrar Active/Suspended y la acción
Suspend/Reactivate correspondiente. `ServerSuspension` conserva la fila seleccionada como un snapshot fijo
de revisión, mostrando el nombre y el UUID antes de enviar un comando. Ese snapshot nunca autoriza
la operación: Servers vuelve a verificar la identidad global de staff actual que provee el Gateway.

`features/servers/suspension.ts` usa el `apiRequest` compartido para estas rutas existentes:

| Operación | Ruta en el Gateway                       | Solicitud                                        |
| --------- | ---------------------------------------- | ------------------------------------------------ |
| Suspender | `POST /api/v1/servers/{id}/suspension`   | JSON `{}` o `{"reason":"Pending investigation"}` |
| Reactivar | `DELETE /api/v1/servers/{id}/suspension` | Sin cuerpo                                       |

El motivo opcional se recorta y se limita a texto imprimible de una sola línea de como máximo
500 caracteres. Ambos comandos devuelven la confirmación JSON existente; el adaptador
verifica que `server_id` coincida, el `suspended` solicitado, un `access_version` entero seguro y positivo
y un `acted_at` con zona horaria. Una confirmación ausente o mal formada nunca produce un
mensaje de éxito. El [contrato de suspensión de Servers](../../discordia-servers/README.md#staff-suspension-and-reactivation)
es dueño de la idempotencia, la persistencia, la auditoría, el bloqueo del acceso y la preservación del contenido.

Cancel no envía nada. Una guarda sincrónica de solicitudes evita los envíos duplicados;
los comandos pendientes bloquean la búsqueda, la paginación, el motivo y los controles de acción. El desmontaje aborta
el trabajo del cliente sin prometer revertir un commit en el servidor. Solo el cliente compartido es dueño de
la renovación/repetición después del `invalid_session` del Gateway; los 401 y 403 arbitrarios no renuevan.
Los errores seguros nunca muestran cuerpos del upstream. Un resultado incierto conserva el objetivo
revisado y requiere otra confirmación explícita, o Refresh status cierra la revisión
y vuelve a consultar sin reenviar la mutación.

El éxito confirmado sigue visible mientras el directorio vuelve a consultar la búsqueda y el
cursor actuales. Una falla en el refresco se muestra por separado, y el reinicio existente por cursor inválido
sigue disponible. No se introduce estado optimista, consulta periódica ni snapshot entre páginas.
Cambios posteriores del staff pueden reemplazar el último resultado observado. Servers preserva el contenido
de la comunidad y bloquea de inmediato el nuevo acceso de miembros; Communications es dueño de la
invalidación asincrónica de los sockets existentes, que este panel no espera ni garantiza.

## Eliminación administrativa confirmada de servidores

El directorio le provee al panel de eliminación un snapshot fijo de nombre/UUID. Exige una
confirmación del nombre recortado y que distingue mayúsculas de minúsculas, y envía
`DELETE /api/v1/servers/{id}` con `confirm_server_name` a través de `apiRequest`.
Servers es dueño de la autorización de staff actual, la transacción terminal y los receipts
de limpieza; el navegador nunca invoca directamente a Communications ni a Notifications.
El [contrato de eliminación de Servers](../../discordia-servers/README.md#administrative-server-deletion)
y su diagrama de secuencia canónico en la arquitectura de Servers siguen siendo la autoridad.

El adaptador valida la identidad del servidor/evento, la versión de acceso positiva, los timestamps con zona horaria
y la consistencia entre pendiente/completado. Después de la aceptación reinicia la búsqueda aplicada
del directorio desde la página uno y guarda la operación por separado. Un chequeo explícito de estado
repite el mismo DELETE confirmado e idempotente y tiene que conservar la identidad original de la
operación, la versión de acceso y la hora de la solicitud. Pendiente significa inaccesible con la limpieza
remota todavía en curso; completado significa que ambos dueños confirmaron. Los chequeos fallidos
conservan el último estado confirmado. No se usa consulta periódica ni finalización optimista.

Las fallas iniciales de red, del servicio o de respuesta mal formada pueden tener un resultado desconocido:
el panel borra el nombre escrito y exige una nueva confirmación deliberada. La renovación/repetición
compartida ante `invalid_session` sigue aplicándose solo después de un rechazo del Gateway; las otras
fallas nunca se repiten automáticamente. Los errores usan mensajes fijos sin cuerpos crudos del
upstream. Las solicitudes y el objetivo quedan bloqueados durante el envío; el desmontaje aborta
el trabajo del cliente e ignora las respuestas tardías sin implicar un rollback en el backend.

La visualización de la operación es memoria local de la página. Salir/descartar no cancela la limpieza;
recargar no recupera esta vista. No se introduce ningún endpoint nuevo de recuperación en el backend, almacenamiento
persistente en el navegador, dependencia ni variable de producción. El README documenta
el comando completo de integración descartable, que usa la entrega real del broker y la
eliminación de datos a cargo de los consumers en lugar de receipts sintéticos.

## Expedientes de investigación

Los expedientes combinan en el navegador las lecturas de los dueños; el Gateway las enruta y ningún backend
las agrega. Cada lectura usa `apiRequest`, así que la renovación de la sesión y el manejo de `403`
siguen siendo compartidos.

| Sección                                               | Dueño          | Ruta en el Gateway                                        |
| ----------------------------------------------------- | -------------- | --------------------------------------------------------- |
| Cuenta del usuario, actividad, acciones de plataforma | Users          | `GET /api/v1/users/admin/{user_id}`                       |
| Membresías del usuario, reportes, moderación          | Servers        | `GET /api/v1/servers/admin/users/{user_id}/investigation` |
| Datos del servidor, reportes, moderación              | Servers        | `GET /api/v1/servers/admin/{server_id}/investigation`     |
| Actividad de mensajería del servidor (30 días UTC)    | Communications | `GET /api/v1/messages/admin/servers/{server_id}/metrics`  |

```mermaid
sequenceDiagram
    participant Browser as Backoffice
    participant Gateway
    participant Users
    participant Servers
    participant Communications
    Browser->>Gateway: user dossier reads (parallel)
    Gateway->>Users: account part + trusted staff identity
    Gateway->>Servers: community part + trusted staff identity
    Users-->>Browser: account, activity days, platform actions
    Servers-->>Browser: memberships, reports, audit entries
    Browser->>Gateway: server dossier reads (parallel)
    Gateway->>Servers: server part + trusted staff identity
    Gateway->>Communications: daily counters + trusted staff identity
    Servers-->>Browser: facts, reports, audit entries
    Communications-->>Browser: content-free daily counts
```

`investigations.ts` valida cada campo consumido (UUIDs, timestamps con zona horaria, la consistencia de la
resolución de los reportes, los vocabularios de auditoría/acciones, los límites de las listas y que cada
respuesta nombre el objetivo solicitado) y no conserva nada más. `useOwnerRead` aborta una
lectura reemplazada e ignora los resultados tardíos, así que una respuesta lenta sobre un objetivo nunca
se renderiza en otro. Cada sección tiene su propia carga, error seguro y reintento; una falla de Servers
nunca oculta la parte de Users. El historial desconocido queda como "unavailable", no como cero.

La suspensión, la reactivación y la eliminación reutilizan `UserSuspension`, `UserReactivation`,
`ServerSuspension` y `ServerDeletion` con un snapshot fijo del objetivo revisado;
los dueños vuelven a verificar la autoridad de staff en cada comando. Una suspensión o
reactivación confirmada vuelve a leer la sección dueña; una eliminación
aceptada no vuelve a leer, porque el servidor ya no se puede leer. No se introduce consulta periódica,
almacenamiento persistente en el navegador, configuración nueva ni dependencias.

## Configuración y verificación

Consultá el [README](../README-es.md) para el proxy/URL base del Gateway, la lista de orígenes permitidos, el aislamiento de cookies
y los comandos completos de validación local y de integración aislada.

## Métricas y observabilidad

Datadog es dueño de los logs, las métricas y las trazas operativas. Discordia no necesita un servicio de
Analytics. Cualquier indicador de negocio que se muestre acá proviene de los servicios dueños a través del Gateway.
El dashboard aprobado de Datadog de uso global se puede embeber de forma segura; los builds del navegador
nunca deben contener credenciales de Datadog ni llamar a sus APIs privilegiadas. La integración opcional se configura en los backends dueños; la configuración del proveedor en vivo
sigue siendo un paso de configuración del equipo.

`/metrics` vive bajo SessionGate y usa las tres lecturas administrativas específicas de cada dueño
a través de `apiRequest`. La página compone el estado de carga/error/cobertura por dueño,
no un contrato de agregación del backend. Reemplazar un período vuelve a montar cada tarjeta, aborta su
lectura e ignora la finalización tardía; los reintentos afectan solo a ese dueño. La renovación compartida y la
política ante 403 siguen en el cliente autenticado existente.

La concesión de gráficos proviene del endpoint de Users exclusivo para staff, con un estado explícito de
deshabilitado o una URL HTTPS de Datadog validada en runtime y un vencimiento. Solo la memoria montada guarda
la concesión; recargar la descarta antes de obtener otra y el desmontaje aborta el trabajo
pendiente. El ciclo de vida de la sesión del proveedor y sus controles de tiempo predefinidos son independientes de
los períodos personalizados de los totales de negocio. El [contrato de métricas globales](../../discordia-infra/docs/contracts/global-metrics-v1.md)
es la autoridad sobre la medición, la cobertura, la autorización y las limitaciones del proveedor.

El emulador local opcional de Datadog de Infra usa el destino exacto de iframe
`http://127.0.0.1:18007/dash/local`. Se acepta solo en el desarrollo con Vite;
los builds de producción conservan el chequeo oficial del destino HTTPS de Datadog.
La URL igual proviene de Users después de la autorización de staff y la firma HMAC. No se introduce
configuración nueva del cliente, credenciales, cálculo de métricas ni persistencia.

## Actualizaciones en vivo

`src/lib/live/liveGateway.ts` mantiene un socket de sesión por pestaña con sesión iniciada en el
`/ws` del Gateway, derivado del prefijo de la API, siguiendo
`discordia-infra/docs/contracts/realtime-gateway-v1.md`. `SessionGate` lo inicia;
se reconecta con backoff, acompaña la renovación del token y se cierra en el logout. El
cliente es intencionalmente más chico que el de `discordia-app` (sin código compartido):
el Backoffice recibe solo señales sin contenido, así que no guarda secuencias.

| Evento                    | Enviado por                                      | Pantalla que vuelve a leer               |
| ------------------------- | ------------------------------------------------ | ---------------------------------------- |
| `staff.accounts.changed`  | Users, ante una suspensión o reactivación        | Directorio de usuarios (página actual)   |
| `staff.servers.changed`   | Servers, ante una suspensión o reactivación      | Directorio de servidores (página actual) |
| `platform.status.changed` | Users, cuando se publica o resuelve un incidente | Estado de la plataforma (página actual)  |

Las pantallas se suscriben con `useLiveRefresh`; también vuelven a leer cuando el socket
informa que está listo después de una reconexión. Nada se lee por temporizador ni al recibir el foco. Un
directorio no se recarga mientras hay un diálogo de revisión abierto o un comando en
curso; confirmar o cerrar la revisión lo recarga. Los botones "Refresh users" y
"Refresh status" ya no existen; una lectura de estado fallida muestra "Retry". Después de un
comando de incidente no confirmado, el estado se vuelve a leer automáticamente para que el staff pueda
juzgar si reintentar. Los eventos `staff.*` llegan solo a las sesiones cuyo flag de staff
el Gateway afirmó en el handshake del socket.

## Estado declarado de la plataforma

La página Platform status publica y resuelve avisos del staff a través del Gateway.
La publicación requiere revisión y congela su UUID/payload para reintentos explícitos después de
un resultado incierto. La resolución requiere confirmación. El éxito del comando se informa
por separado de un refresco posterior fallido de la lista. La sesión de staff existente es dueña de la renovación.

El [contrato compartido](../../discordia-infra/docs/contracts/platform-status-v1.md) registra el flujo, la semántica de reintentos,
la precedencia de estados y el despliegue coordinado. No se agregan variables de entorno.
