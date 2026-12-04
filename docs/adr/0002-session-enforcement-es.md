> Traducción al español de [`0002-session-enforcement.md`](0002-session-enforcement.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0002: Exigir sesiones vigentes en el Gateway

- Estado: aceptada
- Fecha: 2026-09-14
- Issue: DIS-99

## Contexto

Users emite access tokens RS256 de vida corta y es dueño del estado mutable de cuentas/sesiones.
Una firma válida prueba que Users generó un token, pero no prueba que la
sesión no haya tenido después un logout, una revocación, un vencimiento, una suspensión o que no haya quedado
desactualizada por un cambio de versión de seguridad. Los clientes públicos además pueden falsificar headers HTTP,
y los servicios aguas abajo necesitan un contexto de identidad pequeño y consistente sin obtener
la capacidad de generar identidad.

El mismo borde tiene que admitir HTTP y un upgrade a WebSocket. El gateway es Kong 3.9 en
modo DB-less. El plugin JWT incluido en Kong valida consumers registrados en lugar de
este contrato de emisor/sesión propiedad de Users, y la funcionalidad de request-callout no
está disponible en esta versión open source. Por lo tanto, la política necesita un plugin
propio y enfocado.

## Decisión

Instalar el plugin de Kong `discordia-session-auth` como política global de la fase access.
Corre después del rate limiter por IP para que el tráfico abusivo consuma el mínimo
trabajo criptográfico/de base de datos posible.

Para cada solicitud HTTP protegida y cada handshake de WebSocket, el Gateway:

1. Quita `Authorization` y los cuatro headers de identidad reservados de Discordia de
   la representación de la solicitud hacia el upstream.
2. Exige un único Bearer JWT sintácticamente estricto de no más de 4096 bytes.
3. Acepta solo RS256 y un `kid` configurado; carga solo la clave pública correspondiente.
4. Verifica los strings exactos de issuer/audience, `sub`/`sid` como UUID canónicos, `sv` como entero
   positivo, `iat`/`nbf`/`exp` enteros, una vida máxima de 900 segundos y una
   tolerancia de reloj de 30 segundos.
5. Envía solo `{user_id, session_id, security_version}` a Users en
   `POST /internal/v1/session-validations` con un timeout de dos segundos.
6. Acepta solo una respuesta JSON acotada que contenga exactamente `user_id`,
   `session_id`, `security_version` y el booleano `is_staff`, con los tres valores de claims
   coincidiendo con el token verificado.
7. Inyecta esos cuatro valores confirmados como headers internos de la solicitud.

La validación exitosa deliberadamente no se cachea. Las claves públicas se cachean por
worker del Gateway porque el material de claves es inmutable para la configuración de ese worker;
la rotación cambia el anillo declarativo y reinicia/recarga los workers.

Las rutas públicas respecto del access token son registro, login, refresh, logout de la sesión
actual y salud. El preflight de CORS también está exento. La recuperación sigue
protegida por defecto hasta que existan sus rutas públicas exactas.

El registro pasó a ser público después de que Users implementó el contrato exacto de creación de cuenta
`POST /api/v1/users`. Users sigue siendo dueño de la validación del registro
y crea de forma atómica la sesión inicial; la excepción del Gateway solo
quita el requisito imposible de tener un access token previo.

`401 invalid_session` cubre todo rechazo de credencial o de estado actual.
`503 session_validation_unavailable` cubre el material de claves configurado faltante,
el transporte/timeouts/5xx de Users, las respuestas demasiado grandes o mal formadas y las
discrepancias de contrato. Ambas respuestas son no cacheables; solo la 401 lleva
`WWW-Authenticate: Bearer`.

El Gateway autentica un WebSocket en su upgrade HTTP. No puede inspeccionar los mensajes
futuros de la aplicación una vez que la conexión se convierte en un túnel de bytes. Communications
es dueño de la autorización de canales y del cierre de sockets conectados a través de eventos de revocación;
el Gateway no repite la autenticación HTTP en cada frame.

## Alternativas rechazadas

- **El plugin JWT incluido en Kong:** su modelo de consumer/credencial no hace
  la llamada a Users por la sesión actual ni exige este contrato exacto de claims/headers.
- **Confiar solo en el vencimiento del JWT:** un token con logout o suspendido seguiría siendo utilizable
  hasta quince minutos.
- **Cachear las decisiones exitosas de Users:** mejora la latencia/disponibilidad pero crea
  una ventana de revocación, lo que contradice la invalidación inmediata.
- **Enviar el token crudo a Users:** duplica el anillo de claves públicas y la frontera de
  firma en Users, mientras que el Gateway igual tiene que proteger cada ruta aguas abajo.
- **Devolver 401 cuando Users está caído:** les indica incorrectamente a los clientes que descarten un login
  válido durante una caída de infraestructura y oculta una falla operativa.
- **Poner roles y permisos en el token/headers:** son hechos de dominio mutables
  propiedad de los servicios de recursos. `is_staff` es contexto de identidad actual propiedad de Users,
  no autorización.
- **Limitación de login por cuenta en el Gateway:** no hay una clave de cuenta confiable
  antes del login, y las claves de email derivadas del cuerpo agregan parseo sensible y problemas de
  contadores distribuidos. La política actual de un solo nodo usa 10/minuto/IP más la
  concurrencia acotada de verificación de contraseñas de Users.

## Consecuencias

- La revocación inmediata cuesta una lectura sincrónica a la base de datos de Users por cada solicitud
  protegida o intento de conexión y hace que esas operaciones dependan de Users.
- Los servicios pueden confiar en los headers reservados solo cuando la política de red impide
  saltear el Gateway; siguen siendo dueños de la autorización.
- Las sesiones WebSocket pueden quedar desactualizadas después del upgrade hasta que llegue el
  cierre del socket provocado por la revocación. Communications ya implementa ese consumer asincrónico;
  consultá su [aplicación de la revocación](../../../discordia-communications/docs/architecture.md#access-loss-and-revocation-enforcement).
- El rate limiter local de un solo nodo se reinicia al reiniciar. Escalar horizontalmente el Gateway
  requiere contadores compartidos u otra política explícita.
- El deploy tiene que montar la clave pública de verificación en el Gateway. Solo Users puede
  recibir la clave privada de firma.

## Verificación

Tests Lua enfocados cubren las fallas de claims/firma, las respuestas acotadas de Users, la coincidencia
exacta de identidad, el enrutamiento público/protegido, la eliminación de headers y el mapeo 401/503.
El test de integración de Infra usa Users, PostgreSQL, Gateway y upstreams HTTP/WebSocket reales
para cubrir login, falsificación, vencimiento, issuer/audience/clave incorrectos, versión de seguridad
desactualizada, suspensión, logout, refresh/logout con cookie, limitación de login, indisponibilidad
de Users y rechazo del upgrade.
