> Traducción al español de [`0012-device-bound-pin-authentication.md`](0012-device-bound-pin-authentication.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0012: Autenticación con PIN ligada al dispositivo

- Estado: aceptada
- Fecha: 2026-10-20
- Issue: DIS-323

## Contexto

DIS-19 requiere que un usuario ya registrado configure un PIN numérico en una instalación
móvil y luego se autentique allí sin email ni contraseña. Las fallas repetidas
deben exigir temporalmente la autenticación completa, y conocer el mismo PIN en otro
dispositivo no debe ser suficiente. Users es dueño de las credenciales y las sesiones; la integración con Gateway y Android
son subissues separados.

Un PIN de seis dígitos tiene solo un millón de combinaciones. Guardar un hash Argon2id de ese PIN
solo haría más lentos los intentos de adivinarlo, pero igual permitiría que un atacante con la base de datos verifique todo el
espacio offline. Un ID de dispositivo provisto por el cliente suele ser público y falsificable, así que no
agrega posesión de un secreto. El flujo también debe preservar la revocación de sesiones existente y
evitar mantener recursos de base de datos durante trabajo intensivo en memoria.

## Decisión

### Enrolamiento y vinculación con el dispositivo

Una cuenta activa autenticada llama a `POST /api/v1/users/me/pin-credentials` con
de 6 a 64 dígitos ASCII. Users genera 256 bits aleatorios, devuelve una sola vez su representación canónica
Base64URL sin padding y guarda solo:

- el SHA-256 de los bytes aleatorios para la búsqueda indexada;
- el Argon2id de una vinculación con prefijo de longitud de la credencial del dispositivo y el PIN;
- la versión de seguridad de la cuenta al momento del enrolamiento; y
- timestamps de fallas y de bloqueo por credencial.

El cliente nativo debe conservar la credencial devuelta en el almacenamiento seguro de la plataforma.
La posesión de ese valor no exportado es la vinculación práctica con la instalación. No se pretende
una atestación de hardware. Pueden coexistir varias credenciales porque cada instalación
se enrola de forma independiente; el listado y la eliminación remota se postergan.

### Autenticación y sesiones

`POST /api/v1/users/sessions/pin` acepta la credencial del dispositivo y el PIN y siempre usa
la entrega del refresh nativa en el cuerpo de la respuesta. Una verificación exitosa crea la sesión
común de siete días y el access token RS256 de 15 minutos, así que el refresh, el logout, la suspensión y
la validación de la sesión actual no necesitan variantes específicas para PIN.

La operación sigue este orden:

1. Validar y derivar la clave de búsqueda, leer un snapshot desacoplado de la credencial y liberar
   la conexión a la base de datos.
2. Realizar una verificación Argon2id real o ficticia bajo el limitador de proceso existente.
3. En una transacción nueva, bloquear la cuenta y luego la credencial.
4. Volver a verificar el estado activo, los hashes y la versión de seguridad del enrolamiento.
5. Hacer commit del estado de fallas actualizado o de un reinicio más la inserción estándar de la sesión.

Este orden de cuenta primero coincide con otras transiciones de seguridad. Un intento correcto que compite
con la quinta falla observa el estado serializado de la credencial: el que bloquea primero
hace commit primero, y un request posterior no puede saltear un bloqueo activo.

### Política de fallas

El conteo de fallas está aislado por credencial. Los intentos uno a cuatro devuelven el neutral
`401 invalid_pin_credentials`. El intento cinco hace commit de `locked_until = now + 15 minutes`
y devuelve `423 pin_temporarily_locked` con `retry_at`; los PIN correctos siguen siendo rechazados
durante esa ventana. El siguiente intento incorrecto después del vencimiento empieza en uno, mientras que el éxito
borra ambos campos.

Un transporte mal formado recibe el `422` depurado común. Las credenciales desconocidas realizan
trabajo Argon2id ficticio. Una credencial desconocida, un PIN incorrecto, la suspensión, una versión de seguridad desactualizada
y un estado de verificador modificado comparten el mismo `401`. Las respuestas de enrolamiento y autenticación
nunca son cacheables, y el código de la aplicación no debe registrar en logs ninguno de los dos factores.

## Alternativas rechazadas

- Hashear solo el PIN deja su pequeño espacio de claves verificable offline después de una pérdida de la base de datos.
- Tratar un ID de dispositivo público del sistema operativo como secreto no vincula la posesión y crea un
  identificador de rastreo.
- Mantener los contadores de fallas solo en la memoria de la aplicación pierde la protección entre reinicios
  y difiere entre réplicas.
- Emitir un tipo de token separado para PIN duplica la lógica de ciclo de vida y revocación de sesiones.
- Mantener un bloqueo de fila durante Argon2id consume innecesariamente una conexión del pool de base de datos
  y aumenta la contención.

## Consecuencias

- Una filtración de la base de datos no incluye el secreto aleatorio del dispositivo necesario para probar PIN.
- El robo tanto de la credencial del almacenamiento seguro como del PIN permite la autenticación; Android debe
  proteger y borrar su credencial local de forma apropiada.
- Los cambios de versión de seguridad de la cuenta invalidan las credenciales de PIN anteriores sin borrar
  sus filas sin auditoría; la limpieza o la gestión de dispositivos pueden agregarse por separado.
- La nueva migración crea una tabla vacía e índices sin reescribir las filas existentes.
  El downgrade borra las credenciales enroladas y el historial de bloqueos.
- Ramas de funcionalidades independientes a partir del esquema inicial crearon varios heads de Alembic.
  La revisión de integración `0004_merge_pin_identity_heads` une el head existente de federación/
  bloqueos con el head de PIN sin reescribir ninguna migración aplicada.

## Verificación

Los tests unitarios cubren el formato y la vinculación de la credencial, el enrolamiento, la verificación ficticia,
la creación exitosa de sesiones, los intentos incorrectos, el bloqueo en el quinto intento, los bloqueos activos y
vencidos, la invalidación por versión de seguridad, los errores HTTP y la validación depurada. Los tests de integración
con PostgreSQL ejercitan material Argon2id real, el estado de bloqueo persistente, una credencial de
otro dispositivo, la recuperación tras el vencimiento, los permisos de ejecución y la persistencia estándar de sesiones.
