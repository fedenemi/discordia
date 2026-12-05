> Traducción al español de [`0006-web-unread-indicators.md`](0006-web-unread-indicators.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0006: Indicadores de no leídos para toda la sesión

## Contexto

Web y Mobile muestran badges de no leídos para servidores y canales de texto, pero el estado de no leído
y el acceso por alcance pertenecen a Notifications. Los cambios en vivo llegan a los clientes por un
feed `/ws` de Gateway cuyas entregas pueden tener huecos, llegar duplicadas o detenerse
durante reconexiones, renovación de token, paso a segundo plano y caídas de la fuente, así que los valores de los badges
siempre tienen que poder recuperarse a partir de un snapshot autoritativo. El feed tiene que sobrevivir a los
cambios de ruta dentro de una sesión y retirarse por completo en el logout o el reemplazo de
la sesión. La cantidad de servidores, lecturas y frames que maneja una sesión también tiene que
mantenerse acotada.

## Decisión

Notifications sigue siendo autoritativo para el estado de no leído y el acceso por alcance. Web y
Mobile consumen su snapshot HTTP por servidor a través de Gateway; solo `hasUnread` y
los IDs de canales de texto visibles de un snapshot validado determinan los valores de los badges. El
cliente nunca infiere el estado de no leído a partir de la actividad de mensajes ni de contadores de transporte.

Un único `NotificationSessionProvider` compartido es dueño de los snapshots de no leídos y de un feed de
notificaciones `/ws` de Gateway separado para cada sesión autenticada. Está montado
por encima de la navegación de rutas de Web y Mobile, así que los cambios de lista/detalle/conversación no
reemplazan el feed ni descartan los alcances de servidor representados. El navegador usa el
handshake aprobado `discordia.auth.v1` más `discordia.jwt.<access-token>`; la app nativa
usa el access token actual en su header bearer. El logout y el reemplazo de
la sesión cierran las conexiones, cancelan las lecturas, limpian los snapshots cacheados y rechazan
los resultados tardíos. La renovación del token en la misma sesión admite una conexión de reemplazo y
la promueve solo después de que se cumplen su propia readiness, sus snapshots y las barreras de recuperación
requeridas.

El feed lleva controles versionados de invalidación y recuperación, no conteos de no leídos.
El dueño espera el `notification.ready.v1` correspondiente antes de iniciar una línea base.
Cada nueva invalidación con alcance marca como sucio su servidor y dispara una lectura HTTP
autoritativa. Un cambio que llega durante una lectura sigue sucio y recibe un único
seguimiento serializado. Las escrituras exitosas de marcado como leído basadas en visibilidad marcan como sucio su
servidor; marcar todo como leído lee todos los alcances representados después del éxito o del fallo. Las
reglas de visibilidad y de secuencia contigua de los ADRs 0008 y 0010 no cambian.

Un ACK de control de estado confirma la recepción de la secuencia de control más alta efectivamente
recibida; no confirma que las lecturas de snapshot hayan terminado. Un
control `notification.recovery_required.v1` le indica al cliente que reconcilie
los alcances seleccionados en `server_ids` o `all`. El motivo o la nueva secuencia del control
no piden por sí mismos otra resincronización. El cliente pide resincronización cuando sus
contadores de entrega o de checkpoint revelan un intervalo faltante. El silencio del heartbeat
inicia una recuperación acotada de snapshots sin resincronización. Si un control de recuperación
llega atravesando una secuencia de entrega realmente faltante, ese hueco observado igual
pide resincronización. Los controles duplicados o de secuencia menor reciben ACK de recepción sin
programar una nueva reconciliación. Los snapshots de recuperación usan el planificador de lecturas
acotado existente, y un checkpoint saludable nuevo tiene que cubrir el objetivo de recuperación
antes de que la recuperación ordinaria vuelva al estado saludable. Un control con alcance sigue
con alcance; `source_gap` por sí solo no lo amplía a servidores no relacionados.

Para una recuperación ordinaria sin un intervalo observado de fuente no saludable, la
secuencia es:

```mermaid
flowchart LR
  gap[Client observes a delivery or checkpoint gap] --> request[Client requests resync]
  request --> response[Server sends recovery control at a newer delivery sequence]
  response --> ack[Client ACKs receipt]
  ack --> reads[Client reads the control's selected snapshot scopes]
  reads --> covered[Snapshots cover the recovery target]
  checkpoint[Fresh healthy checkpoint covers target] --> complete[Both recovery conditions are satisfied]
  covered --> complete
  complete --> settled[Healthy idle; no unread GETs]
```

El protocolo no identifica la causa de un control `source_gap`. Un incidente de la fuente
se abre por evidencia observada de checkpoints no saludables, no solo por ese
motivo. Los checkpoints no saludables repetidos sobre el mismo objetivo no reinician su
pasada inicial. Una vez que la fuente informa que se puso al día, el control de recuperación
posterior para todos los alcances establece la barrera final de snapshots. Un heartbeat saludable no puede borrar
esa barrera pendiente ni una pasada de snapshots fallida; la sesión sigue degradada
hasta que los snapshots actuales cubren el objetivo final. Si el control para todos los alcances llegó
antes del checkpoint no saludable, su recepción y su cobertura de snapshots pueden satisfacer
la pasada inicial cuando ya cubren el objetivo de ese checkpoint.

## Consecuencias

Cada servidor tiene como máximo un GET de no leídos activo, con como máximo ocho lecturas en vuelo
para la sesión. Los GETs de snapshot hacen timeout a los cuatro segundos y aceptan como máximo
10.000 IDs de canal y 512 KiB. El feed soporta 500 servidores representados;
las páginas de comandos contienen como máximo 100 IDs y los frames de control tienen un tope de 8 KiB.
Las lecturas ordinarias de línea base y de invalidación tienen hasta tres reintentos a los 250 ms,
1 s y 4 s; las pasadas de recuperación hacen un solo intento por alcance. Las respuestas de comandos usan
un plazo de cuatro segundos con tres reintentos con esas mismas demoras. La reconexión hace backoff
a los 250 ms, 1 s, 4 s y después no más seguido que una vez cada 30 s.

Los heartbeats saludables en reposo no provocan GETs de no leídos. Un hueco de heartbeat de cuatro segundos,
un hueco de entrega, un checkpoint faltante o una época de publisher posterior inicia o se suma a una
recuperación acotada según el hueco observado. Un control de recuperación reconcilia sus
alcances seleccionados sin provocar un eco de resincronización. Durante un intervalo real de fuente
no saludable, las barreras de snapshot inicial y final se mantienen separadas de los ACKs
de recepción. Los snapshots de recuperación fallidos quedan desactualizados hasta una nueva señal de
readiness/recuperación, el paso a primer plano, la navegación o un reintento explícito; la recuperación no agrega un
loop de GETs disparado por timer. Una denegación confirmada o una autorización incierta del proveedor
oculta el badge afectado.

Mobile suspende el feed mientras está en segundo plano y establece una nueva suscripción
y una nueva línea base de snapshots al pasar a primer plano. Las conexiones candidatas por token mantienen aislados sus
contadores de recepción, snapshots y cobertura de recuperación hasta la promoción;
las lecturas tardías se rechazan mediante los fences de la sesión actual, de la encarnación del alcance y del
intento dueño.

El path y los campos del snapshot HTTP no cambian. La implementación no agrega
variables de entorno ni migraciones a App. La decisión del protocolo entre servicios
sigue estando en el
[contrato de no leídos de DIS-272](../../../discordia-infra/docs/contracts/unread-notifications-v1.md) canónico.
Los tests automatizados de App cubren el parseo en el cliente, la planificación y el comportamiento del ciclo
de vida de la sesión y de la plataforma; no prueban la entrega integrada entre servicios. El reporte de ejecución
dirigido de Web y Android de DIS-274 debería identificar el navegador o
dispositivo probado y el build/fuente de App usado. Esa compuerta no completa la aceptación
restante de DIS-273 de plataforma integrada, voz o latencia del padre.

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro; la decisión
de arriba no cambia._ Las opciones **registradas** ya están rechazadas en este ADR o en un documento
enlazado. Las opciones **comparables** quedan descartadas por las restricciones citadas; el repositorio
no registra que se hayan evaluado cuando se tomó la decisión.

- **Registrada — inferir el estado de no leído a partir de la actividad de mensajes o de contadores de transporte.**
  Notifications es autoritativo para el estado de no leído y el acceso por alcance; solo un snapshot
  validado determina los valores de los badges.
- **Registrada — llevar conteos de no leídos en el feed.** El feed lleva controles versionados
  de invalidación y recuperación; los valores vienen del snapshot HTTP existente,
  cuyo path y campos no cambian.
- **Registrada — un loop de GETs de no leídos disparado por timer.** La recuperación no agrega ninguno, y los heartbeats
  saludables en reposo no provocan GETs de no leídos; las lecturas siguen a las invalidaciones, las señales de readiness y
  de recuperación, el paso a primer plano, la navegación o un reintento explícito.
- **Registrada — un feed por pantalla.** El provider está montado por encima de la navegación de rutas para
  que los cambios de lista, detalle y conversación no reemplacen el feed ni descarten los
  alcances de servidor representados.
- **Registrada — tratar un ACK de control de estado como una reconciliación completada.** El ACK
  confirma solo la recepción; la cobertura de snapshots y un checkpoint saludable nuevo son condiciones
  separadas.
- **Comparable — multiplexar los controles de no leídos en el socket del chat.** La decisión usa
  un feed de notificaciones separado.
  El [ADR 0013](0013-voice-presence-navigation-es.md) registra que multiplexar todas las funcionalidades
  en un solo socket requeriría cambiar los ciclos de vida existentes del chat, las llamadas y los no leídos.
