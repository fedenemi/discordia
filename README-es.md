> Traducción al español de [`README.md`](README.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# discordia-gateway

Kong es el punto de entrada público HTTP y WebSocket de Discordia. El gateway
corre en modo DB-less y carga su política de enrutamiento completa desde
`config/kong.yaml`.

## Responsabilidades

- Enrutar las rutas públicas versionadas al servicio backend dueño.
- Preservar los upgrades a WebSocket para Communications.
- Aplicar CORS, IDs de correlación, headers de seguridad y rate limiting base.
- Validar la criptografía de los access tokens y consultarle a Users el estado actual de la sesión en
  cada solicitud HTTP protegida y en cada handshake de WebSocket.
- Quitar las credenciales públicas y los headers de identidad falsificados antes de reenviar solo
  el contexto de identidad confirmado por Users.

La autorización de negocio sigue en el backend dueño del recurso. Consultá
`docs/architecture.md` para ver la frontera con más detalle.

## Requisitos

- Docker con el plugin de Compose.
- El repositorio hermano `discordia-infra` para el entorno local completo.

## Validación

Construí la imagen fijada de Kong y parseá la configuración declarativa:

```bash
docker build --tag discordia-gateway:local .
docker run --rm --entrypoint kong discordia-gateway:local \
  config parse /etc/kong/kong.yaml
bash tests/run-unit.sh discordia-gateway:local
bash tests/assert-client-ip-contract.sh discordia-gateway:local

# Run from the DIS-264 Gateway worktree after the sibling Users worktree exists.
bash tests/assert-registration-recovery-contract.sh \
  ../../../discordia-infra/.env.test.example \
  ../../../discordia-infra/compose.test.yaml

cd ../discordia-infra
bash scripts/assert-gateway-session-contract.sh .env.test.example compose.test.yaml

cd ../discordia-gateway
bash tests/assert-password-recovery-contract.sh \
  ../discordia-infra/.env.test.example ../discordia-infra/compose.test.yaml

bash tests/assert-pin-authentication-contract.sh \
  ../discordia-infra/.env.test.example ../discordia-infra/compose.test.yaml

bash tests/assert-two-factor-authentication-contract.sh \
  ../discordia-infra/.env.test.example ../discordia-infra/compose.test.yaml

bash tests/assert-browser-websocket-contract.sh
```

Los comandos de integración crean material de claves aislado y bases de datos temporales,
ejercitan las imágenes reales de Users y del Gateway y eliminan sus stacks al terminar.
`assert-registration-recovery-contract.sh` construye los contextos de Gateway y Users
que se le pasan; el comando local usa por defecto sus worktrees de DIS-264. Prueba tanto una
respuesta de registro entregada antes del timeout dedicado como el camino de recuperación
cuando una respuesta commiteada llega demasiado tarde: un login posterior obtiene una sesión distinta
y utilizable sin repetir el registro. También verifica el resultado de duplicado preservado
y la ausencia de valores que contengan credenciales en los logs de los servicios. El CI del Gateway ejecuta
el mismo contrato con sus revisiones descargadas; ninguno de los dos resultados es evidencia de que un
deploy lo haya ejecutado.

## Configuración en Render

El contenedor renderiza la configuración de Kong al arrancar para que los nombres de host
de Compose local nunca se filtren a un deploy en Render. Definí `DISCORDIA_ENVIRONMENT=production`
y proveé `DISCORDIA_USERS_BASE_URL`, `DISCORDIA_SERVERS_BASE_URL`,
`DISCORDIA_COMMUNICATIONS_BASE_URL`, `DISCORDIA_NOTIFICATIONS_BASE_URL`,
`DISCORDIA_AUTH_PUBLIC_KEY_PATH`, `DISCORDIA_AUTH_KEY_ID`,
`DISCORDIA_BACKEND_SERVICE_CREDENTIAL` y la lista separada por comas
`DISCORDIA_CORS_ORIGINS`. Montá la clave de verificación de Users en la ruta de clave
pública configurada; la clave de firma tiene que seguir siendo exclusiva de Users. El proxy se enlaza
al `$PORT` de Render y mantiene disponibles `/livez` y `/readyz`.

La credencial de backend es un secreto solo de runtime compartido con Users, Servers,
Communications y Notifications. Kong siempre quita un header
`X-Discordia-Gateway-Authorization` enviado por el cliente antes de agregar el valor de confianza. El
contenedor preserva `DISCORDIA_BACKEND_SERVICE_CREDENTIAL` explícitamente en el
entorno de los workers de Nginx para que el plugin propio pueda leerla en tiempo de solicitud. Una
`DISCORDIA_COMMUNICATIONS_BASE_URL` remota también reemplaza por completo el upstream local de Compose
de dos instancias, lo que evita que nombres DNS exclusivos de Compose lleguen a un
deploy en Render.

Render llega al contenedor a través de sus propios proxies, así que el peer TCP nunca es el
cliente. Cuando `RENDER=true` (lo define Render), el entrypoint usa por defecto
`KONG_TRUSTED_IPS=127.0.0.1,10.0.0.0/8`, `KONG_REAL_IP_HEADER=X-Forwarded-For` y
`KONG_REAL_IP_RECURSIVE=on`, de modo que los rate limits por IP se basan en el cliente real en lugar de
poner a todos los usuarios en un mismo bucket. Definí cualquiera de las tres explícitamente para sobrescribirlo.
Después de deployar, confirmá que el primer campo de una solicitud pública en el log de acceso
sea la dirección pública del llamador. Si es la dirección de un edge de CDN, agregá los
rangos de ese proveedor a `KONG_TRUSTED_IPS`. Consultá el
[ADR 0008](docs/adr/0008-client-address-behind-render-es.md).

`DISCORDIA_USERS_BASE_URL` reemplaza todos los upstreams de Users, incluido el servicio
dedicado de registro. Por lo tanto, la política de timeout del registro no agrega ninguna variable
de entorno y no puede dejar ese servicio apuntando al hostname local de Compose en una
configuración de Render.

## Ejecución

Usá el proyecto central de Compose para que Kong pueda resolver los nombres de los servicios backend:

```bash
cd ../discordia-infra
docker compose build gateway
docker compose up -d gateway
```

El proxy está disponible en `http://127.0.0.1:18006`. Sus sondas de salud son:

- `http://127.0.0.1:18006/livez`
- `http://127.0.0.1:18006/readyz`

La Admin API está deshabilitada. El listener de estado es interno al contenedor.

Leé la [arquitectura del Gateway](docs/architecture-es.md), el [ADR 0002](docs/adr/0002-session-enforcement-es.md),
la [decisión sobre WebSocket en el navegador](docs/adr/0004-browser-websocket-authentication-es.md),
la [decisión de política de borde para PIN](docs/adr/0006-pin-authentication-edge-policy-es.md),
la [decisión de política de borde para TOTP](docs/adr/0007-two-factor-authentication-edge-policy-es.md)
y el [recorrido de la sesión](docs/session-authentication-walkthrough.md) antes de
cambiar la frontera de autenticación.

## Autenticación WebSocket en el navegador

El navegador no puede definir `Authorization` en un handshake de WebSocket. Después de obtener
el access token habitual de vida corta, Web abre la ruta `/ws` existente del Gateway:

```js
const socket = new WebSocket('wss://gateway.example.com/ws', [
  'discordia.auth.v1',
  `discordia.jwt.${accessToken}`,
]);
```

El Gateway acepta estos dos protocolos en este orden solo para `GET /ws`, valida
el JWT y la sesión actual en Users, quita el protocolo que lleva la credencial
antes de hacer de proxy y selecciona solo `discordia.auth.v1` en la respuesta `101`.
Los clientes nativos pueden seguir usando `Authorization: Bearer <access-token>`.
Proveé exactamente una fuente de credencial. No pongas tokens en URLs ni configures
proxies para loguear `Sec-WebSocket-Protocol`. Un handshake rechazado tiene status HTTP
401 o 503, pero la API WebSocket del navegador expone solo un evento de error/cierre;
usá el flujo de sesión HTTP existente para decidir si refrescar o reintentar.

## Recuperación de contraseña a través del Gateway

Los clientes usan la misma frontera del Gateway para las dos operaciones de recuperación:

```bash
curl --request POST http://127.0.0.1:18006/api/v1/users/password-recovery-requests \
  --header 'Content-Type: application/json' \
  --data '{"email":"learner@example.com"}'

curl --request POST http://127.0.0.1:18006/api/v1/users/password-resets \
  --header 'Content-Type: application/json' \
  --data '{"reset_id":"<reset-id>","token":"<recovery-token>","new_password":"<new-password>","new_password_confirmation":"<new-password>"}'
```

Ninguna de las dos rutas requiere un access token. El Gateway quita la identidad falsificada, aplica la
política de borde del [ADR 0003](docs/adr/0003-password-recovery-edge-policy-es.md) y
preserva el contrato de respuesta de Users.

## Autenticación con PIN de dispositivo a través del Gateway

Android configura un PIN de dispositivo mediante la ruta protegida
`POST /api/v1/users/me/pin-credentials`. Solo el login exacto
`POST /api/v1/users/sessions/pin` es público: las rutas vecinas y los otros métodos
siguen requiriendo un access token. El Gateway quita las credenciales y la identidad del cliente, inyecta
su credencial de backend de confianza, limita el login a 10 solicitudes por minuto por IP,
rechaza cuerpos de más de 8 KiB y nunca reintenta la solicitud al upstream que crea la
sesión. Users sigue siendo responsable de la validación del PIN y del bloqueo persistente del dispositivo.

## Autenticación de dos factores TOTP a través del Gateway

Las operaciones de enrolamiento, estado, confirmación y desactivación de TOTP bajo
`/api/v1/users/me/two-factor` siguen protegidas por los chequeos normales de access token y de
sesión actual. El login con contraseña sigue siendo público y ahora puede devolver el challenge `202`
no cacheable de Users sin crear una sesión. Solo la ruta exacta de finalización
`POST /api/v1/users/sessions/two-factor` es además pública;
las rutas vecinas y los otros métodos siguen requiriendo una sesión.

El login con contraseña y la finalización del challenge permiten cada uno 10 solicitudes por minuto por IP,
rechazan cuerpos de más de 8 KiB, quitan la identidad y las credenciales del cliente y usan un
servicio de Users sin reintentos. El Gateway nunca parsea contraseñas, challenges, códigos TOTP ni
códigos de recuperación. Users es dueño de su validación, de los límites persistentes de intentos, del consumo
de un solo uso y de la creación final de la sesión.

## Detención

```bash
cd ../discordia-infra
docker compose down
```

Este comando no elimina los volúmenes con nombre.

## Estado declarado de la plataforma

`/api/v1/platform-status` enruta a Users a través del plugin existente de autenticación de sesión.
No es una ruta pública de arranque. Users es dueño de la autorización de staff, de los datos de incidentes
y de la agregación; el Gateway no agrega lógica de negocio de estado ni cache.

El [contrato compartido](../discordia-infra/docs/contracts/platform-status-v1.md) registra el flujo, la semántica de reintentos,
la precedencia de estados y el despliegue coordinado. No se agregan variables de entorno.


## Adjuntos de mensajes

El prefijo autenticado `/api/v1/messages/attachments` tiene un tope de 10 MiB por solicitud,
plazos de subida/lectura de 60 segundos y ningún reintento automático. Usa el mismo upstream
round-robin local de Communications y la misma sustitución de URL de producción. No se requieren nuevas variables
ni migraciones del Gateway. Consultá el
[contrato de Communications](../discordia-communications/docs/message-attachments.md).
