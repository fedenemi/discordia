> Traducción al español de [`0004-password-recovery-request-acceptance.md`](0004-password-recovery-request-acceptance.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0004: Aceptación de solicitudes de recuperación de contraseña

- Estado: aceptada
- Fecha: 2026-09-16
- Issue: DIS-112
- Relacionados: DIS-20, DIS-113, DIS-114, DIS-115, DIS-147, DIS-148
- Extiende: [ADR 0001](0001-authentication-and-session-identity-es.md)
- Modificado por: [ADR 0005](0005-capability-packages-inside-identity-es.md)

## Contexto

Una persona que perdió su contraseña necesita pedir la recuperación sin enterarse de si un
email pertenece a una cuenta, si esa cuenta está suspendida o si otra
solicitud fue aceptada recientemente. Users es dueño de la cuenta y del estado del token de restablecimiento, mientras que
Notifications es dueño de la entrega de emails. Por lo tanto, el límite de la solicitud debe crear trabajo
de entrega durable sin darle a Notifications autoridad sobre la validez del token y sin
persistir un bearer utilizable ni una dirección de destinatario como datos de evento comunes en texto plano.

El esquema ya contiene `password_reset_tokens` e `identity_outbox`. Esta porción
acepta y registra una solicitud de recuperación; DIS-147 publica el evento de outbox, DIS-115
lo entrega y DIS-113 consume el bearer para cambiar la contraseña e invalidar
sesiones.

## Decisión

### Contrato público y resistencia a la enumeración

`POST /api/v1/users/password-recovery-requests` acepta un único campo `email` acotado. Usa
la misma normalización `strip().lower()` y la misma validación de sintaxis basada en estándares que
el registro, sin verificación de entregabilidad por DNS.

Una sintaxis de email mal formada devuelve la respuesta estable y sin valores `422 invalid_email`.
Toda solicitud sintácticamente válida devuelve el mismo cuerpo `202` no cacheable ya sea que la
cuenta esté:

- activa y aceptada;
- desconocida;
- suspendida; o
- dentro de la ventana de throttle de la cuenta.

El endpoint no varía el resultado público según esos estados. No se intenta igualar el tiempo de
respuesta en la capa de aplicación; el rate limiting de Gateway/IP y los
controles operativos de abuso siguen siendo responsabilidades del borde.

La recuperación está desactivada por defecto. Un deploy con la recuperación desactivada devuelve un
`503 recovery_unavailable` no cacheable con `Retry-After: 60` antes de buscar la cuenta. Activar la
funcionalidad requiere un ID de clave seguro y una clave canónica en Base64URL sin padding que se decodifique en
exactamente 32 bytes.

### Política de token y throttle

Una solicitud aceptada crea 32 bytes aleatorios y devuelve su representación Base64URL sin padding de
43 caracteres solo al constructor del sobre en memoria. Users persiste solo
`SHA-256(raw_bytes)`. Un hash determinístico es apropiado porque un valor uniformemente aleatorio de
256 bits no puede adivinarse de forma factible, y se necesita un digest indexado para la búsqueda
posterior.

El token vence exactamente una hora después del momento de la solicitud aceptada. Una cuenta puede
recibir como máximo una emisión aceptada en una ventana fija de 60 segundos. El momento de la última
solicitud persistida es el que manda; una cuenta desconocida o suspendida no crea ningún registro
de throttle. Gateway puede imponer además límites por IP, pero esos no reemplazan la
regla con alcance de cuenta.

### Transacción y concurrencia

Una solicitud elegible usa esta secuencia en una única transacción corta de base de datos:

1. Bloquear la fila de la cuenta seleccionada por el email normalizado.
2. Volver a verificar que la cuenta esté activa.
3. Leer el momento de creación de su último token de restablecimiento y devolver la respuesta genérica si está en throttle.
4. Preparar un ID de restablecimiento, un ID de evento, un vencimiento de una hora, el hash de la credencial y el sobre
   de entrega protegido.
5. Revocar cualquier predecesor no consumido y no revocado.
6. Cancelar cualquier trabajo de outbox predecesor no publicado que coincida, borrar sus bytes protegidos
   y la referencia a la clave, y marcarlo `recovery_superseded`.
7. Insertar las nuevas filas de token de restablecimiento y de outbox de forma atómica.

La fila de la cuenta es el punto de serialización compartido con los futuros cambios de seguridad
de la cuenta. Las solicitudes que compiten por una misma cuenta no pueden pasar ambas la verificación de throttle. El
orden de bloqueo sigue siendo la cuenta primero, igual que en las operaciones de ciclo de vida de sesiones, lo que evita
órdenes de bloqueo de seguridad inconsistentes.

La revocación del predecesor, el borrado del payload protegido y la nueva inserción hacen commit juntos.
Si falla el cifrado, la inserción o el commit, la transacción hace rollback y el token
anterior y el trabajo de entrega no publicado siguen siendo utilizables. No ocurre ninguna E/S de red mientras la
transacción está abierta.

### Límite de entrega protegida

Users y Notifications usan el contrato AES-256-GCM versión uno definido por el
[ADR 0001 de Notifications](../../../discordia-notifications/docs/adr/0001-recovery-email-delivery-es.md).
Ese registro es el canónico para el cifrado, los datos asociados, la construcción del enlace, SMTP
y el comportamiento ante fallas de entrega.

Users sella solo el destinatario normalizado y el bearer de restablecimiento crudo. Los datos autenticados
vinculan el texto cifrado al tipo de evento, el ID de evento, el ID de usuario, el ID de restablecimiento y el vencimiento exacto.
El ID estable de la fila de outbox también es el ID del evento, así que los reintentos de publicación conservan la misma
identidad criptográfica.

El JSONB común contiene solo `reset_id`, `expires_at`, la versión del sobre y el nonce.
Las columnas tipadas existentes guardan el texto cifrado y el ID de clave; los `user_id`,
`event_type` y timestamps existentes del outbox proveen los metadatos de enrutamiento restantes. Ni el
destinatario ni el bearer se guardan ni se registran en logs en texto plano.

La clave dedicada de recuperación no debe ser una clave de firma de access tokens. La validación de la clave se
realiza fuera del camino de errores de validación de Pydantic que incluye la entrada, para que el material secreto inválido
no pueda repetirse en strings de excepciones, representaciones ni volcados de configuración.
El arranque resuelve el material de la clave de recuperación antes de crear el engine de base de datos, fallando
cerrado sin reservar ningún recurso de base de datos.

### Responsabilidades y flujo de trabajo incompleto

- Users decide si emitir un token y sigue siendo la única autoridad que luego puede
  consumirlo.
- DIS-147 es dueño de reclamar y publicar `users.password_recovery_requested.v1` desde el
  outbox de Users.
- Notifications es dueño de abrir el sobre protegido e intentar la entrega del email;
  nunca decide si el token es válido.
- DIS-113 es dueño del consumo atómico del bearer, el reemplazo de la contraseña, la revocación de sesiones
  y el avance de `security_version`.
- La validación de sesión actual de Gateway rechazará los access tokens anteriores después de ese
  cambio de versión de seguridad. DIS-112 en sí no modifica sesiones.
- Gateway todavía no expone la recuperación como una ruta pública no autenticada ni aplica el
  límite de borde específico de recuperación. Hasta que se agregue esa integración, el endpoint de Users está
  disponible solo para diagnósticos directos del servicio y tests, no para clientes de la aplicación.

## Alternativas rechazadas

- **Devolver resultados distintos para cuentas desconocidas, suspendidas o en throttle:** provee
  un oráculo de descubrimiento de cuentas y de su estado.
- **Guardar o publicar el token crudo y el destinatario como JSON normal:** expone innecesariamente
  un secreto bearer y datos personales a la inspección de la base de datos, las herramientas del broker y los logs.
- **Cifrar solo el token:** igual dispersa la dirección del destinatario fuera del proceso
  que la necesita.
- **Usar hash de contraseñas para el token de restablecimiento:** agrega costo intensivo en memoria sin mejorar
  la resistencia de un secreto uniformemente aleatorio de 256 bits e impide una búsqueda
  indexada eficiente.
- **Verificar el throttle sin bloquear la cuenta:** dos solicitudes concurrentes podrían ambas
  observar elegibilidad y crear varias entregas vigentes.
- **Hacer commit del token y encolar el email por separado:** una caída podría dejar un
  token imposible de entregar o un email sin el estado de token autoritativo correspondiente.
- **Invalidar sesiones cuando se solicita un email de recuperación:** tener acceso a una dirección
  de email no prueba la titularidad de la cuenta; las sesiones cambian solo después de un consumo
  exitoso del token y el reemplazo de la contraseña.
- **Hacer que Notifications valide o consuma el token:** cruza el límite de responsabilidad
  de Users y crea dos autoridades para el estado de identidad.
- **Exigir secretos de recuperación en todos los deploys de inmediato:** rompería los entornos
  existentes antes de que se conecten las porciones de publicación y de entrega integrada.

## Consecuencias

- Las solicitudes públicas válidas deliberadamente no dan ninguna señal de que se creó trabajo de recuperación.
- El bloqueo de la cuenta serializa la emisión de recuperaciones con otras escrituras de seguridad del mismo
  usuario, cambiando algo de concurrencia por cuenta por un estado determinístico.
- La entrega protegida requiere que Users y Notifications compartan una clave dedicada hasta que
  se introduzca un futuro contrato de rotación con varias claves.
- El esquema existente es suficiente; DIS-112 no necesita migración ni dependencias nuevas.
- Hasta que DIS-147 esté completo, el trabajo de entrega aceptado queda pendiente en
  `identity_outbox`; la API sigue significando, con verdad, aceptado, no enviado por email.
- Hasta que se agreguen el enrutamiento de Gateway y el throttle en el borde, el endpoint no es utilizable
  a través del punto de entrada público obligatorio de Discordia.
- La limpieza de filas de restablecimiento vencidas, los reintentos del publisher, el endurecimiento de la entrega, las pantallas del cliente
  y el consumo del restablecimiento siguen siendo issues separados.

## Recorrido por el código

- [`service.py`](../../app/modules/identity/recovery/service.py) contiene la normalización,
  la elegibilidad, el throttle, la vida útil y la secuencia del caso de uso sin SQLAlchemy ni HTTP.
- [`repository.py`](../../app/modules/identity/recovery/repository.py) hace explícitos el
  bloqueo de la cuenta y las escrituras atómicas de restablecimiento/outbox.
- [`security.py`](../../app/modules/identity/recovery/security.py) genera el par
  bearer/hash e implementa el contrato productor AES-GCM versión uno.
- [`router.py`](../../app/modules/identity/recovery/router.py) es dueño de la respuesta HTTP
  genérica y del comportamiento con el deploy desactivado.
- [`config.py`](../../app/core/config.py) valida el material de clave habilitado sin
  reflejar secretos, y [`factory.py`](../../app/core/factory.py) conecta la funcionalidad
  solo cuando está habilitada.

## Verificación

Los tests unitarios y de API cubren la normalización, la entrada inválida, los estados de cuenta
indistinguibles, la configuración desactivada, los límites exactos del throttle, el vencimiento de una hora, la no
persistencia del token crudo, la autenticación del sobre protegido, el rollback y los errores de arranque
seguros respecto de secretos. Los tests de PostgreSQL prueban la aceptación concurrente con un único ganador, la revocación
del predecesor y el borrado del payload, la persistencia atómica de restablecimiento/outbox y el rollback cuando
falla la operación de persistencia de la recuperación.
