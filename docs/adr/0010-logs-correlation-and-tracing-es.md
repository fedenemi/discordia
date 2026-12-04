> Traducción al español de [`0010-logs-correlation-and-tracing.md`](0010-logs-correlation-and-tracing.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0010: Logs estructurados, correlación de solicitudes y trazas

- Estado: aceptada
- Fecha: 2026-12-04
- Paquete de trabajo: WP-11 de la auditoría de requisitos del 2026-12-03

## Contexto

La materia exige logs estructurados con un nivel configurable (Error, Warn, Info,
Debug), y una herramienta de APM que trace una solicitud a través de los servicios.

Antes de esta decisión, los cuatro servicios de backend logueaban texto libre en cuatro formatos,
ninguno tenía una configuración de nivel, y nada vinculaba una línea de un servicio con la solicitud
que la causó en otro. La única telemetría era la exportación opcional a Datadog de
gauges de negocio ([datadog.md](../observability/datadog.md)), que no lleva
datos de las solicitudes.

Tres hechos restringen la elección:

- Kong ya define `X-Request-ID` en cada solicitud que pasa por el proxy.
- Varios consumers validan un envelope de evento de exactamente cuatro miembros (`id`, `type`,
  `occurred_at`, `payload`), así que un campo nuevo en el envelope es un cambio incompatible.
- No existe ninguna cuenta de backend de trazas, y el owner del proyecto no eligió una.

## Decisión

Los cuatro servicios siguen un único contrato, descripto para operadores en
[logs y trazas](../observability/logs-and-tracing.md).

1. **Los logs son un objeto JSON por línea en stdout**, con los mismos nombres de miembros
   en todos los servicios, y una configuración `LOG_LEVEL` validada (por defecto `INFO`).
   Los logs del framework y de acceso usan el mismo formateador. No se loguean datos personales, credenciales
   ni cuerpos de mensajes; sí se loguean identificadores y resultados.
2. **El request id es la clave de correlación.** Cada servicio lee `X-Request-ID`,
   genera uno cuando falta o está mal formado, lo asocia a cada línea de log de
   la solicitud, lo devuelve en la respuesta y lo reenvía en las llamadas a otros
   servicios de Discordia. Un WebSocket conserva el id de su handshake.
3. **Los eventos llevan el id como la propiedad AMQP `correlation_id`**, no en el
   envelope. Los consumers lo asocian cuando está presente.
4. **Las trazas usan OpenTelemetry con OTLP sobre HTTP y están apagadas por defecto.** Un
   servicio arranca un exportador solo cuando `OTEL_EXPORTER_OTLP_ENDPOINT` está definida;
   si no, no hace ninguna llamada de red. Solo se usan los nombres de variables estándar `OTEL_*`.
   Cuando hay un span activo, su `trace_id` y su `span_id` se agregan
   a la línea de log.
5. **Cada servicio lo cablea con su propio stack**: el SDK de OpenTelemetry y los
   paquetes de instrumentación en los servicios Python, Micrometer Tracing con puente
   a OpenTelemetry en Notifications. No hay una biblioteca compartida.

## Alternativas descartadas

Esta comparación se escribió junto con la decisión, el 2026-12-04.

| Opción | Por qué no se eligió |
| --- | --- |
| Datadog APM (agente y `ddtrace`) | Los servicios ya exportan gauges a Datadog, pero las trazas necesitan un agente al lado de cada instancia o una ingesta sin agente con una API key en cada servicio, y atan el código a un proveedor antes de que el owner haya elegido un backend. Datadog acepta OTLP, así que esta decisión no lo descarta. |
| New Relic u otro agente de un proveedor | La misma atadura a un proveedor, sin ninguna integración existente sobre la cual construir. |
| Un collector y un backend autoalojados (Jaeger, Tempo) en el deploy | Un componente operado nuevo en una plataforma elegida justamente por no tener ninguno ([ADR 0011](0011-cloud-deployment-es.md)). El stack local igual puede apuntar `OTEL_EXPORTER_OTLP_ENDPOINT` a uno. |
| W3C `traceparent` solo, como clave de correlación | Existe solo mientras las trazas están encendidas. El request id funciona con las trazas apagadas y ya lo define el Gateway. |
| Un campo `request_id` en el envelope del evento | Rompe a todos los consumers que validan el envelope y necesitaría una migración de eventos versionada. |
| Una biblioteca de logging compartida para los tres servicios Python | Hoy los servicios no comparten ningún paquete, y el formateador tiene unas cien líneas. Un paquete compartido agregaría un proceso de release y de versionado para eso. |
| Mantener los logs de texto y parsearlos aguas abajo | Las reglas de parseo serían por servicio y por framework, y la configuración de nivel seguiría faltando. |

## Consecuencias

- Una solicitud se puede seguir a través de los servicios con un único id, sin backend de trazas.
- Los logs cambian de formato. Cualquier cosa que parseaba las líneas de texto anteriores debe leer
  JSON en su lugar.
- Con las trazas apagadas, los servicios se comportan como antes, salvo por el formato de log y
  el header de respuesta `X-Request-ID`.
- El contrato se mantiene por convención en cuatro bases de código. Un nombre de miembro nuevo debe
  agregarse en cada una.

No cubierto por esta decisión:

- No se elige ni se configura ningún backend de trazas. Hasta que el owner defina las variables `OTEL_*`
  en el deploy, el requisito de APM se cumple solo en el código.
- Los eventos publicados desde un outbox después de que terminó la solicitud no llevan el
  request id cuando guardarlo requeriría una migración de esquema.
- Kong, los dashboards y las alertas no cambian. Los archivos de Compose no mapean las
  variables nuevas, así que los stacks locales corren con los valores por defecto.
