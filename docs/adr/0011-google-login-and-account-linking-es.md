> Traducción al español de [`0011-google-login-and-account-linking.md`](0011-google-login-and-account-linking.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0011: Identidad de Google, sesiones de Discordia

- Estado: aceptada
- Fecha: 2026-10-20
- Alcance: login con Google, primera vinculación de cuenta, cuentas sin contraseña

## Contexto

Google puede probar una identidad de Google. Users sigue siendo dueño de la cuenta y la
sesión de Discordia. El registro existente no verifica la titularidad del buzón: alguien podría
registrar el email de otra persona y elegir una contraseña antes de que esa persona llegue.
La vinculación automática por email podría dejar esa contraseña utilizable después de que el verdadero dueño
inicie sesión con Google.

## Decisión

- Usar ID tokens emitidos por Google, verificados por Users con las claves públicas de Google, nuestro
  client ID exacto, el emisor, el vencimiento, el momento de emisión, el email verificado y el nonce. No se necesita ningún client
  secret de Google, access token de API ni concesión de refresh offline.
- Vincular el subject estable de Google al usuario local. Los cambios de email en Google nunca
  mueven la identidad ni sobrescriben el email/perfil local.
- Una primera vinculación con una cuenta existente requiere su contraseña de Discordia, incluidas
  las cuentas de Gmail y Workspace. Las contraseñas olvidadas usan primero la recuperación por email.
  Los logins posteriores usan el subject guardado y no piden esa contraseña.
- La creación de cuentas solo con Google requiere Gmail o un email verificado de Google Workspace.
  Para otras direcciones de Google, `email_verified` puede describir una titularidad pasada; en su lugar, usar
  el registro local y la prueba de contraseña antes de vincular.
- Las cuentas nuevas tienen un hash de contraseña nulo. El login con contraseña ejecuta la verificación ficticia
  existente y las rechaza. La recuperación por email puede establecer una primera contraseña;
  su avance de versión y sus revocaciones de sesión existentes se aplican sin cambios.
- Cada intento obtiene un challenge aleatorio, guardado solo en la memoria del cliente. Users guarda
  su digest hexadecimal SHA-256, que Google firma como nonce. El challenge vence
  después de cinco minutos; su borrado condicional admite un único intercambio exitoso.
- Verificar Google y cualquier contraseña antes de tomar bloqueos de base de datos. Luego bloquear/volver a verificar
  la seguridad de la cuenta y hacer commit juntos de la cuenta/perfil, el vínculo de identidad, el consumo del challenge
  y la sesión normal. Las restricciones de unicidad arbitran las escrituras que compiten.
- Reutilizar las credenciales de acceso RS256 existentes, el almacenamiento hasheado del refresh, la entrega por cookie/nativa,
  el vencimiento fijo de la sesión, el refresh y el logout. Los intercambios desde navegador también
  requieren un Origin permitido exacto. El logout de Google y el logout de Discordia son independientes. El restablecimiento cambia la
  contraseña local y las sesiones; no desvincula la identidad de Google.

## Alternativas y consecuencias

La vinculación automática solo por email es más simple pero no puede probar la titularidad de una credencial
local existente. Borrar automáticamente su contraseña y sus sesiones afectaría a los
dispositivos existentes y no es parte de la vinculación. Aceptamos una confirmación de contraseña.

Guardar tokens del proveedor o introducir un framework OAuth general agrega estado
innecesario para un login solo de identidad. Mantenemos un único proveedor y ninguna credencial del proveedor.
Los JWKS de Google usan un plazo de socket de dos segundos, un cache de cinco minutos y dos lugares
de worker por proceso de Users; las claves no disponibles fallan cerrado con un 503 seguro.

Los challenges sobreviven a los cambios de réplica en PostgreSQL. La pérdida de una respuesta exitosa requiere
otro login explícito; el cliente nunca reenvía automáticamente el intercambio.
Una carrera por una restricción de unicidad también pide un nuevo intento, sin una cuenta parcial.

Desactivar el login con Google es el rollback operativo. Las sesiones existentes y el login con contraseña
siguen funcionando. El downgrade estructural se niega a inventar contraseñas o eliminar
cuentas sin contraseña; establecé contraseñas reales antes de hacer downgrade del esquema.

Contrato y configuración: [Login con Google](../google-login.md). Fundamento de las sesiones existentes:
[ADR 0001](0001-authentication-and-session-identity-es.md) y
[ADR 0002](0002-session-validation-refresh-and-revocation-es.md).

Guía del proveedor: [Verificación de ID tokens de Google y autoridad del email](https://developers.google.com/identity/sign-in/android/backend-auth).
