> Traducción al español de [`0001-recovery-email-delivery.md`](0001-recovery-email-delivery.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0001: Entrega protegida del email de recuperación de contraseña

- Estado: aceptada
- Fecha: 2026-09-15
- Issue: DIS-115
- Modificada: 2026-09-16 por DIS-148
- Relacionadas: DIS-112, DIS-113, DIS-147, DIS-148, DIS-114

## Contexto

Users es dueño de las cuentas, las credenciales, los reset tokens y las sesiones. Notifications es dueño de la
entrega de emails y de su historial de entregas. Un mensaje de recuperación de contraseña tiene que atravesar RabbitMQ sin
poner la dirección del destinatario ni el bearer reset token en el JSON común del evento, en los logs ni en texto plano
duradero. El flujo también tiene que evitar enviar links vencidos y debe registrar lo que pasó
alrededor de SMTP sin afirmar que la entrega del broker y la del email son exactly-once.

Las decisiones de autenticación y de sesión de Users siguen siendo canónicas en
[ADR 0001](../../../discordia-users/docs/adr/0001-authentication-and-session-identity-es.md)
y [ADR 0002](../../../discordia-users/docs/adr/0002-session-validation-refresh-and-revocation-es.md).
Esta decisión no las duplica ni las reemplaza.

## Propiedad y consecuencias sobre la sesión

Notifications nunca autentica una sesión y nunca decide si un reset token se puede
usar. Users crea un reset token aleatorio, guarda solo su hash de búsqueda SHA-256, lo limita a una
hora y lo va a consumir de forma atómica junto con el cambio de contraseña. El diseño de recuperación aprobado
también revoca las sesiones existentes e incrementa la versión de seguridad de la cuenta durante ese reseteo.
La validación de Users por operación que hace el Gateway rechaza entonces los access tokens que llevan la versión vieja.

Notifications usa el vencimiento solo como guarda de entrega. Un mensaje enviado justo antes del vencimiento puede
llegar después; Users sigue siendo la autoridad y rechaza el link vencido.

```mermaid
sequenceDiagram
    participant U as Users
    participant R as RabbitMQ
    participant N as Notifications
    participant D as Notifications PostgreSQL
    participant S as SMTP
    participant C as Client

    U->>R: users.password_recovery_requested.v1
    R->>N: protected recovery event
    N->>D: insert job, then claim attempt + lease
    N->>N: authenticate/decrypt in memory; recheck expiry
    N->>S: send stable Message-ID and recovery link
    S-->>N: accepted or failed/unknown
    alt SMTP accepted
        N->>D: complete attempt + job; erase protected payload
        S-->>C: recovery email
        C->>U: reset ID + bearer token + new password
    else known transient and another attempt fits
        N->>D: complete attempt; schedule retry; retain protected payload
    else terminal outcome
        N->>D: complete attempt + job; erase protected payload
    end
    Note over U: token validity and session invalidation belong to Users
```

## Contrato del evento y del cifrado

El tipo de evento existente sigue siendo `users.password_recovery_requested.v1`. Su payload visible
contiene `user_id`, `reset_id`, `expires_at` y un `protected_envelope` con `version`,
`key_id`, un nonce de 12 bytes en Base64URL sin padding y un texto cifrado acotado con su tag GCM.

El JSON descifrado de la versión uno es deliberadamente pequeño:

```json
{
  "recipient_email": "learner@example.com",
  "reset_token": "<43-character unpadded Base64URL value>"
}
```

El token se decodifica en exactamente 32 bytes aleatorios. La dirección ya tiene que venir normalizada por Users.
Ambos valores existen en texto plano solo durante un intento de entrega.

La versión uno usa AES-256-GCM con un tag de autenticación de 128 bits. Autentica las siguientes
líneas UTF-8, con `\n` entre líneas y sin salto de línea final:

```text
users.password_recovery_requested.v1
<event UUID>
<user UUID>
<reset UUID>
<expiry epoch seconds>
<expiry nanoseconds>
```

Usar componentes de epoch evita diferencias de formato de timestamps entre Python y Kotlin. La autenticación vincula
el destinatario/token cifrado al evento, al usuario, al flujo de reseteo y al vencimiento, de modo que mover el texto cifrado
entre eventos que por lo demás son válidos falla de forma cerrada. DIS-147 tiene que producir exactamente este contrato y reutilizar
el mismo nonce/texto cifrado en los reintentos de publicación.

El primer despliegue acepta un único ID de clave configurado y una única clave dedicada de 32 bytes. El ID de clave
externo igual hace explícita una discrepancia. Un anillo de rotación de varias claves queda diferido hasta que la rotación sea un
requisito actual; se rechazó probar silenciosamente claves no relacionadas porque oculta errores de configuración
y complica el diagnóstico de fallas.

## Estado duradero y fronteras de transacción

El esquema V1 existente es suficiente. `protected_payload` guarda el sobre protegido canónico
serializado como `bytea`; `encryption_key_id` conserva su referencia indexada a la clave. La
huella de 32 bytes cubre los campos conocidos y normalizados del evento. Una reentrega igual de evento/reseteo
no tiene efecto o retoma un job pendiente no tomado; la reutilización con datos inmutables cambiados es un conflicto
permanente.

La ingesta, la toma y la finalización son tres transacciones cortas de PostgreSQL:

1. La ingesta usa la hora de PostgreSQL para insertar el job protegido antes de la confirmación al broker.
   El trabajo ya vencido se registra como `expired` sin retener bytes protegidos.
2. La toma bloquea el job, verifica el vencimiento y el momento programado, lo cambia a `sending`, asigna un lease
   acotado e inserta el siguiente intento numerado como `started` de forma atómica.
3. La finalización bloquea el mismo lease y siempre cierra el intento. Un reintento devuelve el job a
   `pending` y retiene las referencias al texto cifrado y a la clave; una resolución terminal cierra el job y
   las borra de forma atómica.

El descifrado y SMTP ocurren entre transacciones. Mantener el I/O de red fuera de una transacción de
base de datos evita que un proveedor lento retenga locks de filas o conexiones.

## Decisiones sobre el link y SMTP

Notifications es dueño de la presentación del email y arma el link a partir de una URL base del cliente
configurada. `reset_id` y `token` se ubican en el fragmento de la URL. Los navegadores no envían fragmentos en
las solicitudes HTTP comunes, lo que reduce la exposición en los logs de acceso de los servidores web; DIS-116 y DIS-117
tienen que leer y borrar ese fragmento antes de llamar a Users.

La primera plantilla es texto plano. Esto evita una frontera innecesaria de escape/renderizado de HTML.
El `Message-ID` SMTP estable se deriva del ID del evento, que no es sensible. `sent` significa solo que
SMTP aceptó el mensaje; no promete que llegue a la bandeja de entrada.

La entrega de recuperación está deshabilitada por defecto. Habilitarla requiere un remitente, una URL base, un ID de clave,
una clave y un lease acotado válidos. DIS-114 es dueño de proveer los secretos correspondientes y de habilitar el camino
local real de Users a Mailpit.

## Clasificación de fallas y máquina de estados de reintentos

RabbitMQ es dueño del transporte hasta que la ingesta duradera tiene éxito; PostgreSQL es dueño de la entrega después de la ingesta.
El listener mantiene la confirmación automática, así que retornar después de una inserción exitosa, de un duplicado
exacto, de un vencimiento o de un reintento persistido confirma la entrega al broker. El trabajo mal formado o en conflicto
y las fallas terminales detectadas durante esa llamada original del listener se rechazan hacia la
dead-letter queue. Una vez que se persistió un resultado transitorio, el mensaje del broker se confirma;
por lo tanto, un resultado posterior programado permanente o desconocido existe solo en el job de PostgreSQL y en el
historial de intentos, porque ya no queda ninguna entrega del broker para rechazar. PostgreSQL es el registro de
inspección para esos resultados posteriores a la confirmación. Una reentrega con la misma huella inmutable observa o
retoma el job existente en lugar de insertar otro.

La clasificación SMTP usa fallas tipadas de Spring Mail y códigos de respuesta SMTP estructurados de Angus,
nunca el texto del mensaje del proveedor. La evidencia permanente tiene prioridad en una falla agregada, y una
falla es transitoria solo cuando se sabe que todas sus causas terminales son seguras de reintentar:

| Observación | Intento | Job | Material protegido |
| --- | --- | --- | --- |
| Aceptación SMTP | `sent` | `sent` | borrado |
| SMTP 4xx o falla de conexión antes de enviar | `transient_failure` | `pending` cuando entra otro intento | retenido solo para ese reintento |
| SMTP 5xx, autenticación, dirección/mensaje inválido, sobre protegido inválido | `permanent_failure` | `failed` | borrado |
| Sin respuesta definitiva después de que el envío pudo haber empezado | `unknown` | `failed` | borrado |
| La solicitud vence antes de SMTP | `permanent_failure` con un código de resultado de vencimiento | `expired` | borrado |

Hay como máximo cinco intentos. Las fallas conocidas como transitorias después de los intentos uno a cuatro usan
demoras persistidas de 1s, 2s, 4s y 8s. La hora de un reintento tiene que ser estrictamente anterior al vencimiento del reseteo; si la
siguiente demora alcanza el vencimiento, el job pasa a `expired` de inmediato. Esta política está intencionalmente
definida en el código y no es configurable en runtime, para que todas las instancias apliquen una única regla inspeccionable.

Un worker programado y acotado consulta una vez por segundo y procesa como máximo diez jobs accionables por
ejecución. Selecciona los jobs `pending` vencidos y los leases `sending` expirados con `FOR UPDATE SKIP LOCKED`, de modo que
varias instancias saltean las filas que otra instancia ya tiene. SMTP queda fuera de las transacciones de toma y de
finalización. `CURRENT_TIMESTAMP` de PostgreSQL, y no el reloj de la aplicación de una instancia,
decide el vencimiento en la ingesta, el vencimiento previo a SMTP, el trabajo pendiente, los leases expirados, la propiedad de la finalización y
el plazo absoluto de reintento. Un worker aporta solo la duración de reintento definida en el código, así que el desfase de relojes
no puede adelantar ni atrasar un reintento ni borrar trabajo que por lo demás es válido.

Cuando un lease expira, el worker marca de forma atómica el intento `started` abandonado como `unknown` y,
cuando los intentos y el vencimiento lo permiten, crea el siguiente intento con lease. El worker viejo no puede finalizar
después de que expira el lease. Si SMTP aceptó antes de que ese worker se cayera, el reintento puede enviar un duplicado.
Todos los intentos reutilizan el `Message-ID` derivado del evento, lo que puede ayudar a que un proveedor o una casilla deduplique,
pero no aporta ninguna garantía exactly-once. El diseño prefiere recuperarse de un worker perdido
haciendo visible el posible duplicado en el historial de intentos.

## Alternativas rechazadas

- Campos de destinatario/token en claro en RabbitMQ o PostgreSQL: expone el bearer y datos personales más allá
  del proceso que los necesita.
- Dejar que Notifications valide sesiones o el estado del reset token: cruza la frontera de propiedad de Users
  y no puede reemplazar el consumo autoritativo del token.
- Dejar que Users renderice el email completo: acopla la lógica de identidad a la presentación de notificaciones y a la
  configuración del link del cliente.
- Mantener una transacción de base de datos abierta durante SMTP: consume recursos escasos de la base de datos y extiende
  los locks a lo largo de una llamada de red poco confiable.
- Usar el reintento del listener de RabbitMQ para SMTP: pierde los momentos programados que sobreviven a reinicios y acopla la entrega del broker a
  un efecto secundario que ya está representado como trabajo duradero en PostgreSQL.
- Tratar toda excepción SMTP como transitoria: puede repetir trabajo permanentemente inválido y oculta si
  la aceptación del mensaje ya pudo haber ocurrido.
- No recuperar nunca los leases expirados: evita duplicados pero puede perder un email para siempre después de que un worker
  se cae.
- Poner el bearer token en un query string: aumenta la exposición en los logs comunes de servidores y de analítica
  en comparación con un fragmento manejado por el cliente.

## Recorrido del código

- [`RecoveryEmailConsumer`](../../src/main/kotlin/org/discordia/notifications/messaging/RecoveryEmailConsumer.kt)
  valida la frontera del evento no confiable y mapea el trabajo permanente a un rechazo del broker.
- [`RecoveryEmailService`](../../src/main/kotlin/org/discordia/notifications/application/RecoveryEmailService.kt)
  muestra la secuencia de negocio y la regla de backoff de cinco intentos que tiene en cuenta el vencimiento.
- [`PostgresRecoveryEmailStore`](../../src/main/kotlin/org/discordia/notifications/persistence/PostgresRecoveryEmailStore.kt)
  hace explícitas cada transacción, el lease autoritativo, la toma con `SKIP LOCKED` y la transición del
  intento abandonado.
- [`AesGcmRecoveryEnvelopeOpener`](../../src/main/kotlin/org/discordia/notifications/integration/AesGcmRecoveryEnvelopeOpener.kt)
  implementa el contrato de cifrado/AAD entre lenguajes.
- [`SmtpRecoveryEmailSender`](../../src/main/kotlin/org/discordia/notifications/integration/SmtpRecoveryEmailSender.kt)
  es dueño del mensaje SMTP en texto plano, de la identidad estable y de la clasificación estructurada de fallas.
- [`RecoveryEmailRetryWorker`](../../src/main/kotlin/org/discordia/notifications/messaging/RecoveryEmailRetryWorker.kt)
  procesa el trabajo de reintentos acotado y gestionado por la base de datos, independientemente de la reentrega del broker.
- [`RecoveryEmailWorkflowIntegrationTests`](../../src/test/kotlin/org/discordia/notifications/RecoveryEmailWorkflowIntegrationTests.kt)
  prueba la composición real de RabbitMQ, PostgreSQL, AES-GCM y SMTP.

## Consecuencias

- No se requiere ninguna migración de esquema. Angus Mail ya era el proveedor de runtime de Spring Boot y
  ahora es una dependencia explícita de compilación porque la clasificación lee sus códigos de respuesta SMTP estructurados.
- La configuración de runtime y el contrato del productor de DIS-147 son cambios coordinados.
- El material de entrega en texto plano no se persiste, pero el texto cifrado tiene que seguir disponible hasta que un job
  pase a terminal o hasta que la política de reintentos posterior ya no lo necesite.
- La habilitación local de punta a punta sigue a cargo de DIS-114.
