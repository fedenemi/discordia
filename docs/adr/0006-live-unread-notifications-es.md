> Traducción al español de [`0006-live-unread-notifications.md`](0006-live-unread-notifications.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0006: Entrega en vivo de notificaciones de no leídos

- Estado: aceptada; el modelo de entrega fue reemplazado en parte por el [ADR 0008](0008-payload-dispatch-live-updates-es.md). El ownership de Notifications se mantiene. La entrega solo por invalidación descripta acá sigue vigente hasta que se publique DIS-391.
- Fecha: 2026-10-01
- Issue: DIS-272

## Contexto

Notifications es dueño del estado de no leídos y de un snapshot HTTP autoritativo con alcance de servidor. Esa respuesta no tiene cursor. Communications ya es dueño de los WebSockets autenticados y del fan-out entre procesos detrás del Gateway, mientras que Servers es dueño del acceso actual a los canales. Un evento transitorio por sí solo no puede reparar un cambio commiteado que se perdió la publicación ni un frame que un cliente abierto no procesó. Un segundo transporte push duplicaría el trabajo de autenticación y del ciclo de vida de recuperación en Web y Android.

## Decisión

Usar Notifications → RabbitMQ → Communications → la ruta `/ws` existente del Gateway → Web y Android. Mantener a Notifications como autoridad. Notifications emite solo invalidaciones versionadas; los clientes vuelven a pedir el snapshot existente. Communications verifica el acceso actual en Servers para cada canal afectado y usa solo la identidad de usuario/sesión en la que confía el Gateway. El Gateway sigue siendo un límite de ruteo y de aplicación de sesiones.

Notifications escribe un registro de publicación que se coalesce y contiene solo metadatos, de forma atómica con cada transacción que afecta los no leídos. Un único publisher activo reintenta hasta que RabbitMQ confirma la revisión actual del alcance y emite un checkpoint de origen cada dos segundos solo después de verificar el trabajo pendiente. Communications vincula una cola exclusiva por proceso; una cola compartida en competencia enviaría un evento a un solo proceso, aunque cualquiera de los procesos puede ser dueño del socket afectado. Las confirmaciones de receipt por socket, los checkpoints de origen, las colas acotadas y la recuperación por snapshot detectan entregas faltantes. Si un checkpoint de origen pasa a falso, los clientes ejecutan una reconciliación inicial acotada; el primer checkpoint posterior que indique que está al día dispara una reconciliación final de todos los alcances antes de que el feed pueda volver a estar sano. Esa barrera final cubre las revisiones envenenadas enviadas deliberadamente a dead letter y los commits que llegaron durante el primer barrido. El envelope exacto, los controles, los límites, el comportamiento ante fallas, la migración y el rollout son normativos en el [contrato v1](../contracts/unread-notifications-v1.md).

Communications maneja localmente su propio veneno de consumer de cinco intentos. Conserva solo los metadatos del evento, registra un control de recuperación con alcance para los destinatarios actualmente autorizados (o un control genérico de todos los alcances cuando el evento no se puede atribuir de forma segura), y hace ACK/descarta la entrega de la cola una vez que cada control está registrado o su socket está cerrado. No le pide a Notifications un checkpoint falso: esos checkpoints informan el estado del outbox del productor, así que una publicación confirmada por el broker puede seguir correctamente al día aun cuando un proceso no puede entregarla. El marcador acotado, el plazo de receipt por socket y el snapshot autoritativo recuperan el hueco de entrega local mientras ese proceso sigue consumiendo eventos posteriores.

## Alternativas consideradas

- **SSE junto al socket:** agrega una ruta en el Gateway, un camino de reconexión en el navegador, un transporte en Android y un ciclo de vida separado de autorización/recuperación, mientras duplica la entrega por socket existente.
- **Rutear a través del exchange general `discordia.events`:** acopla nuevos bindings de fan-out por proceso y permisos del broker a consumers de eventos de negocio no relacionados; el exchange dedicado reutiliza RabbitMQ mientras aísla el tráfico de control de no leídos.
- **Publicación transitoria después del commit:** una caída entre el commit y la publicación pierde para siempre la única señal, mientras que la respuesta del snapshot no tiene una revisión para detectar el hueco.
- **Replay durable de eventos hacia los clientes:** requiere un cursor público, semántica de retención y una API de snapshot aditiva; la invalidación más un checkpoint de origen acotado y un GET autoritativo resuelven el requisito real con menos superficie de protocolo.
- **Estado de no leídos calculado por Communications o entrega del cuerpo de los mensajes:** duplica la aritmética de Notifications o expone contenido y estado de lectura fuera de su dueño.
- **Una cola de Communications compartida en competencia:** balancea cada evento hacia un solo proceso, así que los sockets de los otros procesos se lo pierden.
- **Autorización o agregación en el Gateway:** el Gateway no puede inspeccionar los comandos de WebSockets establecidos y no es dueño de los permisos de canal ni del estado de no leídos.

## Consecuencias

- DIS-272 cambia solo documentación: no hay cambios en valores de entorno, migraciones, código de aplicación, deploy ni estado de issues.
- La implementación futura requiere una migración aditiva de Notifications. La funcionalidad en vivo tiene un gate opcional en Notifications, falso por defecto; los snapshots HTTP siguen disponibles cuando el gate está apagado.
- La operación local y en producción debe contemplar un publisher por base de datos de Notifications y una cola de Communications específica por cada proceso activo. Los clientes offline se recuperan con un snapshot nuevo en lugar de un replay.
- El objetivo sano del issue padre es como máximo cinco segundos desde el estado commiteado hasta el badge; DIS-273 debe medir los caminos completos de Web y Android. El contrato acota la detección de fallas y mantiene el feed visiblemente degradado hasta que se completa la barrera de recuperación final.
- Los límites del outbox y de las colas generan backpressure en lugar de commitear silenciosamente un cambio de no leídos sin una invalidación recuperable.

## Verificación

El manifiesto de fixtures del contrato de DIS-272 y las líneas de tiempo definen la superficie de revisión compartida. La migración/readiness real de la base de datos, el fan-out entre dos procesos, la interrupción del broker, la denegación de permisos, el ciclo de vida de Web, el primer plano/reconexión de Android y la evidencia de latencia son trabajo futuro de DIS-269/270/271/273. Este ADR no afirma que esos comportamientos estén implementados ni deployados.
