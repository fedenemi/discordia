> Traducción al español de [`0006-password-reset-consumption.md`](0006-password-reset-consumption.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0006: Consumo del restablecimiento de contraseña e invalidación de sesiones

- Estado: aceptada
- Fecha: 2026-09-17
- Issue: DIS-113
- Relacionados: DIS-20, DIS-112, DIS-116, DIS-117
- Extiende: [ADR 0001](0001-authentication-and-session-identity-es.md),
  [ADR 0002](0002-session-validation-refresh-and-revocation-es.md) y
  [ADR 0004](0004-password-recovery-request-acceptance-es.md)
- Modifica: [ADR 0005](0005-capability-packages-inside-identity-es.md)

## Contexto

DIS-112 crea un ID de restablecimiento UUID y un bearer de 256 bits, persiste solo el hash
SHA-256 del bearer y limita el token a una hora y a un token pendiente por cuenta.
Los clientes de email reciben el ID de restablecimiento y el bearer en el fragmento de la URL. Users todavía necesita
convertir la posesión de ambos valores en un único cambio de contraseña sin permitir que el vencimiento,
la revocación, el replay, el uso concurrente o un refresh de sesión en carrera dejen identidad
anterior válida.

Un restablecimiento de contraseña cambia dos clases de credenciales. El hash de la contraseña autentica el
siguiente login, mientras que las credenciales de acceso y de refresh existentes autentican sesiones creadas
antes del restablecimiento. Por lo tanto, reemplazar solo la contraseña dejaría utilizables sesiones robadas u
olvidadas.

## Decisión

### Contrato HTTP y resultado para el cliente

`POST /api/v1/users/password-resets` acepta:

```json
{
  "reset_id": "00000000-0000-4000-8000-000000000301",
  "token": "<43-character unpadded-Base64URL bearer>",
  "new_password": "<new password>",
  "new_password_confirmation": "<same new password>"
}
```

El éxito devuelve un `204` no cacheable sin credenciales. Restablecer una contraseña no
crea una sesión ni inicia sesión automáticamente en el cliente. La persona debe autenticarse con
la nueva contraseña, lo que mantiene la entrega del refresh por cookie de navegador y por cuerpo nativo fuera del
contrato de recuperación y prueba que la contraseña guardada funciona a través del flujo normal de login.

Una estructura de request ausente o demasiado grande devuelve el ya existente y depurado
`422 invalid_request`.
Las fallas de política de contraseñas y de confirmación devuelven las respuestas sin valores `422 weak_password` y
`422 password_confirmation_mismatch`. Un ID de restablecimiento/bearer presente, acotado y mal formado, un par
desconocido, una discrepancia de hash, el vencimiento, la revocación o un consumo previo devuelven el mismo
`400 invalid_recovery_link` no cacheable. La respuesta no revela qué estado del restablecimiento
se observó y dirige a los clientes a la misma experiencia de solicitar un enlace nuevo.

El endpoint siempre está conectado. `RECOVERY_ENABLED` controla si Users puede emitir nuevo
trabajo de email cifrado; desactivar la emisión no invalida inesperadamente un token ya
emitido durante su vida útil de una hora.

### Procesamiento de la contraseña y del bearer

El registro y el restablecimiento usan una única regla de `identity/passwords.py`: al menos ocho caracteres,
incluidas mayúsculas, minúsculas y un dígito ASCII. La longitud máxima de transporte sigue siendo
128 caracteres. El servicio compara la confirmación antes de hashear y nunca refleja un
valor de contraseña en los errores de validación.

La recuperación tiene su propio derivador de claves de búsqueda aunque las credenciales de refresh usen el mismo
mecanismo de codificación. Un bearer se acepta solo cuando tiene exactamente 43 caracteres Base64URL sin padding
que se decodifican en 32 bytes; el repositorio recibe solo `SHA-256(raw bytes)`.
Mantener las clases separadas evita que las reglas de ciclo de vida del token de restablecimiento queden acopladas
a la semántica de rotación del refresh token.

El hash Argon2id usa el procesador existente acotado en hilos worker a nivel de proceso y
termina antes de que se abra una transacción de base de datos. Esto evita mantener una conexión del pool
o un bloqueo de la cuenta durante trabajo intensivo en memoria. Un enlace sintácticamente válido pero inutilizable puede igual
incurrir en un hash acotado; los límites de abuso de Gateway siguen siendo una responsabilidad separada del borde.

### Decisiones de la aplicación, transacción atómica y orden de bloqueo

El servicio de aplicación es dueño del significado y el orden de un restablecimiento exitoso. Realiza
la siguiente secuencia dentro de una unidad de trabajo corta provista por el repositorio:

1. Resolver el `user_id` candidato a partir del ID de restablecimiento y el hash del token informados sin
   tomar un bloqueo sobre el token.
2. Bloquear la fila de la cuenta. Este es el punto de serialización compartido con la emisión, el login,
   el refresh, el logout y las futuras operaciones de seguridad de la cuenta.
3. Pedirle a la persistencia que bloquee y devuelva la fila de restablecimiento por ID y dueño. La aplicación
   vuelve a verificar el hash del bearer y decide que `consumed_at` y `revoked_at` deben ser nulos
   y que `expires_at` debe ser estrictamente posterior al momento de la operación.
4. Establecer `consumed_at`, reemplazar `password_hash`, incrementar `security_version` exactamente una vez
   y establecer el `updated_at` de la cuenta con el mismo timestamp.
5. Revocar cada sesión previamente no revocada con el motivo `password_reset` e insertar un
   evento de outbox `users.session_revoked.v1` con el formato existente por cada sesión recién revocada.

El repositorio contiene el SQL y la mecánica de bloqueos, pero no expone un método de alto nivel
`consume()` que realice en secreto todo el caso de uso. Su objeto de transacción
ofrece lecturas y escrituras explícitas, como bloquear un token, marcarlo como consumido, actualizar
la contraseña, avanzar la versión, revocar filas de sesión y preparar un evento. Esto
mantiene el acceso a la base de datos dentro del repositorio mientras deja visibles las decisiones de negocio en
`PasswordResetService`.

La salida normal de la unidad de trabajo hace commit de todas las filas juntas. Una falla de restricción, flush o
commit hace rollback del token, la contraseña, la versión, las sesiones y los eventos. No ocurre ninguna E/S de red
en la transacción.

La lectura preliminar del token existe solo para descubrir la cuenta. La transacción nunca
bloquea el token antes que la cuenta. Los consumidores que compiten pueden descubrir ambos el mismo dueño,
pero se serializan en el bloqueo de la cuenta; después de que el ganador hace commit, el perdedor vuelve a verificar el
token bajo bloqueo y recibe `invalid_recovery_link`. La emisión y el refresh de sesión usan
el mismo orden de cuenta primero, así que sus carreras no pueden invertir bloqueos ni dejar una sesión
anterior al restablecimiento que se pueda refrescar.

El consumo del restablecimiento no requiere una cuenta activa. Un token emitido mientras la cuenta estaba activa puede
usarse después de una suspensión, pero el restablecimiento no reactiva la cuenta; el login normal sigue
bloqueado por su estado sin cambios. Esto evita agregar silenciosamente una transición de estado de la cuenta
a una operación de reemplazo de credenciales.

### Por qué se requieren tanto el avance de versión como la revocación de sesiones

`security_version` invalida todos los access tokens anteriores porque Gateway le provee su claim `sv`
a Users en cada operación protegida. La revocación explícita de sesiones invalida de forma independiente
los hashes de refresh token guardados y registra `password_reset` como motivo.
Los eventos durables por sesión permiten que futuros consumers de Communications cierren conexiones
en tiempo real ya abiertas. Ningún mecanismo reemplaza el otro límite de credenciales.

El restablecimiento de contraseña no emite `users.account_security_changed.v1`: el estado y la condición de staff
no cambian, y los eventos por sesión ya describen las revocaciones relevantes hacia afuera.
Tampoco agrega `account_actions`, cuyo esquema actual es explícitamente
para transiciones administrativas de estado/staff.

## Alternativas rechazadas

- **Crear una sesión de reemplazo después del restablecimiento:** agrega opciones de entrega por cookie/nativa y
  autentica silenciosamente a un cliente cuando la historia requiere solo un cambio de contraseña.
- **Hashear mientras se mantienen los bloqueos de cuenta/token:** alarga una transacción de seguridad con
  trabajo de CPU intensivo en memoria y consume una conexión a la base de datos innecesariamente.
- **Bloquear la fila de restablecimiento antes de descubrir y bloquear su cuenta:** entra en conflicto con el
  orden de seguridad establecido de cuenta primero y puede crear ciclos de deadlock.
- **Devolver errores distintos para vencido, usado, revocado, desconocido y bearer incorrecto:** no le da al
  cliente ninguna acción de recuperación más allá de solicitar otro enlace y expone estado interno.
- **Avanzar solo `security_version`:** rechaza la validación de access tokens pero deja vigentes las credenciales
  de refresh y el estado de auditoría de las sesiones.
- **Revocar solo las filas de sesión:** bloquea el refresh pero no invalida de forma independiente cada
  access token que lleva la versión anterior de la cuenta.
- **Agregar un tipo de evento específico del restablecimiento de contraseña:** duplica el contrato implementado de
  revocación de sesiones sin un hecho distinto para el consumidor.
- **Exigir que la nueva contraseña difiera de la anterior o agregar historial de contraseñas:**
  introduce una regla no enunciada, otra verificación Argon2 y nueva persistencia más allá de
  DIS-20/DIS-113.

## Consecuencias

- Un restablecimiento exitoso es de un solo uso bajo concurrencia y no deja ninguna sesión anterior válida.
- Una respuesta `204` perdida igual consume el enlace; la persona puede probar la nueva contraseña o
  solicitar otro email de recuperación.
- La transacción de restablecimiento puede escribir un evento de outbox por cada sesión no revocada. La limpieza de sesiones
  y la publicación de eventos siguen siendo sus responsabilidades de ciclo de vida separadas existentes.
- Las tablas, restricciones e índices existentes son suficientes. No hay migración,
  dependencia nueva, configuración nueva ni versión de evento nueva.
- Gateway todavía necesita una ruta no autenticada aprobada y límites de recuperación en el borde antes de que
  los clientes de la aplicación puedan llamar a este contrato de Users a través del punto de entrada público de Discordia.

## Recorrido por el código

- [`passwords.py`](../../app/modules/identity/passwords.py) es la política de contraseñas compartida.
- [`reset.py`](../../app/modules/identity/recovery/reset.py) es dueño de la validación, la política de estado
  del token, la ubicación del hash y la secuencia de seguridad visible a nivel de aplicación.
- [`security.py`](../../app/modules/identity/recovery/security.py) parsea el bearer
  canónico de forma independiente de la semántica del refresh token.
- [`repository.py`](../../app/modules/identity/recovery/repository.py) contiene solo el
  límite transaccional respaldado por SQL, los bloqueos de cuenta primero y las operaciones de persistencia
  explícitas que pide el servicio de aplicación.
- [`revocation.py`](../../app/modules/identity/sessions/revocation.py) es dueño de la única forma
  existente del evento de revocación de sesión, reutilizada por el logout y el restablecimiento.
- [`router.py`](../../app/modules/identity/recovery/router.py) es dueño del contrato público de estado/error
  y deliberadamente no devuelve credenciales de reemplazo.
- [`factory.py`](../../app/core/factory.py) reutiliza un único procesador Argon2 acotado y conecta
  el consumo de forma independiente de la habilitación de la emisión.

## Verificación

Los tests unitarios y de API cubren la secuencia de seguridad explícita a nivel de aplicación, la política de contraseñas
compartida, la confirmación, el parseo estricto del bearer, los errores depurados, el comportamiento genérico
ante enlaces inválidos y el `204` sin sesión. Los tests de PostgreSQL
cubren cada estado terminal del token, un único ganador concurrente, el rollback completo, las actualizaciones de cuenta y
de token, el avance de versión, la revocación y los eventos por sesión, y una carrera entre refresh y restablecimiento
cuyo estado final nunca es refrescable.
