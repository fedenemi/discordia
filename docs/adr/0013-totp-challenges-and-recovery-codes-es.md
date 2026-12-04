> Traducción al español de [`0013-totp-challenges-and-recovery-codes.md`](0013-totp-challenges-and-recovery-codes.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0013: Challenges TOTP y códigos de recuperación

- Estado: aceptada
- Fecha: 2026-10-22
- Issue: DIS-329

## Contexto

Actualmente el login con contraseña crea una sesión en la misma transacción que vuelve a verificar el
snapshot de la contraseña. Con 2FA a nivel de cuenta, una contraseña correcta debe probar solo el primer
factor: no puede existir ningún access token, refresh token ni sesión hasta que TOTP o un código de
recuperación también tengan éxito. Las semillas TOTP deben seguir siendo recuperables para la verificación, mientras que los códigos
de recuperación y los challenges no deberían ser utilizables después de una filtración de la base de datos.

El diseño debe preservar la entrega del refresh por cookie/cuerpo, acotar los intentos repetidos entre
procesos y reinicios, evitar la reutilización concurrente, dejar sin cambios el login con Google y con PIN,
y evitar revocar las sesiones existentes al activar o desactivar.

## Decisión

### Enrolamiento protegido

Users mantiene una configuración por cuenta. Iniciar la configuración guarda una semilla pendiente de diez minutos
cifrada con AES-256-GCM bajo una clave de ejecución dedicada. El texto cifrado se vincula al
UUID de la cuenta como dato autenticado. La respuesta contiene una URI estándar `otpauth://`;
los clientes generan las imágenes QR porque Users no es dueño de la presentación.

Un TOTP SHA-1 válido de seis dígitos dentro de un paso de reloj de 30 segundos activa la fila. El
contador aceptado se convierte en el límite inicial contra replay. La misma transacción inserta diez
digests de códigos de recuperación, mientras que los códigos en texto plano se devuelven una sola vez después del commit. Cada código
contiene 128 bits aleatorios, así que la búsqueda por SHA-256 es apropiada sin hash de contraseñas.

### Challenge del primer factor

El snapshot del login con contraseña incluye si la configuración está activa, y la reverificación
bajo bloqueo debe observar el mismo valor. Para una cuenta activa, el login inserta un challenge de cinco minutos
en lugar de una sesión. El cliente guarda 256 bits aleatorios; la persistencia conserva
solo el SHA-256, la cuenta, la versión de seguridad probada, el vencimiento, el conteo de fallas y la entrega
del refresh solicitada. Un restablecimiento de contraseña posterior, una suspensión u otro cambio de versión vuelve
desactualizada esa prueba del primer factor. Una configuración pendiente no cambia el login.

### Finalización atómica

La verificación del segundo factor deriva el digest del challenge, resuelve su dueño y bloquea
la cuenta, el challenge, la configuración y luego el código de recuperación. Un TOTP válido avanza el último
contador aceptado; un código de recuperación válido marca esa fila como consumida. Esa escritura, el consumo
del challenge y la inserción común de la sesión comparten una transacción. Por lo tanto, los intentos concurrentes
tienen un único ganador, y una falla de firma o de persistencia hace rollback de todos los efectos.

Los factores incorrectos incrementan un contador durable por challenge. La quinta falla consume
el challenge. Un estado inválido, vencido, consumido, agotado, inactivo o criptográficamente
no disponible siempre falla sin sesión. Las fallas de descifrado de TOTP devuelven un
error neutral de no disponible y nunca recurren a un login solo con contraseña.

### Desactivación

La desactivación verifica la contraseña actual después de una lectura desacoplada de la cuenta, luego bloquea y
vuelve a verificar ese snapshot de contraseña/seguridad antes de borrar la configuración, los códigos de recuperación
y los challenges pendientes. No incrementa la versión de seguridad ni revoca
las sesiones existentes porque DIS-329 excluye explícitamente ese comportamiento.

## Alternativas rechazadas

- Guardar un hash de la semilla TOTP no puede funcionar porque la verificación requiere la semilla.
- Las semillas en texto plano hacen que una filtración de la base de datos sea utilizable de inmediato en apps autenticadoras.
- Guardar challenges o códigos de recuperación en texto plano conserva innecesariamente bearers vigentes.
- Codificar la prueba del primer factor en un token firmado autocontenido no puede persistir los intentos
  ni garantizar un único uso sin otro almacén de estado autoritativo.
- Crear una sesión temporal después de verificar la contraseña arriesga tratar una autenticación
  incompleta como identidad y complica a cada consumidor de sesiones.
- Los contadores de intentos en memoria divergen entre réplicas y desaparecen al reiniciar.
- Consumir un código de recuperación antes o después de crear la sesión en transacciones separadas
  permite pérdidas o reutilización concurrente.

## Consecuencias

- Los deploys deben proveer y rotar deliberadamente material de cifrado dedicado;
  quitarlo hace que el 2FA activo falle cerrado.
- Los códigos de recuperación no pueden volver a mostrarse. La regeneración es un contrato futuro separado.
- Un mismo código del autenticador no puede completar dos challenges, ni siquiera dentro de la ventana
  de reloj aceptada.
- Un intento de recuperación concurrente perdedor registra una falla en su propio challenge pero no
  afecta la sesión del ganador.
- La migración `0005_two_factor_authentication` crea tres tablas vacías e índices,
  sin reescribir filas existentes. El downgrade elimina de forma permanente todo el estado de 2FA.

## Verificación

Los tests unitarios cubren TOTP compatible con el RFC, la vinculación del cifrado y la detección de manipulaciones, bearers
seguros respecto de secretos, el ciclo de vida del enrolamiento, la reverificación de la contraseña, el replay, el agotamiento persistente de intentos,
los contratos HTTP, la validación y los errores no cacheables. La integración con PostgreSQL aplica
la migración real, verifica el almacenamiento solo cifrado/de digests, comprueba que no se cree ninguna sesión por contraseña
de forma prematura, hace competir un código de recuperación entre dos challenges, desactiva el 2FA
y confirma que un login posterior con contraseña ya no pide un segundo factor.
