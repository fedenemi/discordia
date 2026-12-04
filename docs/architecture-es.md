> Traducción al español de [`architecture.md`](architecture.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# Arquitectura del Gateway

Kong es el único punto de entrada de red público a las APIs backend de Discordia. Los clientes
usan rutas estables bajo `/api/v1` más `/ws` para las conexiones en tiempo real. Kong
preserva esas rutas al hacer de proxy, de modo que cada backend es dueño de su contrato completo de
API pública.

El gateway es dueño del enrutamiento, la validación de tokens de sesión, el rate limiting, CORS,
los headers de seguridad y los IDs de solicitud. No implementa reglas de negocio, no consulta una
base de datos de negocio ni agrega respuestas de dominio.

```text
Mobile / web / backoffice
            |
            v
      Kong API Gateway
            |
     +------+------+----------------+
     |      |      |                |
     v      v      v                v
   Users  Servers  Communications  Notifications
    SQL     SQL       MongoDB          SQL
```

## Frontera de seguridad

La autenticación y la autorización son responsabilidades distintas.

- Kong valida la firma RS256 del access token, el `kid` configurado, el issuer,
  la audience, los timestamps, la vida máxima y la forma de los claims de identidad.
- Después de la verificación local, Kong llama a Users para obtener el estado actual de la cuenta y de la sesión
  en cada solicitud HTTP protegida y en cada handshake de WebSocket. Las decisiones exitosas
  no se cachean, así que el logout y la suspensión afectan a la siguiente operación.
- El backend dueño de un recurso autoriza la operación solicitada contra el
  estado actual del dominio.
- Kong quita el header `Authorization` del cliente y todos los headers de identidad
  reservados antes de hacer de proxy. Inyecta solo `X-Discordia-User-Id`,
  `X-Discordia-Session-Id`, `X-Discordia-Security-Version` y
  `X-Discordia-Is-Staff` a partir de la respuesta exacta de Users.
- Los handshakes de `/ws` del navegador ofrecen un subprotocolo fijo `discordia.auth.v1` más
  `discordia.jwt.<access-token>`. Kong rechaza las fuentes de credenciales ambiguas,
  quita el header de subprotocolo del cliente antes de hacer de proxy y devuelve solo el
  protocolo fijo después de un upgrade exitoso. Los handshakes Bearer nativos siguen
  soportados. Consultá el [ADR 0004](adr/0004-browser-websocket-authentication-es.md).
- Users es dueño de la política de cuentas y perfiles; Servers es dueño de la membresía, los roles y los
  permisos de canal; Communications aplica el acceso aprobado al admitir
  conexiones en tiempo real.

Las sesiones mal formadas, falsificadas, vencidas o rechazadas por Users reciben el mismo
`401 invalid_session` genérico. Una clave pública faltante, un servicio Users no disponible, un timeout
o una respuesta inválida de Users reciben `503 session_validation_unavailable`. Esto
mantiene indistinguibles las credenciales inválidas sin indicarles a los clientes que vuelvan a hacer login
durante una falla de infraestructura.

El anillo de claves públicas soporta claves superpuestas seleccionadas por `kid`. Solo Users
recibe la clave privada de firma. La rotación agrega la nueva clave pública, cambia
Users a la clave privada y el `kid` correspondientes, retiene la clave pública vieja durante la
vida del access token más la tolerancia de reloj, y luego la elimina.

Consultá el [ADR 0002](adr/0002-session-enforcement-es.md) para las alternativas y el
[recorrido de la sesión](session-authentication-walkthrough.md) para el camino completo de la
solicitud. La política de borde de la recuperación de contraseña está registrada en el
[ADR 0003](adr/0003-password-recovery-edge-policy-es.md).

## Rutas públicas de arranque

"Pública" significa que la ruta no requiere un access token. Users igual valida la
credencial o prueba de recuperación propia de la ruta, la forma de la solicitud, la política de origen y el estado
actual de la cuenta cuando corresponde.

| Método y ruta | Por qué es pública |
| --- | --- |
| `POST /api/v1/users` | Crea una cuenta y su sesión inicial antes de que el cliente pueda tener un access token |
| `POST /api/v1/users/sessions` | Intercambia email/contraseña por una sesión o un challenge 2FA; limitada a 10 intentos/minuto/IP, 8 KiB, y el Gateway nunca la reintenta |
| `POST /api/v1/users/sessions/two-factor` | Consume un challenge 2FA propiedad de Users con un código TOTP o de recuperación; limitada a 10 intentos/minuto/IP, 8 KiB, y el Gateway nunca la reintenta |
| `POST /api/v1/users/sessions/federated/google/challenges` | Crea un intento de login con Google de cinco minutos |
| `POST /api/v1/users/sessions/federated/google` | Users verifica la prueba de Google y la contraseña de primera vinculación, si se requiere |

| `POST /api/v1/users/sessions/pin` | Intercambia una credencial de dispositivo y un PIN por una sesión nativa; limitada a 10 intentos/minuto/IP, y el Gateway nunca la reintenta |
| `POST /api/v1/users/sessions/refresh` | Usa exactamente una fuente de credencial de refresh para rotar la credencial de sesión |
| `DELETE /api/v1/users/sessions/current` | Usa la credencial de refresh y sigue siendo idempotente incluso cuando falta o es inválida |
| `POST /api/v1/users/password-recovery-requests` | Acepta una solicitud de recuperación acotada sin revelar el estado de la cuenta; limitada a 5 solicitudes/minuto/IP |
| `POST /api/v1/users/password-resets` | Autentica el link de recuperación en Users y reemplaza la contraseña sin crear una sesión |
| `GET /livez`, `GET /readyz` | Sondas de orquestación del Gateway |

Todas las solicitudes `OPTIONS` saltean la autenticación de sesión para que el plugin de CORS pueda
responder los preflights del navegador. Las rutas públicas igual pasan por el reemplazo de headers
de confianza: pública significa que no se requiere un access JWT, no que los clientes puedan saltear el
Gateway ni proveer la identidad ellos mismos.

## Recuperación del resultado del registro

`POST /api/v1/users` tiene su propio servicio `users-registration`. Sus timeouts de conexión y
escritura siguen siendo de cinco segundos, su timeout de lectura es de quince segundos y su
cantidad de reintentos es cero. La ruta `POST` exacta conserva el límite existente de diez por minuto
por IP, el manejo de ruta pública y el contrato de solicitud/respuesta de Users.

El registro es una mutación. Si Users hace commit de la cuenta, el perfil y la sesión
inicial pero su `201` llega a Kong después del plazo de lectura, el Gateway devuelve `504`
sin saber si la transacción hizo commit. Kong no debe repetir esa solicitud:
un segundo registro haría que una falla de entrega pareciera un resultado de cuenta duplicada
o, en una implementación aguas abajo más débil, arriesgaría otra mutación.

```mermaid
sequenceDiagram
    participant Client
    participant Gateway
    participant Users

    Client->>Gateway: POST /api/v1/users
    Gateway->>Users: Forward registration once
    Users->>Users: Commit account, profile, and initial session
    Users-->>Gateway: 201 with initial session
    Gateway--xClient: 504 after the read deadline
    Client->>Gateway: POST /api/v1/users/sessions once
    Gateway->>Users: Authenticate the same credentials
    Users-->>Gateway: 201 with a new session
    Gateway-->>Client: Usable session
```

La recuperación a cargo del cliente es deliberadamente acotada. El cliente compartido entre Web y Mobile hace
un único login solo después del `504` exacto del registro, valida la sesión completa
usando la entrega por cookie o en el cuerpo de la respuesta que solicitó, y nunca envía otra
solicitud de registro. Un login de recuperación fallido o mal formado se convierte en
`registration_uncertain`; no activa una sesión local. Los otros resultados `5xx`
no disparan el login, mientras que `409 email_in_use` y los resultados `422` establecidos conservan
sus significados existentes.

Users guarda solo un hash de la credencial de refresh inicial, así que ni el Gateway ni un
cliente pueden reconstruir la sesión cuya respuesta se perdió. Una recuperación exitosa
crea una sesión de login normal distinta; la sesión inicial inaccesible sigue su
vida normal. No cambia ningún endpoint, payload ni código de status. El análisis duradero de
alternativas está en el [ADR 0005](adr/0005-registration-outcome-recovery-es.md).

## Frontera de enrutamiento

| Ruta pública | Dueño | Notas |
| --- | --- | --- |
| `/api/v1/users` | Users | Cuentas, autenticación, sesiones y recuperación; solo las rutas exactas de arranque son públicas |
| `/api/v1/profiles` | Users | Datos de perfil públicos y privados |
| `/api/v1/servers` | Servers | Servidores, membresía, canales, roles y permisos |
| `/api/v1/messages` | Communications | Operaciones de mensajería duraderas |
| `/api/v1/voice` | Communications | Coordinación de sesiones de voz |
| `/ws` | Communications | Eventos de mensajería y señalización WebRTC |
| `/api/v1/notifications` | Notifications | Estado y preferencias de notificaciones |

El tráfico de medios de WebRTC no pasa por Kong ni por Communications. Solo la señalización usa
la conexión WebSocket reenviada por el proxy.

La configuración declarativa local envía las solicitudes HTTP y los
handshakes de WebSocket de Communications a través de un upstream round-robin explícito con dos destinos.
Kong elige el proceso solo al abrir la conexión; no migra un
WebSocket ya establecido. Por lo tanto, Communications usa su frontera de fan-out de RabbitMQ
para copiar los eventos en vivo persistidos a los suscriptores conectados a cualquiera de los procesos, mientras
MongoDB sigue siendo la fuente duradera de recuperación.

## Rate limiting

Kong usa la política `local` con contadores en la memoria local del nodo. El límite
general sigue siendo de 120 solicitudes por minuto por IP de cliente y servicio backend. El registro
tiene un límite más estricto de 10 solicitudes por minuto por IP. El login con contraseña y la finalización del challenge 2FA
usan cada uno un servicio dedicado sin reintentos, un límite de borde de 10 por minuto/IP y
un tope de 8 KiB para el cuerpo. Users persiste de forma independiente los intentos de challenge 2FA y consume
el challenge y el factor junto con la creación final de la sesión. El login con PIN usa el mismo límite de borde
y el mismo tope de cuerpo; Users persiste de forma independiente las fallas por dispositivo y el tiempo de bloqueo.
Las solicitudes de recuperación
usan 5 solicitudes por minuto por IP más la regla aparte de Users de una emisión aceptada por minuto
por cuenta. No se agregó un limitador de borde por cuenta: Kong no tiene una identidad de cuenta
confiable antes de la verificación de credenciales, y parsear un email para usarlo como clave de rate limit
agregaría manejo de cuerpos sensibles en el borde. Los cuerpos de ambas solicitudes de recuperación tienen un tope
de 8 KiB antes de que Users aplique sus esquemas a nivel de campos.

"Por IP" significa la dirección de cliente que resuelve Kong, no siempre el peer TCP. Detrás de
Render el peer es un proxy de Render, así que el entrypoint confía ahí en los saltos de Render y
toma desde la derecha de `X-Forwarded-For` la primera dirección que ellos no agregaron; un
gateway sin un proxy delante ignora ese header. Sin esto, todos los clientes comparten
un único bucket. Consultá el [ADR 0008](adr/0008-client-address-behind-render-es.md).

Users agrega la mitad por cuenta de la limitación del login: cinco contraseñas incorrectas consecutivas
bloquean el login con contraseña de esa cuenta durante 15 minutos, sin importar desde qué direcciones
vinieron los intentos. El Gateway solo ve el `401` sin cambios de Users.

El despliegue local usa una única instancia del gateway. Los contadores se reinician cuando esa
instancia se reinicia y no se comparten entre réplicas. Revisá la coordinación
de contadores antes de escalar el gateway horizontalmente. Consultá la
[política local de rate limit](https://developer.konghq.com/plugins/rate-limiting/examples/rate-limit-with-local-policy/).

## Salud

`/livez` se corresponde con el estado del proceso de Kong. `/readyz` confirma que Kong cargó su
configuración declarativa y sus plugins. Deliberadamente no consulta cada
backend: la falla de un servicio no debe sacar de rotación APIs no relacionadas.

Las rutas de challenge/intercambio de Google comparten un límite local del nodo de 10/minuto/IP y un
tope de cuerpo de 16 KiB. Solo esas rutas POST exactas saltean la autenticación por access token.
Users igual verifica la prueba, el Origin del navegador y el estado de la cuenta; consultá el
[contrato de Google](../../discordia-users/docs/google-login.md).

## Estado declarado de la plataforma

`/api/v1/platform-status` enruta a Users a través del plugin existente de autenticación de sesión.
No es una ruta pública de arranque. Users es dueño de la autorización de staff, de los datos de incidentes
y de la agregación; el Gateway no agrega lógica de negocio de estado ni cache.

El [contrato compartido](../../discordia-infra/docs/contracts/platform-status-v1.md) registra el flujo, la semántica de reintentos,
la precedencia de estados y el despliegue coordinado. No se agregan variables de entorno.


### Adjuntos privados de mensajes

El prefijo específico `/api/v1/messages/attachments` selecciona
`communications-attachments`, antes que la mensajería general. Comparte el upstream local
existente de dos destinos, la autenticación, CORS y el reemplazo de identidad; las únicas
políticas de borde nuevas son un tope de 10 MiB por solicitud, timeouts de lectura/escritura de 60 segundos y cero
reintentos hacia el upstream. Una respuesta perdida se tiene que recuperar con el contrato de intentos de
Communications. El renderizado de producción reemplaza ambas URLs de servicio de Communications y elimina
todos los destinos exclusivos de Compose. Communications es dueño de la validación de contenido, la autorización,
las descargas reenviadas no cacheables y la limpieza duradera; consultá su
[contrato](../../discordia-communications/docs/message-attachments.md).
