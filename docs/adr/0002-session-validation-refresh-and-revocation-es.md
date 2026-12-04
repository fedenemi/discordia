> Traducción al español de [`0002-session-validation-refresh-and-revocation.md`](0002-session-validation-refresh-and-revocation.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0002: Validación, refresh y revocación de sesiones

- Estado: aceptada
- Fecha: 2026-09-14
- Issue: DIS-146
- Extiende: [ADR 0001](0001-authentication-and-session-identity-es.md)
- Modificado por: [ADR 0005](0005-capability-packages-inside-identity-es.md)
- Extendido por: DIS-237 suspensión administrativa de cuentas

## Contexto

El ADR 0001 estableció access tokens firmados de vida corta y sesiones de base de datos
de siete días. Una firma prueba que Users emitió un token, pero no puede mostrar que la
cuenta y la sesión sigan activas después de un logout, una suspensión, un restablecimiento de contraseña u
otra transición de seguridad. Los clientes de navegador y nativos también necesitan renovar el acceso
sin que Users guarde una credencial de refresh utilizable.

El ciclo de vida debe rechazar de inmediato la identidad desactualizada, hacer que el replay del refresh token
sea de un solo uso bajo concurrencia, soportar almacenamiento en cookie y nativo sin cruzar
canales de entrega, y hacer que el logout sea a la vez idempotente y observable para futuros consumers
en tiempo real.

## Decisión

### Límite de confianza entre Gateway y Users

Gateway verifica las firmas RS256 del access token, `kid`, emisor, audiencia, `iat`, `nbf`
y `exp`. Mapea los claims verificados `sub`, `sid` y `sv` a `user_id`,
`session_id` y un `security_version` entero estrictamente positivo en
`POST /internal/v1/session-validations`.

Users luego une la sesión nombrada con su cuenta y solo tiene éxito cuando:

- la sesión pertenece al usuario informado;
- la sesión no venció y no fue revocada;
- la cuenta está activa; y
- la versión de seguridad informada es igual a la versión positiva actual de la cuenta.

El éxito devuelve los `user_id`, `session_id`, `security_version` e `is_staff` actuales.
Todo rechazo por estado es el mismo `401 invalid_session`. `is_staff` sigue siendo contexto de
identidad para presentación o enrutamiento de políticas, no autorización de dominio.

Este endpoint confía en que el llamador interno Gateway haya verificado los claims JWT
inmutables. No debe publicarse como ruta para clientes. Users no mantiene un segundo
anillo de claves públicas, y DIS-99 sigue siendo responsable de quitar los encabezados de identidad del cliente
antes de inyectar este resultado.

### Vocabulario y roles de las dependencias

Los nombres en la implementación distinguen los roles de política de los mecanismos de implementación:

- `SessionValidationClaims` son claims de identidad inmutables cuya firma Gateway ya
  verificó; `CurrentSessionIdentity` es el estado mutable de cuenta/sesión que
  Users acaba de confirmar en su base de datos.
- `RefreshCredential.client_value` es el secreto bearer devuelto al cliente;
  `RefreshCredential.lookup_key` es el valor SHA-256 no bearer permitido en el almacenamiento.
- Las dependencias de la aplicación se nombran según la capacidad que proveen, como
  `RefreshCredentialIssuer` y `SessionLifecycleRepository`. Los adaptadores concretos pueden
  también nombrar su mecanismo, como `RandomRefreshCredentialIssuer` y
  `SqlAlchemySessionLifecycleRepository`.
- El servicio de sesiones crea solo datos de política de sesión. La persistencia crea el
  ID del evento de outbox porque ese ID es un detalle de implementación de la escritura
  atómica en la base de datos, no parte del caso de uso de logout.
- La persistencia de login y de ciclo de vida comparten un único módulo `sessions/repository.py` porque
  ambas usan el bloqueo con la cuenta primero y el límite de estado mutable de la sesión. El ADR 0005 luego
  agrupó los archivos de sesiones en su propio paquete de capacidad sin dividir ese
  repositorio cohesivo.

Este es un proyecto educativo, así que las abstracciones se mantienen solo donde exponen un
límite importante: transacciones de base de datos, verificación de contraseñas, emisión de credenciales,
búsqueda de tokens y firma de tokens. La creación común de UUID y la organización de archivos no
reciben puntos de extensión solo por hipotéticas implementaciones futuras.

### Refresh

`POST /api/v1/users/sessions/refresh` acepta exactamente una fuente de credencial:

- la cookie HttpOnly de refresh para navegadores; o
- un `refresh_token` JSON acotado para el almacenamiento seguro nativo.

El valor base64url sin padding de 43 caracteres debe decodificarse en exactamente 32 bytes. Users
hashea esos bytes con SHA-256 y nunca guarda ni registra en logs el valor presentado.

El refresh bloquea la cuenta dueña antes que la sesión, vuelve a verificar el estado activo de la cuenta,
el vencimiento, la revocación y la igualdad con el hash guardado actualmente, y luego reemplaza ese
hash en la misma transacción. Este orden coincide con las futuras escrituras de seguridad de la cuenta
y evita deadlocks por orden de bloqueo. Dos requests que usan un mismo token pueden empezar ambos, pero
solo el request que todavía encuentra el hash presentado bajo el bloqueo puede hacer commit.

El ID de sesión y el vencimiento absoluto no cambian. La credencial de reemplazo vuelve
por el mismo canal que proveyó su predecesora. El nuevo access token usa
la identidad actual de la cuenta y vence en el menor entre su límite normal de 15 minutos y
el vencimiento absoluto de la sesión.

La rotación hace commit antes de que se devuelvan las nuevas credenciales. Si la respuesta ganadora se
pierde, el token anterior ya no es utilizable y el cliente debe volver a iniciar sesión. Conservar un
token de gracia para replay debilitaría la regla de un solo uso y requeriría estado adicional.

### Logout y evento de revocación

`DELETE /api/v1/users/sessions/current` se autentica a través de los mismos canales excluyentes
de refresh token. Un token reconocido establece de forma condicional `revoked_at` y el
motivo `logout`. La misma transacción inserta una fila de outbox `users.session_revoked.v1`
que contiene solo el ID de usuario, el ID de sesión y el momento de revocación.

Las credenciales ausentes, mal formadas, desconocidas o ya revocadas igual producen `204`.
Solo la primera transición de una fila activa inserta un evento, así que los reintentos no revelan la
existencia de la sesión y no pueden duplicar la transición de negocio. Una respuesta de navegador también
hace vencer la cookie de refresh. Como la validación lee la fila de revocación confirmada,
las operaciones protegidas posteriores fallan de inmediato; la publicación del outbox no está en ese
camino sincrónico de corrección.

DIS-134 agrega un publisher acotado de revocación de sesiones para el lado asincrónico de este
contrato. Reclama solo filas `users.session_revoked.v1` confirmadas, publica sus
ID estables con enrutamiento obligatorio y confirmación del broker, y reintenta ante fallas
transitorias. Communications consume el evento para cerrar los sockets que completaron su
handshake con Gateway antes del logout. La entrega duplicada es segura porque el desalojo es
idempotente.

### Suspensión administrativa

`POST /api/v1/users/admin/{user_id}/suspensions` es una operación de Users enrutada por Gateway
y sin cuerpo de request. Gateway provee el ID del usuario actual y el contexto canónico
de staff solo después de su validación de sesión actual sin cache, pero Users sigue siendo
el dueño de la autorización. La ruta rechaza el contexto de identidad ausente, ambiguo o no canónico
con `401`, y el servicio de aplicación rechaza a un actor autenticado que no es
staff con `403` antes de buscar el destino. Por lo tanto, un destino desconocido se
informa como `404` solo a un actor de staff autorizado. Las respuestas no son cacheables.

El servicio bloquea la cuenta destino antes que cualquier fila de sesión, usando el mismo
orden de cuenta primero que el login, el refresh y el restablecimiento de contraseña. Para un destino activo, una
transacción cambia el estado a `suspended`, avanza `security_version` exactamente
una vez, revoca cada sesión previamente activa con el motivo `suspension`, inserta una
`AccountAction` atribuida al staff y crea una fila de outbox
`users.session_revoked.v1` con el formato existente por cada sesión cuya revocación cambió. Una falla
en cualquiera de esas escrituras hace rollback de toda la transición.

El bloqueo serializa las operaciones concurrentes de suspensión y login. Un login que hace commit
antes de la suspensión ve su sesión recién creada revocada por ese comando; un login que
espera a la suspensión vuelve a verificar la cuenta y falla. Las suspensiones repetidas o concurrentes
observan el estado `suspended` bloqueado y devuelven el mismo `204` vacío
sin otro avance de versión, entrada de auditoría, revocación ni evento.

Avanzar la versión de seguridad invalida los access tokens anteriores a través del contrato de validación
existente de Gateway a Users, mientras que la revocación explícita de sesiones invalida las
credenciales de refresh guardadas e identifica el motivo de auditoría. Los eventos de outbox por sesión
permiten que Communications desaloje sockets que ya habían hecho upgrade. Son
una intención durable, no una garantía sincrónica de cierre de sockets: la entrega de RabbitMQ es
al menos una vez, el desalojo duplicado es inofensivo y una caída del broker puede demorar el desalojo
hasta que se reanude la publicación.

### Integridad de requests del navegador

El refresh y el logout autenticados por cookie requieren un encabezado `Origin` que coincida
exactamente con un origen HTTP(S) configurado. La configuración acepta solo esquema, host y puerto.
Una allowlist vacía hace que la mutación por cookie falle cerrada. Las credenciales de navegador siguen siendo
HttpOnly y con alcance `/api/v1/users/sessions`. HTTP local usa SameSite=Lax;
HTTPS usa `Secure; SameSite=None; Partitioned`. La partición confina la cookie
al sitio de nivel superior que estableció la sesión, lo que permite Web y Gateway en
hosts `onrender.com` separados sin compartir el estado de refresh con otro sitio.
El logout hace vencer la cookie con los mismos atributos de partición y path.

La verificación exacta de Origin es el límite CSRF para el refresh y el logout por cookie entre sitios:
un navegador no puede falsificar ese encabezado, y un origen no listado no puede rotar
ni revocar una sesión aunque su navegador envíe la cookie. El particionado limita la
reutilización entre sitios pero no reemplaza la verificación de Origin. Las credenciales nativas en el cuerpo
no usan autoridad ambiental de cookie y, por lo tanto, no la requieren. No se necesita un token
CSRF separado para estos dos endpoints mientras se mantenga el rechazo exacto por Origin;
las nuevas mutaciones autenticadas por cookie deben reevaluar esa decisión.

## Alternativas rechazadas

- **El vencimiento del JWT como única verificación de validez:** el logout y los cambios de seguridad seguirían siendo
  reutilizables por hasta quince minutos.
- **Cachear la validación de Users en Gateway:** mejora la disponibilidad pero introduce una
  ventana de revocación, lo que contradice el resultado de invalidación inmediata.
- **Enviar el JWT crudo a Users para una verificación criptográfica duplicada:** haría que
  Users mantuviera el mismo anillo superpuesto de rotación de claves públicas que Gateway sin
  quitarle a Gateway su propia responsabilidad de verificación.
- **Sesiones deslizantes de siete días:** convierte silenciosamente la actividad común en una persistencia de login
  indefinida y hace que los metadatos de vencimiento del cliente sean engañosos.
- **Leer y luego sobrescribir un hash de refresh sin una reverificación condicional bajo bloqueo:** permite
  que dos requests concurrentes reciban ambos reemplazos válidos.
- **Usar solo el access token para el logout:** acopla el logout público a la aplicación completa en Gateway
  y no prueba la posesión de la credencial de sesión refrescable.
- **Emitir la revocación después del commit:** una caída entre la revocación y el encolado podría dejar
  a los consumers en tiempo real sin enterarse de la transición.
- **Autorizar después de buscar el destino:** permite que un llamador que no es staff averigüe si una cuenta
  existe a través de una respuesta o un tiempo distinguibles.
- **Solo suspender la cuenta:** deja los access tokens y las credenciales de refresh anteriores en
  caminos de validez mutables distintos, y no notifica a los consumers en tiempo real.

## Consecuencias

- El tráfico protegido depende de la disponibilidad de Users y de una lectura de base de datos por operación.
- El bloqueo con la cuenta primero serializa las escrituras simultáneas de ciclo de vida de un usuario, incluidos
  los refresh de dispositivos independientes, a cambio de un orden de bloqueo de seguridad consistente.
- Los access tokens siguen siendo pequeños y libres de estado mutable de autorización de cuenta/perfil.
- El esquema de base de datos de la migración 0001 es suficiente; este cambio no necesita migración.
- La suspensión administrativa reutiliza la versión del evento de revocación de sesión y su publisher;
  no agrega ni un contrato de evento nuevo ni configuración.
- Los orígenes de navegador permitidos dependen de la configuración y deben mapearse en cada
  entorno de ejecución.
- La redirección del cliente y el comportamiento de acciones pendientes siguen siendo issues separados.

## Verificación

Los tests focalizados cubren la codificación estricta del refresh, el tope del vencimiento del acceso, los errores HTTP seguros,
la entrega excluyente por cookie/cuerpo, los orígenes permitidos, todos los estados de validación, la rotación concurrente
con un único ganador, el rechazo de replay, el logout idempotente, un único evento de outbox, el rollback
cuando falla la inserción del evento y el flujo real de login a logout con PostgreSQL/HTTP.
La cobertura de suspensión agrega la autorización de staff antes de buscar el destino, errores HTTP seguros y
respuestas no cacheables, persistencia atómica de cuenta/versión/auditoría/sesión/outbox,
llamadas concurrentes idempotentes, rollback y carreras de login/validación de sesión. Las aserciones de Infra
sobre Gateway y Communications con dos instancias ejercitan el contrato publicado y el
desalojo de sockets dirigido por eventos por separado de esta decisión propia de Users.
