> Traducción al español de [`README.md`](README.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# discordia-infra

Entorno local de Docker Compose para Discordia.

Producción se describe por separado: la [guía de deploy](docs/deployment-es.md)
cubre el flujo de release, el orden de migraciones, los nombres de variables por servicio, los health
checks, el rollback y el APK de Android; [`render.yaml`](render.yaml) es el Render
Blueprint de los siete servicios deployados, y
el [ADR 0011](docs/adr/0011-cloud-deployment-es.md) registra la elección de plataforma. El
Blueprint documenta el entorno y no se aplicó al workspace de Render
existente.

## Requisitos

- Docker con Compose y Buildx (exportación local de artefactos de BuildKit)
- Bash, Python 3, OpenSSL, Git y `flock` para el wrapper de arranque
- `jq` para el script de aserción del contrato de Compose
- Los repositorios de Users, Servers, Communications, Notifications, Gateway y Web
  clonados junto a este repositorio

Si usás WSL, habilitá la integración de Docker Desktop para la distribución y usá su
CLI de Docker para Linux, así las rutas de bind de los repositorios se resuelven correctamente. Consultá la
[infraestructura de persistencia](docs/persistence/infrastructure.md).

## Configuración

Para un checkout local nuevo, ejecutá esto desde WSL en `discordia-infra`:

```bash
bash scripts/local-up.sh
```

Para tener gráficos de uso locales reales y embeds firmados de Backoffice sin una cuenta de Datadog,
ejecutá `bash scripts/local-up.sh --datadog-local`. Esto agrega el perfil de Compose opcional
`datadog-local` y un emulador accesible solo por loopback en el puerto 18007.
Ejecutá Backoffice con su servidor de desarrollo de Vite; los builds de producción rechazan las URLs
de embed locales. El wrapper genera una credencial privada descartable y conserva la
configuración real de Datadog. Una invocación posterior sin el flag detiene el emulador
y restaura la configuración normal del proveedor. Consultá la
[configuración local de Datadog](docs/observability/datadog.md#local-development-emulator).

Este único comando crea un `.env` ignorado con credenciales locales aleatorias y distintas,
incluidas claves de cifrado dedicadas para recuperación y TOTP, genera los archivos de claves de Users y
MongoDB que falten, crea los volúmenes persistentes que falten, construye todas las imágenes, espera
a las migraciones y a que los servicios estén sanos, e inicia Web en
`http://localhost:18008`. Mailpit está en `http://127.0.0.1:8025`. Conserva el
`.env`, las claves y los volúmenes existentes. También construye un APK de Android independiente para testing
en `.local/android/discordia-local.apk`, usando la URL de Gateway con la IPv4 actual de la PC. El primer
build de Android descarga su toolchain en contenedores; los builds posteriores usan las caches de Docker.
Usá el wrapper en las ejecuciones siguientes para reconstruir el stack y el APK con listeners estables y el endpoint actual del teléfono.
Un `docker compose up -d --build --wait` directo usa las últimas URLs públicas preparadas
y no construye Android. Docker Compose no puede generar valores de interpolación aleatorios ni
archivos de claves del host antes de cargar su configuración; por eso la primera ejecución usa
el wrapper.

Web está disponible en `http://localhost:18008` y llama a Gateway en
`http://localhost:18006` para mantener las cookies de refresh del navegador en el mismo sitio.
El APK independiente llama directamente a la IPv4 física actual de la PC en el puerto `18006`;
las URLs de imágenes nuevas usan esa misma IPv4 en el puerto `18009`. Gateway, Web e imágenes escuchan
en `0.0.0.0`, así Docker nunca se enlaza a una dirección específica de DHCP. Las APIs de diagnóstico
y los puertos de datos siguen en loopback.

Conectá el teléfono a la red de la PC e instalá el APK generado. No hace falta el reenvío
por USB/ADB. Reconstruí y reinstalá después de que cambie la dirección IPv4 de la PC.
WSL lee la dirección del adaptador físico de Windows en lugar de su dirección virtual.
`LOCAL_LAN_ENABLED`, `LOCAL_LAN_INTERFACE` y `LOCAL_LAN_IP_OVERRIDE` están retiradas;
los listeners de LAN generados existentes se reemplazan automáticamente. Permití los puertos
de cliente en el firewall del host si bloquea al teléfono.

Al arrancar se listan las URLs actuales y la ruta absoluta del APK en el host. Copialo a tu
teléfono y abrilo sin Metro. Instalá el APK nuevo después de cambios en el código fuente o
en los puertos. Está firmado para testing local, permite HTTP local y no contiene
credenciales de firma de producción. No se agrega ninguna ruta de descarga del APK. Definí la ruta opcional
`GOOGLE_SERVICES_JSON` en `.env` para incluir la configuración de Firebase para Android y
habilitar push; se pasa únicamente como secreto de BuildKit.
Consultá [Testing en localhost y Android](docs/local-infrastructure.md#localhost-and-android-testing)
para migración, rollback, selección de fuentes y aceptación en un teléfono físico.

### Conflicto de motores de Docker

En Windows, usá la integración de WSL de Docker Desktop con el daemon nativo de Docker de WSL
detenido. Revisá `wsl docker info --format '{{.Name}}'` desde PowerShell:
`docker-desktop` es el motor de Desktop, mientras que un nombre de máquina identifica el
daemon nativo. Los dos motores tienen contenedores y volúmenes separados. Si ambos motores están
activos, uno puede estar ocupando ya los puertos del stack mientras Compose apunta al otro,
lo que provoca `ports are not available`.

Para ejecutar un stack nuevo en Docker Desktop, detené y deshabilitá el daemon nativo y luego
reiniciá la integración de WSL de Desktop desde PowerShell:

```powershell
wsl -u root systemctl disable --now docker.service docker.socket
docker desktop restart
bash scripts/local-up.sh
```

Esto cambia de motor; los volúmenes existentes de Docker nativo no se transfieren. Para
conservar los datos, exportá esos volúmenes antes de iniciar un stack nuevo en Desktop. Si en
cambio querés recuperar el acceso a un stack nativo que ya está en ejecución, ejecutá:

```powershell
wsl -u root sh -c 'systemctl stop docker.service docker.socket && systemctl start docker.socket docker.service'
bash scripts/local-up.sh
```

Eso reinicia el daemon nativo y sus contenedores sin eliminar volúmenes. Para
una configuración nativa duradera, deshabilitá la integración de WSL de Docker Desktop para esta
distribución, así ambos motores no compiten por el socket de Docker de WSL.

El wrapper de la primera ejecución habilita la recuperación de contraseña local a través de Mailpit y las
rutas de snapshot de leídos/no leídos de Notifications. Deja
`NOTIFICATIONS_UNREAD_LIVE_ENABLED=false`: el publisher en vivo sigue siendo opcional hasta que
la migración del outbox de Notifications y revisiones compatibles de Notifications, Communications,
Web y Android estén listas. El camino en vivo envía invalidaciones de alcance;
los snapshots de Notifications siguen siendo la fuente autoritativa. Los archivos `.env` existentes conservan sus
switches de funcionalidades actuales. Consultá la [configuración de no leídos en vivo](docs/local-infrastructure.md#live-unread-notifications)
antes de habilitarlo. El wrapper también mapea los links de invitación a la app Web local.
Las subidas de avatares e íconos de servidor usan el origen de imágenes local en
`http://127.0.0.1:18009`; los archivos inmutables sobreviven a los reinicios de Compose en
`discordia-local_cdn_data`. La creación de íconos de servidor está disponible en el stack
local. Este origen simula la subida y la entrega de imágenes, no el cache en el edge ni
las transformaciones de imágenes.

Si en cambio querés gestionar credenciales y claves manualmente, seguí estos pasos:

```bash
cp .env.example .env
docker volume create discordia-local_users_postgres_data
docker volume create discordia-local_servers_postgres_data
docker volume create discordia-local_notifications_postgres_data
docker volume create discordia-local_communications_mongodb_data
docker volume create discordia-local_rabbitmq_data
docker volume create discordia-local_cdn_data
bash database-init/mongodb/prepare-keyfile.sh generate .secrets/mongodb/communications.key
bash scripts/prepare-users-auth-keypair.sh generate .secrets/auth/users
```

En un checkout ubicado en una unidad de Windows, WSL puede reportar modos permisivos para los archivos bajo
`.secrets`; por eso el script de la primera ejecución guarda la clave privada y el archivo de clave de MongoDB
bajo el home de Linux del usuario de WSL y escribe esas rutas absolutas en el
`.env` ignorado. Para la configuración manual en ese tipo de checkout, generá las claves en el
sistema de archivos de Linux y definí las tres variables de ruta correspondientes en `.env`.

Reemplazá todas las credenciales de ejemplo. Las credenciales de administrador solo inicializan la
base de datos, las credenciales de migración pertenecen a jobs de una sola ejecución, y los contenedores de API
reciben solo credenciales de runtime. No hagas commit de `.env`. Mantené estables el archivo de clave de MongoDB
y el par de claves de autenticación de Users entre reinicios normales. La clave RSA privada
se monta solo en Users; su mitad pública generada se conserva para la verificación
en Gateway. El Compose local copia el secreto privado de solo lectura a un archivo de runtime `0400`
propiedad de Users antes de iniciar la API como su usuario normal no root `app`;
Gateway recibe solo el archivo público. Configurá
`USERS_AUTH_REFRESH_COOKIE_ALLOWED_ORIGINS` como la
lista JSON exacta de orígenes de navegador autorizados a refrescar o revocar sesiones basadas en cookies. Mantené
`RABBITMQ_NODE_HOSTNAME` estable al reutilizar volúmenes de datos existentes.

La recuperación de contraseña sigue deshabilitada en un `.env` recién copiado. Para habilitar el camino
completo de email local, generá una clave de sobre dedicada:

```bash
python3 -c 'import secrets; print(secrets.token_urlsafe(32))'
```

Copiá ese valor de 43 caracteres en `RECOVERY_ENVELOPE_KEY` en el `.env` ignorado y luego
poné `USERS_RECOVERY_ENABLED`, `USERS_RECOVERY_PUBLISHER_ENABLED` y
`NOTIFICATIONS_RECOVERY_EMAIL_ENABLED` en `true`. Users y Notifications deben recibir
el mismo `RECOVERY_ENVELOPE_KEY_ID` y la misma clave. Esta clave AES protege los datos de entrega de
la recuperación y nunca debe reutilizarse como la clave de firma RSA de Users. El stack local reutiliza su
única credencial de desarrollo de RabbitMQ para ambos servicios; producción debería aprovisionar
identidades separadas de productor y consumidor con el mínimo privilegio.

La autenticación de dos factores TOTP usa una clave de cifrado distinta, exclusiva de Users. Generá
un valor dedicado de 32 bytes en Base64URL sin relleno:

```bash
python3 -c 'import base64,secrets; print(base64.urlsafe_b64encode(secrets.token_bytes(32)).decode().rstrip("="))'
```

Ponelo en `TOTP_ENVELOPE_KEY`, mantené un identificador estable en
`TOTP_ENVELOPE_KEY_ID` y habilitá `TWO_FACTOR_ENABLED` solo después de que estén deployadas la migración de Users
`0005_two_factor_authentication` y revisiones compatibles de Users/Gateway.
Los archivos `.env` nuevos producidos por `scripts/local-up.sh` generan y habilitan esta clave;
los archivos existentes se conservan. Nunca la copies en Gateway ni en un cliente. Consultá la
[guía de deploy de 2FA](docs/two-factor-deployment.md) para el rollout, la verificación y el
rollback no destructivo.

Los reportes de mensajes de moderación usan una decisión privada, solo de metadatos, de Servers a Communications.
`SERVERS_COMMUNICATIONS_BASE_URL` y su timeout se mapean solo a
Servers, que reutiliza la credencial de servicio interna existente; Web y Android
no reciben ninguno de los dos valores. Deployá el endpoint compatible de Communications antes de la
migración aditiva de reportes y el runtime de Servers. Consultá la
[guía de deploy de reportes de moderación](docs/moderation-reports-deployment.md).

Los puertos de la API de diagnóstico y de datos se enlazan a `127.0.0.1`; Gateway, Web e imágenes
se enlazan a `0.0.0.0` para el acceso directo desde el teléfono. Los contenedores usan nombres DNS de Compose
como `users-db:5432`; los procesos del host usan los puertos publicados que se listan abajo.

## Almacenamiento de imágenes

Compose provee un único origen de imágenes local para los avatares de Users y los íconos de Servers.
Cada servicio envía subidas autenticadas por la red privada de Compose.
Las lecturas públicas se limitan a nombres inmutables generados bajo `/avatars/` y
`/server-icons/`; la respuesta provee la URL que usan Web y Mobile. El
origen guarda ambos tipos de objeto en `discordia-local_cdn_data` y sirve el
content type de imagen correspondiente. No redimensiona imágenes, no provee un cache global en el
edge ni elimina objetos. El wrapper usa la IPv4 de la PC en las URLs de imágenes para que tanto el navegador como el
teléfono físico puedan cargar las subidas nuevas a través del puerto de imágenes publicado.

Para probar con Cloudinary, definí el grupo completo de credenciales de cada servicio en el
`.env` ignorado: `USERS_CLOUDINARY_CLOUD_NAME`,
`USERS_CLOUDINARY_API_KEY` y `USERS_CLOUDINARY_API_SECRET` para avatares;
`SERVERS_CLOUDINARY_CLOUD_NAME`, `SERVERS_CLOUDINARY_API_KEY` y
`SERVERS_CLOUDINARY_API_SECRET` para íconos de servidor. Usá una cuenta de desarrollo
dedicada. Compose pasa cada grupo solo al runtime que lo posee, nunca a Web,
Mobile, Gateway ni a los jobs de migración. Las credenciales completas tienen prioridad sobre el
origen local; un grupo parcial hace fallar el arranque de ese servicio. Dejar los grupos
vacíos selecciona el almacenamiento local. El Compose de test deja vacíos ambos grupos de Cloudinary
y usa su propio origen de imágenes temporal.

Compose le provee a Servers la configuración privada de subida y la URL pública del
origen local, y reutiliza la `INTERNAL_SERVICE_CREDENTIAL` existente para las
escrituras autenticadas. Para runtimes directos de Servers, definí
`CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY` y
`CLOUDINARY_API_SECRET` sin prefijo como un grupo completo, o configurá juntas las variables exclusivas del entorno local
`CDN_UPLOAD_URL`, `CDN_PUBLIC_URL` y `CDN_UPLOAD_CREDENTIAL`.
Servers rechaza la configuración de CDN local en producción. Consultá la
[guía de creación de Servers](../discordia-servers/README.md#server-creation-and-optional-icons)
para el contrato de la solicitud, los límites de subida y el comportamiento ante fallas del proveedor.

Después de cambiar credenciales, recreá la API dueña con su imagen revisada.
Las URLs de avatares e íconos existentes siguen en el proveedor que las creó; las subidas
nuevas usan el proveedor seleccionado. Los IDs únicos de solo creación evitan sobrescribir un
objeto existente. Una falla de la base de datos después de la subida puede dejar un
objeto sin referencias, y este origen local no tiene política de eliminación. Las credenciales de producción,
la retención del proveedor y la limpieza de assets deben gestionarse por separado.

## Mocks de pagos

Discordia les cobra a los usuarios argentinos a través de Mercado Pago en ARS y al resto de los usuarios a través de
PayPal en USD ([ADR 0015](docs/adr/0015-payment-providers-es.md)). Los servicios opcionales
`mercadopago-mock` y `paypal-mock` imitan los endpoints de checkout, suscripción y
webhook que necesitan esos flujos, con páginas locales para el comprador. Están detrás del
perfil `payments`, así que el stack normal no cambia:

```bash
docker compose --profile payments up -d --build --wait mercadopago-mock paypal-mock
```

Necesitan `MERCADOPAGO_MOCK_WEBHOOK_SECRET` y `PAYPAL_MOCK_CLIENT_SECRET`, que los archivos
`.env` nuevos de `scripts/local-up.sh` ya contienen. Ningún servicio está conectado a ellos
todavía. La [guía de pagos](docs/payments.md) cubre las cuentas de los proveedores, las variables
y contratos de los mocks, la verificación de webhooks y sus límites.

## Inicio

Compose ejecuta cada base de datos, job de bootstrap acotado y job de migración antes de su
API; Notifications además espera a RabbitMQ y Mailpit. Gateway espera a todos los
backends, y Web espera a Gateway. Iniciá el stack completo con:

```bash
docker compose up -d --build --wait
docker compose ps
```

Solo puede ejecutarse un job de migración de Communications a la vez. Después de cambiar una
imagen de migración, volvé a ejecutar los jobs de bootstrap y migración correspondientes antes de recrear
su API. Un job fallido bloquea esa API; el arranque nunca repara esquemas de forma implícita.
Gateway y Web también pueden reconstruirse por separado cuando haga falta:

```bash
docker compose up -d --build gateway web
```

| Componente | Dirección en el host | Dirección de la dependencia en el contenedor |
| --- | --- | --- |
| API de Users | `http://127.0.0.1:18000` | `users-db:5432` |
| API de Servers | `http://127.0.0.1:18002` | `servers-db:5432` |
| API de Communications | `http://127.0.0.1:18003` | `communications-db:27017` |
| API de Notifications | `http://127.0.0.1:18005` | `notifications-db:5432` |
| Gateway | `http://127.0.0.1:18006` | URLs de los servicios backend |
| Cliente web | `http://localhost:18008` | URL pública de Gateway |
| Origen de imágenes local | `http://127.0.0.1:18009` | `cdn:8000` |
| Mock de Mercado Pago (perfil `payments`) | `http://127.0.0.1:18011` | `mercadopago-mock:8000` |
| Mock de PayPal (perfil `payments`) | `http://127.0.0.1:18012` | `paypal-mock:8000` |

RabbitMQ se publica en `127.0.0.1:5672`. Mailpit acepta SMTP en
`127.0.0.1:1025` y expone su UI en `http://127.0.0.1:8025`.
El cliente móvil nativo se ejecuta fuera de Compose.

Con la recuperación habilitada, enviá las solicitudes directamente a Users en
`POST http://127.0.0.1:18000/api/v1/users/password-recovery-requests` e inspeccioná el
mensaje resultante en Mailpit. La ruta pública de Gateway y el rate limit en el edge específico de la
recuperación son trabajo aparte; los clientes de la aplicación no deben tratar esta URL de diagnóstico como el
contrato público final.

Profiles y Voice ya no son deployments. Sus volúmenes de Docker existentes no son
referenciados ni eliminados por esta configuración. El volumen anterior de Messaging
también queda intacto; Communications usa un volumen y una base de datos con nombre nuevo.

## Tests de integración

Las dependencias de test aisladas usan almacenamiento temporal:

```bash
cp .env.test.example .env.test
bash database-init/mongodb/prepare-keyfile.sh generate .secrets/mongodb/communications-test.key
bash scripts/prepare-users-auth-keypair.sh generate .secrets/auth/users-test
docker compose --env-file .env.test -f compose.test.yaml up -d --wait \
  users-db-test servers-db-test communications-db-test notifications-db-test \
  rabbitmq-test mailpit-test
for service in users servers communications notifications; do
  docker compose --env-file .env.test -f compose.test.yaml run --rm "$service-db-bootstrap-test" || exit 1
done
```

Reemplazá las credenciales de ejemplo de test y configurá cada repositorio dueño con
los puertos del host aislados y las identidades de test correspondientes antes de ejecutar las suites.
Las credenciales, bases de datos y claves de MongoDB de desarrollo y de test son independientes.

Ejecutá las suites desde sus repositorios:

```bash
(cd ../discordia-users && RUN_POSTGRES_INTEGRATION_TESTS=1 uv run pytest tests/integration)
(cd ../discordia-servers && RUN_POSTGRES_INTEGRATION_TESTS=1 uv run pytest tests/integration)
(cd ../discordia-communications && RUN_MONGODB_INTEGRATION_TESTS=1 uv run pytest tests/integration)
(cd ../discordia-notifications && ./gradlew test)
```

Verificá el límite de sesión completo con Users, PostgreSQL, Gateway y
upstreams HTTP/WebSocket reales:

```bash
bash scripts/assert-gateway-session-contract.sh .env.test.example compose.test.yaml
```

Esa aserción crea su propio par de claves y un proyecto de Compose temporal, verifica el login
hasta el logout/la revocación inmediatos y luego verifica la suspensión de cuentas por parte del staff a través de
Gateway. Demuestra que un header de staff provisto por el cliente no puede elevar a quien
llama sin ser staff, que una suspensión repetida es idempotente, y que se rechazan el login, el access
token anterior, la credencial de refresh y las solicitudes de perfil del usuario afectado. También verifica
el estado de Users, la versión de seguridad, la acción de auditoría de staff, la revocación de sesiones
y los conteos del outbox confirmados antes de eliminar el stack aislado.

Verificá la configuración de TOTP, el orden de migraciones, la persistencia cifrada ante reinicios de Users y
PostgreSQL, el comportamiento deshabilitado, los flujos de login de Gateway y la higiene de los logs:

```bash
bash scripts/assert-two-factor-deployment.sh \
  .env.test.example compose.test.yaml \
  ../discordia-users ../discordia-gateway
```

La aserción es dueña de un proyecto de Compose temporal, material de claves y un volumen de PostgreSQL, y
los elimina al salir. La [guía de deploy de 2FA](docs/two-factor-deployment.md)
documenta el orden sensible para producción y los límites del rollback.

Verificá el orden de deploy de los reportes de moderación, la validación exacta de mensajes, los duplicados
concurrentes, el aislamiento del proveedor, la persistencia ante reinicios, la revisión y la limpieza del servidor con
procesos reales de Gateway, Servers, Communications, PostgreSQL y MongoDB:

```bash
bash scripts/assert-moderation-reports-deployment.sh \
  .env.test.example compose.test.yaml \
  ../discordia-users ../discordia-gateway \
  ../discordia-servers ../discordia-communications
```

El runner crea un proyecto de Compose aleatorio y volúmenes de base de datos propios del proyecto, y luego
elimina solo esos recursos. Nunca reutiliza los datos normales de desarrollo. La
[guía de deploy](docs/moderation-reports-deployment.md) registra las revisiones
compatibles, el aislamiento de la configuración, el rollout y el rollback no destructivo.

Verificá la entrega persistida y autenticada a través de Kong y dos procesos de
Communications:

```bash
bash scripts/assert-multi-instance-channel-messaging.sh .env.test.example compose.test.yaml
```

La aserción usa claves y almacenamiento temporales de Users/MongoDB, demuestra que ambos procesos
poseen un binding de canal de RabbitMQ, verifica las escrituras durables y la entrega a ambos clientes,
y luego cubre la denegación de autorización, la recuperación de mensajes realmente perdidos, el rechazo de
handshakes nuevos, la revocación por suspensión del staff y el desalojo de sockets establecidos en ambas
instancias de Communications. Verifica el frame `forbidden` y el código de cierre `1008` para
cada socket establecido, además de la falla de readiness del broker. Consultá el
[recorrido de mensajería de canales](docs/channel-messaging-walkthrough.md)
y la [decisión de múltiples instancias](docs/adr/0005-local-multi-instance-channel-messaging-es.md).

Verificá las actualizaciones en vivo con payload a través de Kong, el servicio Servers real y dos
procesos de Communications:

```bash
bash scripts/assert-live-gateway.sh .env.test.example compose.test.yaml
```

La aserción inicia un proyecto de Compose descartable, verifica que cada
proceso de Communications tenga su propia cola en vivo exclusiva con un consumer,
y luego inicia sesión con dos cuentas a través de Gateway. Un rol creado por el owner del servidor
debe llegar a ambos sockets de sesión del owner como un
frame `gateway.dispatch.v1` igual a la respuesta HTTP, con la secuencia
anunciada en `gateway.ready.v1` más uno, mientras que un usuario con sesión iniciada que no es miembro no recibe
nada. Por último, exige que la fila del outbox en vivo esté publicada.

Verificá el camino completo y protegido de recuperación con credenciales y puertos efímeros:

```bash
bash scripts/assert-password-recovery-flow.sh .env.test.example compose.test.yaml
```

Esta aserción construye e inicia procesos reales de Users y Notifications, y luego demuestra
la entrega en Mailpit, la deduplicación de eventos duplicados, el reintento SMTP después de una interrupción y
la recuperación del outbox después de una interrupción de RabbitMQ. Es dueña de un proyecto de Compose temporal y
elimina los contenedores y volúmenes temporales de ese proyecto al salir.

Verificá la eliminación de canales con Servers real, dos procesos de Communications,
Notifications, PostgreSQL, MongoDB y RabbitMQ:

```bash
bash scripts/assert-channel-deletion-flow.sh .env.test.example compose.test.yaml
```

La aserción aislada verifica el permiso y la confirmación explícita, la barrera inmediata
del canal, ambas purgas de datos propios, la topología del broker, los dos receipts en el
tombstone retenido de Servers y la recuperación del outbox después de una interrupción del broker.
También ejecuta el adaptador HTTP real de Notifications contra Communications para confirmar una
secuencia confirmada (`200`), una secuencia faltante (`409`) y el rechazo después de la
barrera de eliminación. Usa un proyecto de Compose y almacenamiento temporales.
Consultá la [decisión de eventos de eliminación de Servers](../discordia-servers/docs/adr/0002-channel-deletion-events-es.md).

Verificá el camino aislado de no leídos en vivo con Users, Servers, Notifications,
Communications, Gateway, PostgreSQL y MongoDB reales, y el servicio RabbitMQ existente:

```bash
bash scripts/assert-live-unread-notifications.sh \
  .env.test.example compose.test.yaml \
  /absolute/path/to/discordia-runtime-manifest.json
```

El manifiesto fija el contexto de fuentes absoluto y el SHA de Git esperado para este worktree
de Infra y para cada una de sus seis entradas de servicios/clientes. La aserción construye a partir de
esos contextos, usa credenciales y almacenamiento privados de una sola ejecución, y elimina solo
su propio proyecto de Compose temporal. Su resultado JSON contiene casos de una lista permitida,
SHAs de las fuentes e IDs de imagen de los servicios; `platform_evidence` queda en `pending` porque
esta prueba no ejecuta un navegador ni un cliente Android. No copies sus archivos de estado
privados, archivos de entorno, salida cruda de los servicios, credenciales, headers ni
contenido de mensajes en la evidencia. Consultá el [recorrido de aceptación](docs/live-unread-walkthrough.md)
para la forma del manifiesto, las compuertas de Web/Android, el registro de evidencia y el rollback.

Verificá la creación opcional de íconos de servidor, el replay y la persistencia del almacenamiento a través de
Gateway con un proyecto de Compose temporal aislado:

```bash
bash scripts/assert-server-icon-flow.sh .env.test.example compose.test.yaml
```

La aserción está diseñada para usar contextos de servicio y almacenamiento temporales, crear
y hacer replay a través de Gateway, reiniciar el origen de imágenes local, verificar la URL de imagen
devuelta, y cubrir la falla del proveedor y las sesiones rechazadas. La prueba mantiene su
contexto de Compose dentro de Infra y usa formas de URL separadas para Users y Servers.
La Verificación 8 pasó los siete tests de la prueba de red, incluidos los nombres de red
distintos para proyectos temporales y el rechazo de redes externas. La prueba completa del
flujo de íconos alcanzó las aserciones aprobadas de creación, replay secuencial/concurrente,
reinicio del origen y lectura de imagen, falla del proveedor, lectura de recuperación y
rechazo de logout/sesión. Los canales del replay se normalizan por ID. El test de falla del
proveedor pausa el CDN para preservar el DNS, confirma que Servers devuelve 502 y
verifica que los conteos de filas de la base de datos no cambien; la lectura funciona después de que el
CDN se reanuda.

La Verificación 13 volvió a ejecutar ambos chequeos de configuración de Compose, el contrato de Compose,
todos los chequeos de sintaxis de shell, la compilación de Python y los siete tests de la prueba de red;
cada uno terminó con código 0. El runner aislado de Gateway usó los contextos de worktree modificados de Servers y del CDN
local y terminó con código 0 después de liberar la retención de aceptación de Android.
Pasaron todas las aserciones de creación/replay, reinicio/lectura del origen, falla/recuperación del proveedor y
rechazo de sesión. La aceptación nativa en Android también verificó conteos sin cambios
en siete tablas de base de datos durante la falla del proveedor y la recuperación exitosa.
Los contenedores del proyecto temporal se eliminaron y su volumen del CDN se conservó.
Esto reemplaza la limitación del resultado global interrumpido de la Verificación 8.
En esta pasada no cambió ninguna configuración ejecutable de Infra, variable de producción ni migración.

El workflow actual selecciona `feature/DIS-265` para el pull request de esa issue, la branch
de destino para los demás pull requests, y `dev` para el evento de push configurado. GitHub
Actions no se ejecutó para esta revisión.

Detené las dependencias de test con:

```bash
docker compose --env-file .env.test -f compose.test.yaml down
```

## Test de carga y estrés

Ejecutá el escenario de k6 para login con contraseña, historial de canales y entrega en tiempo real
entre las dos instancias de Communications, a través de Gateway, en su propio proyecto de
Compose temporal:

```bash
bash scripts/run-load-test.sh .env.test.example compose.test.yaml /tmp/discordia-load/smoke
```

El runner usa el contenedor oficial de k6, exporta el resumen de k6, las estadísticas de los contenedores
y los logs de los servicios al directorio indicado, y elimina su proyecto y sus
volúmenes al salir. Se ejecuta bajo demanda, no en CI. [Tests de carga y estrés](docs/load-testing-es.md)
lista la configuración y los perfiles y registra los resultados medidos, los
cuellos de botella encontrados y las acciones tomadas.

## Detención

```bash
docker compose down
```

Esto no elimina los volúmenes con nombre. Consultá [Infraestructura local](docs/local-infrastructure.md)
y [Roles de base de datos](docs/database-roles.md) para los límites operativos. El
[workflow de repositorios](docs/repository-workflow.md) define las reglas compartidas de branches, pull
requests y CI; los [estándares de ingeniería](docs/engineering-standards.md)
definen las barreras de arquitectura compartidas. [Arquitectura del sistema](docs/system-architecture-es.md)
registra la propiedad de los servicios y los límites de comunicación, y el
[C4 model](docs/c4-model-es.md) agrega los diagramas de contexto y de componentes. El
[contrato de notificaciones de no leídos en vivo](docs/contracts/unread-notifications-v1.md)
y su [registro de decisión](docs/adr/0006-live-unread-notifications-es.md) registran el
diseño elegido. El estado de la implementación y de la evidencia de runtime integrada se
sigue en el [recorrido de no leídos en vivo](docs/live-unread-walkthrough.md). Las demás
decisiones de arquitectura se registran bajo `docs/adr`, incluidos el
[traspaso de la clave de firma de Users en local](docs/adr/0003-local-users-signing-key-handoff-es.md) y el
[cableado local de la recuperación de contraseña](docs/adr/0004-local-password-recovery-wiring-es.md).
Los registros transversales son la
[tecnología de base de datos por servicio](docs/adr/0012-database-technology-per-service-es.md),
la [consistencia entre servicios](docs/adr/0013-cross-service-consistency-es.md) y
las [llamadas internas sincrónicas](docs/adr/0014-synchronous-internal-calls-es.md).
Las [plantillas de trabajo](docs/templates.md) proveen la
estructura mínima para las issues de Linear y las descripciones de pull requests.

El [índice de persistencia](docs/persistence-design.md) enlaza los modelos de los servicios,
las reglas de implementación y las restricciones de migración.

## Métricas globales de la plataforma

La página de Métricas de Backoffice, exclusiva para el staff, lee Users, Servers y Communications a través de
Gateway. [El contrato versionado](docs/contracts/global-metrics-v1.md) define períodos en UTC,
actividad distinta, conteos de envíos retenidos y la cobertura explícita del rollout.
La [configuración de Datadog](docs/observability/datadog.md) cubre los gauges diarios opcionales, el embed
seguro, las variables requeridas, dos migraciones y la verificación aislada de Gateway/navegador.
[Logs y trazas](docs/observability/logs-and-tracing.md) describe las líneas de log
JSON, el request id que las vincula entre servicios y la exportación opcional
de OpenTelemetry ([ADR 0010](docs/adr/0010-logs-correlation-and-tracing-es.md)).

## Crecimiento diario de miembros

Web y Android consumen el campo aditivo `total_members` de Servers a través de la ruta de métricas
existente de Gateway. El [contrato canónico de métricas](docs/contracts/server-metrics-v1.md#daily-total-membership)
registra la cobertura, la propiedad de las transacciones y el rollout coordinado. Ejecutá
`bash scripts/assert-server-metrics.sh WORKSPACE ENV_FILE` con las fuentes compatibles de
Servers de DIS-90 y de Communications de DIS-87 seleccionadas junto a este checkout de
Infra. La prueba cubre los totales actuales, la salida/reingreso y el replay de bans,
la denegación de acceso, los desconocidos históricos, la revocación y el acceso terminal al servidor.

Aplicá **una migración nueva de Servers**, `0013_member_growth`, después de drenar los
escritores anteriores de Servers. App e Infra no agregan migraciones ni variables de entorno.
Iniciá Servers compatible antes de habilitar los clientes nuevos. Conservá el esquema/historial
actualizado si hacés rollback de la presentación del gráfico.

## Rollout del backend de mensajes directos

Communications usa el directorio interno de destinatarios de Users a través de
`COMMUNICATIONS_USERS_BASE_URL` (por defecto `http://users:8000`, mapeada a
`USERS_BASE_URL`). Reutiliza `INTERNAL_SERVICE_CREDENTIAL` y el header interno
configurado. Deployá Users compatible antes de los envíos privados. Reconciliá el
rol de bootstrap de MongoDB y luego ejecutá **una migración nueva de Communications**,
`0009_direct_messages`, antes de reemplazar ambas instancias de Communications. No se agrega ninguna migración
de Users ni de Infra. El runtime recibe find/insert/update, sin privilegios de remove
ni de esquema, sobre `direct_conversations` y `direct_messages`.
El [contrato de mensajes directos](../discordia-communications/docs/direct-messages.md) es dueño de la recuperación,
el rollback y la verificación aislada. La UI del cliente y la aplicación de bloqueos son trabajo aparte.

El control de llamadas privadas agrega **una migración más de Communications**,
`0010_private_calls`. Reconciliá find/insert/update/listIndexes sobre `private_calls`
antes de reemplazar ambas instancias de Communications. Esto no agrega variables de entorno,
servicios ni migraciones de Infra. El [contrato de llamadas](../discordia-communications/docs/private-calls.md)
describe la separación entre estado y negociación y la aserción aislada con dos instancias.

## Estado declarado de la plataforma

El [contrato de estado](docs/contracts/platform-status-v1.md) describe los avisos del staff,
el polling autenticado y el rollback. Aplicá **una migración de Users**,
`0009_platform_incidents`; no se agregan variables de entorno.
Ejecutá `bash scripts/assert-platform-status.sh` para la prueba aislada de Gateway/sesión.

La [verificación del estado](docs/platform-status-verification.md) registra los chequeos locales
y los límites de aceptación restantes en dispositivos nativos y builds de contenedores.


## Almacenamiento de adjuntos de mensajes privados

Communications usa el namespace autenticado `/private/attachments/` del mismo
origen local para subir, leer y eliminar, incluidos PDF, con su propio límite de 10 MiB.
Las rutas públicas de avatares/íconos conservan su política existente. Ambos archivos de Compose mapean
`CDN_UPLOAD_URL=http://cdn:8000` y `CDN_UPLOAD_CREDENTIAL` usando la credencial de servicio
interna existente. Son valores del backend, nunca configuración de clientes.

Para Cloudinary usá el grupo completo `COMMUNICATIONS_CLOUDINARY_CLOUD_NAME`,
`COMMUNICATIONS_CLOUDINARY_API_KEY`, `COMMUNICATIONS_CLOUDINARY_API_SECRET`.
Compose los mapea solo dentro de Communications como valores `CLOUDINARY_*` sin prefijo.
Las credenciales completas tienen prioridad; los grupos parciales hacen fallar el arranque. Producción debe
omitir la configuración de CDN local y configurar Cloudinary para originales autenticados,
incluida la entrega de PDF crudos. Las URLs del proveedor siguen siendo privadas de Communications.

Reconciliá el rol de bootstrap de MongoDB antes de iniciar los nuevos escritores: el runtime necesita
find/insert/update/listIndexes sobre `message_attachments`. Detené las instancias anteriores de
Communications, aplicá **una migración de Communications**, `0014_message_attachments`, y
reemplazá ambas instancias juntas. Confirmá la readiness antes de habilitar las subidas desde los clientes;
la recuperación es solo hacia adelante una vez que la versión queda registrada. Infra/Gateway no agregan migraciones.
Un entorno que ya registró la migración preliminar `0013_message_attachments`
tiene un historial de migraciones distinto y necesita un plan de recuperación que preserve los datos antes de
este rollout. No elimines sus registros de migración ni los datos de adjuntos.
El [contrato de adjuntos](../discordia-communications/docs/message-attachments.md)
es dueño de la autorización, el ciclo de vida, la limpieza, los ejemplos y el comando de verificación aislado
`bash tests/integration/assert-attachments-flow.sh`.
