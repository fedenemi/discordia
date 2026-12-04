> Traducción al español de [`0015-per-account-password-login-lockout.md`](0015-per-account-password-login-lockout.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0015: Bloqueo del login con contraseña por cuenta

- Estado: aceptada
- Fecha: 2026-12-03

## Contexto

Las pautas de autenticación exigen rate limiting del login por IP y por cuenta.
Gateway limita `POST /api/v1/users/sessions` a 10 requests por minuto por IP de
cliente, pero no puede limitar por cuenta: no tiene una identidad de cuenta confiable antes de que
se verifique la contraseña, y leer el email en el borde agregaría allí manejo de cuerpos
sensibles (ver la arquitectura de Gateway, "Rate limiting"). Por lo tanto, un atacante que reparte
intentos para una cuenta entre muchas direcciones estaba acotado solo por el costo de
Argon2id. Las solicitudes de recuperación, los PIN de dispositivo y los challenges de 2FA ya tenían sus propios
límites a cargo de Users; el login con contraseña no tenía ninguno.

## Decisión

Users cuenta las contraseñas incorrectas consecutivas por cuenta en dos columnas de `users`
(`password_failed_attempts`, `password_locked_until`), agregadas por la migración
`0012_password_login_lockout`.

- Los intentos uno a cuatro guardan el nuevo conteo. El quinto además guarda
  `password_locked_until = now + 15 minutes`.
- Mientras dura el bloqueo, se rechaza todo login con contraseña para esa cuenta, incluido
  uno con la contraseña correcta, y el estado guardado no cambia.
- Después de que vence el bloqueo, la siguiente contraseña incorrecta vuelve a empezar en uno.
- Una contraseña correcta fuera de un bloqueo borra ambos campos en la misma transacción que
  inserta la sesión o el challenge de 2FA. Un restablecimiento de contraseña también los borra.

El conteo se lee y se escribe dentro de la transacción de login existente, después de que la
fila de la cuenta se bloquea `FOR UPDATE`. Por lo tanto, los intentos concurrentes se cuentan de a
uno. La falla se confirma primero y el error se lanza después,
porque lanzarlo dentro de la transacción haría rollback del conteo.

Todo rechazo mantiene el `401 invalid_credentials` público. La verificación Argon2id
igual se ejecuta para una cuenta bloqueada, así que una cuenta bloqueada no responde más rápido que una
contraseña incorrecta. El límite y la duración son los mismos que los del bloqueo del PIN de dispositivo
(ADR 0012) y son constantes del módulo, no configuración.

## Alternativas

- **Limitar por cuenta en Gateway.** Rechazada por los motivos del contexto: no hay
  identidad confiable en el borde, y el email tendría que parsearse allí.
- **Contadores en la memoria de la aplicación.** Sin migración, pero el conteo se pierde en cada
  reinicio y difiere entre réplicas. El servicio deployado se duerme cuando está inactivo, así que
  un atacante podría reiniciar el conteo esperando.
- **Devolver `423` con `retry_at`, como hace el flujo de PIN.** Más amigable para el dueño,
  pero le dice a cualquiera que envíe un email que la cuenta existe y está bloqueada.
  Una credencial de dispositivo es secreta; un email no.
- **Demora progresiva en lugar de un bloqueo.** Mantener los requests abiertos ocupa workers,
  y una demora guardada por cuenta necesita las mismas columnas que un bloqueo.
- **CAPTCHA después de algunas fallas.** Necesita un proveedor externo y trabajo en los clientes de
  Web y Android.
- **Una tabla de intentos separada.** Soporta ventanas deslizantes, pero necesita limpieza y un
  segundo bloqueo. Una fila que el login ya bloquea es suficiente para esta regla.

## Consecuencias

- Cualquiera que conozca un email puede mantener bloqueado el login con contraseña de esa cuenta
  enviando cinco contraseñas incorrectas cada 15 minutos. El dueño igual puede iniciar sesión con
  Google o con un PIN de dispositivo, y un restablecimiento de contraseña levanta el bloqueo. Este es el costo
  aceptado de no revelar el bloqueo.
- Al dueño no se le dice que espere: una cuenta bloqueada se ve como una contraseña incorrecta.
- Una contraseña incorrecta para una cuenta conocida ahora confirma una pequeña escritura que un email
  desconocido no. Argon2id domina el tiempo de respuesta; esto no es una
  garantía de tiempo constante.
- El bloqueo cubre solo `POST /api/v1/users/sessions`. La primera vinculación con Google a una
  cuenta existente también verifica la contraseña de Discordia y está acotada solo por el
  límite por IP de Gateway.
- La migración `0012_password_login_lockout` agrega dos columnas con valores por defecto constantes
  y dos restricciones check a `users`; no reescribe filas y no necesita ningún permiso
  nuevo. La readiness requiere la nueva revisión. El downgrade elimina las columnas, así que
  se pierden los bloqueos activos.

## Verificación

Los tests unitarios cubren el conteo, el bloqueo en la quinta falla, el rechazo de una contraseña
correcta durante un bloqueo sin extenderlo, el reinicio después del vencimiento y el reinicio ante
un éxito con y sin 2FA. Los tests de integración con PostgreSQL ejecutan cinco contraseñas incorrectas
concurrentes contra material Argon2id real, verifican el bloqueo guardado, la contraseña
correcta rechazada, la recuperación después del vencimiento, las restricciones check y el reinicio por
la recuperación de contraseña.
