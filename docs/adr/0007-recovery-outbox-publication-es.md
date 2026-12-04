> Traducción al español de [`0007-recovery-outbox-publication.md`](0007-recovery-outbox-publication.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0007: Publicación del outbox de recuperación de contraseña

- Estado: aceptada
- Fecha: 2026-09-17
- Issue: DIS-147
- Relacionados: DIS-20, DIS-112, DIS-113, DIS-114, DIS-115
- Extiende: [ADR 0004](0004-password-recovery-request-acceptance-es.md)

## Contexto

El ADR 0004 hace que Users haga commit del hash del token de restablecimiento y del trabajo de email protegido en una única
transacción de PostgreSQL. El problema restante es entregar ese trabajo durable a
Notifications sin perderlo cuando RabbitMQ o cualquiera de los servicios no está disponible.

Publicar directamente desde el request HTTP acoplaría la disponibilidad de la recuperación al
broker y aun así dejaría una ventana de caída después del commit en la base de datos. Users debe publicar
más tarde desde su outbox. Notifications es dueño de la entrega SMTP y deduplica los ID de evento
estables; el reemplazo de la contraseña y la invalidación de sesiones siguen en DIS-113.

```mermaid
flowchart LR
    A[Recovery request] --> B[(Users outbox)]
    B --> C[Publisher worker]
    C --> D[RabbitMQ]
    D --> E[Notifications]
    E --> F[SMTP provider]
```

## Decisión

### Worker y responsabilidades

Cuando `RECOVERY_PUBLISHER_ENABLED` es true, el proceso de Users ejecuta un único worker en segundo plano
acotado. La aceptación de solicitudes y la publicación tienen interruptores separados para que desactivar nuevas
solicitudes no deje varado el trabajo ya aceptado. Este worker maneja solo
`users.password_recovery_requested.v1`; no es un framework genérico de eventos.

Users es dueño del outbox y de la publicación en el broker. RabbitMQ solo guarda y enruta el evento.
Notifications lo consume y es dueño de la composición del email, SMTP y la entrega final.

### Reclamo y garantía de entrega

El worker reclama una fila vencida con `FOR UPDATE SKIP LOCKED`, la publica con un timeout
estricto y luego registra el éxito, el reintento o la falla terminal en la misma transacción. El
bloqueo abarca una llamada de red acotada porque el esquema existente no tiene campos de lease;
esto evita que una solicitud de reemplazo borre los bytes protegidos durante la publicación.

La publicación es **al menos una vez**. Una caída después de que RabbitMQ confirma pero antes de que PostgreSQL
haga commit puede publicar la misma fila otra vez. Los ID estables de evento/restablecimiento y el texto cifrado inmutable
hacen que ese duplicado sea seguro para que Notifications lo deduplique; no se pretende
una entrega exactamente una vez.

### Broker y payload protegido

El adaptador envía JSON persistente al exchange de tipo topic durable `discordia.events` con
el tipo de evento como routing key. Se requieren las confirmaciones del publisher y el enrutamiento obligatorio: un
timeout, un nack, una ruta faltante o una falla de conexión no cuentan como éxito.

El worker reconstruye el evento de DIS-115 a partir del estado guardado y reutiliza el mismo ID de evento,
nonce, texto cifrado e ID de clave en cada intento. Nunca descifra el sobre AES-GCM
ni maneja el destinatario/token en texto plano. Un estado guardado inválido falla de forma terminal sin
registrar el payload en logs.

### Reintento, vencimiento y borrado

Los intentos con el broker usan demoras de 1s, 2s, 4s, 8s, 16s, 30s y luego 60s. El reintento continúa solo
mientras otro intento pueda ocurrir antes del vencimiento del restablecimiento; el vencimiento es el límite natural de intentos.
La hora de PostgreSQL decide qué trabajo está vencido para procesar y cuál expiró.

Las filas confirmadas, expiradas e inválidas borran `encrypted_payload` y `encryption_key_id`.
Las fallas transitorias los conservan solo para el siguiente reintento. La falta de disponibilidad del broker no
hace fallar la readiness de Users porque PostgreSQL sigue siendo dueño del trabajo aceptado; una configuración de broker
habilitada pero inválida sí hace fallar el arranque.

DIS-114 es dueño de las credenciales deployadas, los bindings de colas, la habilitación del consumer y la integración
completa de Users con Notifications. Cambiar de proveedor SMTP sigue siendo algo interno de
Notifications y no cambia este contrato del productor.

## Alternativas rechazadas

- **Enviar SMTP desde Users:** mezcla la autoridad de identidad con el comportamiento de email/proveedor.
- **Llamar a Notifications de forma sincrónica:** acopla el request a otro servicio y no
  elimina la ventana de caída.
- **Publicar sin el worker de outbox:** puede perder trabajo de recuperación confirmado.
- **Marcar el éxito antes de la confirmación del broker:** convierte una falla del broker en una pérdida silenciosa.
- **Usar una cola en memoria:** pierde trabajo al reiniciar y no puede coordinar instancias.
- **Volver a cifrar en los reintentos:** permite que un mismo ID de evento estable represente contenido protegido distinto.
- **Hacer fallar la readiness ante una caída de RabbitMQ:** bloquea el trabajo de autenticación/sesiones no relacionado.

## Consecuencias

- La entrega es al menos una vez y requiere deduplicación en el consumer.
- Una solicitud de reemplazo puede esperar una llamada acotada al broker que mantiene la fila predecesora.
- No se necesita migración; los campos existentes del outbox y el índice de pendientes son suficientes.
- `aio-pika` y la configuración opcional de RabbitMQ/publisher pasan a ser aspectos de ejecución.
- Los contratos públicos de HTTP, access token, refresh token y sesión no cambian.
