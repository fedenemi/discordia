> Traducción al español de [`0009-resilience-of-synchronous-calls.md`](0009-resilience-of-synchronous-calls.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0009: Reintento y circuit breaker para las llamadas sincrónicas entre servicios

- Estado: propuesta; pasa a aceptada cuando se mergeen los pull requests de WP-15
- Fecha: 2026-12-04
- Paquete de trabajo: WP-15 de la auditoría de requisitos del 2026-12-03

## Contexto

La materia exige que las llamadas entre servicios manejen fallas transitorias y
recomienda reintentos con backoff exponencial y un circuit breaker contra fallas
en cascada, con la elección justificada en un ADR.

Antes de esta decisión, cada llamada sincrónica entre servicios de Discordia tenía un
timeout y fallaba de forma cerrada, y nada más. Por eso, una dependencia lenta o reiniciándose
se convertía directamente en fallas visibles para el usuario:

- Communications le pide una decisión a Servers o a Users antes de la mayoría de las operaciones en tiempo real y
  de mensajería (`discordia-communications/app/integrations/`).
- Notifications le pregunta a Servers y a Communications antes de marcar un canal como leído
  o de armar el snapshot de no leídos
  (`discordia-notifications/.../integration/ChannelReadHttpAdapters.kt`).
- Los servicios corren en una plataforma que detiene las instancias inactivas. La auditoría del 2026-12-03
  encontró que el snapshot de no leídos fallaba en producción con un timeout de lectura mientras una
  dependencia estaba arrancando.

Dos propiedades de estas llamadas dan forma a la decisión. Responden preguntas de
autorización, así que una dependencia no disponible debe seguir significando "denegado" o
"no disponible", nunca "permitido". Y cada llamador ya trabaja dentro de un límite (un
timeout de respuesta o un deadline de la solicitud) que un reintento no debe extender silenciosamente.

## Decisión

Proteger las lecturas sincrónicas idempotentes de Communications y Notifications con
**reintentos con backoff exponencial y jitter** y **un circuit breaker por
dependencia**, implementados como un módulo chico dentro de cada servicio.

| Regla | Communications | Notifications |
| --- | --- | --- |
| Módulo | `app/integrations/resilience.py` | `integration/ProviderResilience.kt` |
| Llamadas cubiertas | Siete endpoints de decisión de Servers, la lectura de palabras prohibidas de Servers, tres endpoints de decisión de Users | Decisión de acceso a canales de Servers, decisión de visibilidad paginada de Servers, validación de secuencia de Communications |
| Falla transitoria | Error de conexión, timeout, HTTP 502/503/504 | Error de I/O, timeout, HTTP 502/503/504 |
| Respuesta final, nunca se reintenta | Cualquier otra respuesta, incluidos todos los 4xx, 429 y 500 | Cualquier otra respuesta, incluidos todos los 4xx y 500 |
| Intentos (por defecto) | 3, `RESILIENCE_RETRY_MAX_ATTEMPTS` | 3, `CHANNEL_READ_RETRY_MAX_ATTEMPTS` |
| Backoff (por defecto) | El límite se duplica desde 0.1 s hasta como máximo 1 s; la espera se toma de la mitad superior del límite | El límite se duplica desde 100 ms hasta como máximo 1000 ms; la espera se toma de la mitad superior del límite |
| Límite de tiempo | Un presupuesto para toda la lectura, 4 s por defecto y nunca menor que el timeout propio de la dependencia; un deadline de un llamador externo igual cancela la lectura | Todos los intentos y esperas comparten el timeout de respuesta o el deadline de no leídos que el llamador ya tenía |
| El breaker se abre después de | 5 intentos transitorios consecutivos | 5 intentos transitorios consecutivos |
| El breaker queda abierto | 10 s, después un sondeo | 10 s, después una llamada de prueba |
| Alcance del breaker | Uno por dependencia (Servers, Users), por proceso | Uno por proveedor (Servers, Communications), por proceso |

Reglas comunes a ambos:

- **Solo se reintentan las lecturas.** Cada llamada cubierta se verificó contra el router
  dueño y no cambia ningún estado allí. Las escrituras a proveedores (almacenamiento de adjuntos, exportación
  de métricas, FCM, SMTP) se envían una sola vez o siguen sus propios calendarios almacenados.
- **El resultado no cambia.** Los reintentos agotados y un breaker abierto terminan en la
  rama de falla que cada adaptador ya tenía: Communications deniega o lanza
  su error de no disponibilidad existente, Notifications responde su `503`
  sanitizado existente. La política nunca otorga acceso y no agrega ningún estado, cuerpo ni header.
- **Cualquier respuesta cierra el breaker.** Un 4xx o un 500 prueba que la dependencia es
  alcanzable, así que reinicia el contador de fallas.
- **Los cambios de estado se loguean en Warn**, solo con el nombre de la dependencia.
- **Los umbrales son configuraciones validadas** con los valores por defecto de arriba; un valor
  inválido detiene el arranque.

## Alternativas descartadas

Esta comparación se escribió junto con la decisión, el 2026-12-04.

| Opción | Por qué no se eligió |
| --- | --- |
| Mantener los timeouts y solo fallar de forma cerrada | Es el comportamiento que la auditoría encontró fallando en producción, y no cumple el requisito. |
| Reintentar sin breaker | Durante una caída más larga, cada solicitud esperaría todos sus intentos, y las solicitudes en espera sumarían carga a una dependencia que está intentando arrancar. |
| Una biblioteca de resiliencia (Resilience4j en Notifications; un paquete de reintentos o de breaker en los servicios Python) | La política ocupa entre 250 y 290 líneas por servicio, y sus dos reglas inusuales son locales: Notifications debe encajar cada intento dentro de un deadline que el llamador ya tiene, y Communications debe exponer las fallas exactamente en la forma que sus adaptadores ya traducen a resultados de falla cerrada. Los [estándares de ingeniería](../engineering-standards.md) piden una dependencia nueva solo cuando el ownership, el costo operativo y el comportamiento ante fallas la justifican. Una biblioteca sigue siendo la opción a revisar si un tercer servicio necesita la misma política. |
| Reintentos o circuit breaking en el Gateway o en un service mesh | Kong está delante solo del tráfico de clientes; las llamadas entre servicios no pasan por él. Un mesh o sidecar no está disponible en la plataforma de deploy ([ADR 0011](0011-cloud-deployment-es.md)) y sería un componente operado nuevo. |
| Cachear la última decisión y servirla mientras la dependencia está caída | Otorgaría acceso a partir de datos de autorización desactualizados, lo que rompe la regla de falla cerrada que la materia y los contratos exigen para el acceso a canales. |
| Hacer que las llamadas sean asincrónicas | Elimina el modo de falla en lugar de manejarlo, pero la mayoría de estas llamadas necesitan la respuesta para completar la solicitud (el [ADR 0014](0014-synchronous-internal-calls-es.md) enumera cada una y las candidatas a volverse asincrónicas). Es un cambio más grande por llamada, no un sustituto de proteger las llamadas que siguen siendo sincrónicas. |

## Consecuencias

- Un corte breve (una instancia reiniciándose, un 503 de la plataforma) ya no hace fallar
  la solicitud del usuario.
- Durante una caída, las llamadas fallan de inmediato después de que se abre el breaker, en lugar de que cada una
  espere su timeout. La latencia en el peor caso de una lectura fallida en
  Communications sube de un timeout a como máximo el presupuesto de 4 s hasta que el
  breaker se abre.
- Después de que una dependencia se recupera, los llamadores pueden seguir fallando de forma cerrada durante
  hasta el intervalo de apertura (10 s por defecto).
- El estado del breaker está en memoria y es por proceso. Cada instancia detecta una caída
  y una recuperación por su cuenta, y un reinicio arranca cerrado. El estado no forma parte
  de `/readyz`.
- El breaker cuenta intentos, no lecturas lógicas: una lectura con tres intentos
  fallidos suma tres al contador.
- En Notifications, un reintento de la decisión de acceso o de la validación de secuencia
  solo puede seguir a una falla que llegó temprano, porque un timeout completo consume
  todo el límite compartido.

No cubierto por esta decisión:

- Servers llama a Communications una sola vez, para los metadatos de reportes de mensajes
  (`discordia-servers/app/integrations/communications.py`). Ese adaptador indica
  que nunca reintenta porque un reintento oculto extendería el deadline acotado de su
  comando. Se dejó como está.
- Los archivos de Compose no mapean las variables nuevas, así que los stacks locales corren con los
  valores por defecto.
- No se midió ningún comportamiento contra una dependencia real lenta o arrancando en el
  entorno deployado; la política se verifica con tests con un reloj
  controlable y con un sondeo local con sockets reales.
