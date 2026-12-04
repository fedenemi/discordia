> Traducción al español de [`deployment.md`](deployment.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# Deploy en producción

Esta guía describe cómo llega Discordia a producción: qué corre dónde, qué
dispara un deploy, quién ejecuta las migraciones y en qué orden, qué variables necesita cada
servicio, cómo verificar el estado de salud, cómo hacer rollback y cómo obtener el
APK de Android. El [ADR 0011](adr/0011-cloud-deployment-es.md) registra por qué se eligió la
plataforma.

Las afirmaciones marcadas como *leído de Render* se leyeron a través de la API de Render el
2026-12-04. Esa API no devuelve variables de entorno, archivos secretos, rutas
estáticas ni dominios personalizados, y los demás proveedores no se inspeccionaron; consultá
[Configuraciones no verificadas](#configuraciones-no-verificadas).

## Entorno

| Deployable | Servicio de Render | Tipo | Repositorio y branch | Comando de inicio | Health check |
| --- | --- | --- | --- | --- | --- |
| Gateway | `discordia-gateway` | Web service Docker | `discordia-gateway`, `main` | Entrypoint de la imagen | `/readyz` |
| Users | `discordia-users` | Web service Docker | `discordia-users`, `main` | Comando de la imagen | `/readyz` |
| Servers | `discordia-servers` | Web service Docker | `discordia-servers`, `main` | Reemplazado: Uvicorn con `PGSSLMODE=require` | `/readyz` |
| Communications | `discordia-communications` | Web service Docker | `discordia-communications`, `main` | Comando de la imagen | `/readyz` |
| Notifications | `discordia-notifications` | Web service Docker | `discordia-notifications`, `main` | Entrypoint de la imagen | `/readyz` |
| Cliente web | `discordia-app` | Web service Docker, `apps/web/Dockerfile` | `discordia-app`, `main` | Comando de la imagen | `/` |
| Backoffice | `discordia-backoffice` | Sitio estático, `npm ci && npm run build`, publica `dist` | `discordia-backoffice`, `main` | Ninguno | Ninguno |

Todas las filas son *leído de Render*. Los seis web services usan el plan gratuito en la
región de Ohio con una instancia cada uno, y pertenecen a un proyecto en el workspace
`discordia`. `discordia-infra` en sí no se deploya.

El estado vive fuera de Render: una base de datos PostgreSQL para cada uno de Users, Servers y
Notifications, un replica set de MongoDB para Communications, un broker de RabbitMQ, un
proveedor SMTP, Cloudinary y Firebase Cloud Messaging. El ADR 0011 nombra los
proveedores y el fundamento de cada uno.

### Blueprint

[`render.yaml`](../render.yaml), en la raíz del repositorio, es un Render Blueprint
que describe los siete servicios con la configuración de arriba y los nombres de variables
de abajo. Documenta el entorno y puede recrear los servicios en un
workspace vacío. **No** se aplicó al workspace existente: esos
servicios se crearon a mano y no están vinculados a un Blueprint, así que editar el
archivo no cambia nada en producción.

Para recrear el entorno a partir de él:

1. Aprovisioná las bases de datos, el broker, la cuenta SMTP y los proyectos de Cloudinary y Firebase,
   con identidades separadas de administrador, migración y runtime por
   base de datos ([roles de base de datos](database-roles.md)).
2. Creá un Blueprint en Render a partir de este repositorio. Render pide cada
   valor `sync: false` una sola vez, al crearlo; las sincronizaciones posteriores ignoran esas entradas, así que
   los secretos nuevos se agregan en el dashboard.
3. Agregá los dos archivos de claves que un Blueprint no puede declarar: la clave privada RS256
   de Users en la ruta indicada en `AUTH_PRIVATE_KEY_PATH`, y su mitad
   pública para Gateway en `DISCORDIA_AUTH_PUBLIC_KEY_PATH`. La clave privada debe
   existir solo en Users.
4. Ejecutá todas las migraciones como se describe abajo y después deployá.

## Deploy continuo

```mermaid
flowchart LR
  work["Branch de trabajo"] -->|PR, CI| dev["dev"]
  dev -->|corte| release["release/*"]
  release -->|PR, CI| main["main"]
  main -->|CI del push pasa| render["Auto-deploy de Render<br/>seis servicios Docker"]
  main -. "deploy manual" .-> backoffice["Sitio estático de Backoffice"]
  tag["Release de GitHub en discordia-app"] --> apk["Workflow del APK de Android<br/>asset del release"]
```

- **Branch.** Todos los servicios se deployan desde `main`. Solo los pull requests de `release/*`
  se mergean en `main` ([workflow de repositorios](repository-workflow.md)), así que mergear
  un pull request de release es la acción de deploy para ese repositorio.
- **Disparador.** Los seis servicios Docker usan el disparador de auto-deploy "After CI
  Checks Pass" (*leído de Render*). El workflow de CI de cada uno de esos
  repositorios también se ejecuta en los pushes a `main`, así que el commit de merge del release se
  construye y se deploya solo después de que pasan sus propios checks.
- **Build.** Render construye el `Dockerfile` del repositorio en ese commit. Para el
  cliente web pasa las variables del servicio como argumentos de build de Docker, que
  es como los valores `VITE_*` se compilan dentro del bundle.
- **Promoción.** Render envía tráfico a la nueva instancia solo después de que la ruta del health
  check responde con un estado 2xx o 3xx. Si eso no ocurre dentro de
  15 minutos, Render cancela el deploy y la instancia anterior sigue sirviendo.
- **Backoffice.** Su auto-deploy está desactivado (*leído de Render*) y su CI no
  se ejecuta en los pushes a `main`. Después de que se mergea su release, deployá el commit de `main`
  desde el dashboard o la API de Render.
- **Cuando CI no reporta.** Si el check sobre el commit de `main` nunca pasa,
  Render no deploya. Validá el commit por los medios registrados para ese
  release y luego iniciá un deploy manual de ese commit exacto. Los deploys vigentes al
  2026-12-04 se iniciaron de esta forma para Users, Servers, Communications,
  Notifications y el cliente web.
- **Android.** Render no deploya el APK; consultá [APK de Android](#apk-de-android).

## Releases

La persona que promueve el release ejecuta estos pasos. Nada en Render ejecuta
migraciones: el plan gratuito no tiene comando pre-deploy, job de una sola ejecución ni shell, y
ningún comando de inicio las aplica.

1. **Verificá `dev`** y cortá `release/<RELEASE-ID>` en cada repositorio que
   cambia. Inspeccioná los heads de migración como lo exige el
   [workflow de repositorios](repository-workflow.md#integration-and-promotion).
2. **Configurá primero.** Agregá o cambiá las variables de entorno de producción y las
   identidades de base de datos que necesita el release. Un cambio que un build anterior
   rechaza debe esperar al paso 4.
3. **Migrá cada base de datos que tenga migraciones nuevas**, desde un checkout de la
   revisión del release en una estación de trabajo, con la identidad de migración de esa base de datos:

   | Servicio | Comando | Identidad y variables de conexión |
   | --- | --- | --- |
   | Users | `uv run alembic upgrade head` | `DATABASE_HOST`, `DATABASE_PORT`, `DATABASE_NAME`, `DATABASE_MIGRATION_USER`, `DATABASE_MIGRATION_PASSWORD`, `DATABASE_RUNTIME_ROLE` |
   | Servers | `uv run alembic upgrade head` | Mismos nombres, valores de Servers |
   | Notifications | `./gradlew bootRun --args='--spring.profiles.active=migration'` | Mismos nombres, valores de Notifications |
   | Communications | `uv run python -m app.db.migrations` | `MONGODB_HOST`, `MONGODB_PORT`, `MONGODB_NAME`, `MONGODB_AUTH_SOURCE`, `MONGODB_REPLICA_SET`, `MONGODB_TLS`, `MONGODB_MIGRATION_USER`, `MONGODB_MIGRATION_PASSWORD` |

   Exportá los valores en la shell solo para ese comando; nunca escribas credenciales de producción
   en un archivo dentro de un repositorio. Ejecutá un solo proceso de migración de Communications
   a la vez. Cuando un release agrega una colección, reconciliá el
   rol de runtime de Communications antes de migrar, como describe
   [roles de base de datos](database-roles.md).
4. **Mergeá los pull requests de release en `main` inmediatamente después**, en
   el orden indicado abajo, y seguí cada deploy hasta que llegue a `live`.
5. **Deployá Backoffice a mano** si tiene un release.
6. **Verificá** cada `/readyz`, iniciá sesión a través del cliente web y probá los
   flujos que cambia el release.
7. **Publicá un release de GitHub** en `discordia-app` cuando cambió el cliente de
   Android, así el APK se construye y se adjunta.

### Por qué la migración y el deploy son un solo paso

Users, Servers y Communications reportan readiness solo para el esquema exacto que su
build espera: Users y Servers comparan la única revisión de Alembic con
`EXPECTED_DATABASE_REVISION` en `app/core/health.py`, y Communications
compara todo el historial ordenado de migraciones. Por lo tanto:

- una vez que se aplica una migración, el build que sigue corriendo falla en `/readyz`,
  y Render deja de rutear hacia una instancia cuyo health check sigue fallando; y
- el build nuevo no puede quedar listo antes de que se aplique su migración.

Contá con que ese servicio no esté disponible desde la migración hasta que su nuevo deploy esté
`live`, y mantené esa ventana corta. Por el mismo motivo, no cambies una
variable de entorno de ese tipo de servicio entre la migración y el deploy: un
redeploy del build anterior nunca puede quedar sano. Notifications solo exige
que estén presentes las versiones de Flyway que conoce, así que un build anterior de Notifications
sigue listo después de una migración aditiva.

### Orden entre servicios

Cada servicio es dueño de su base de datos, así que el orden de las migraciones en sí no
importa. El orden de los deploys sigue los contratos que agrega un release:

1. **Dueños de colas antes que publishers.** Un servicio que consume un evento nuevo debe
   estar `live`, con su cola y su binding declarados, antes que el servicio que
   lo publica. Users falla al publicar cuando falta el exchange de eventos, y
   los READMEs de Users y de Servers exigen los consumers primero.
2. **Proveedores antes que quienes llaman.** Un servicio que agrega un endpoint `/internal/v1`
   se deploya antes que el servicio que lo llama, por ejemplo Communications antes que
   los reportes de moderación de Servers
   ([guía](moderation-reports-deployment.md)).
3. **Gateway antes que los clientes** cuando un release agrega una ruta pública
   ([guía de 2FA](two-factor-deployment.md)).
4. **Clientes al final.** El cliente web, Backoffice y el APK de Android se publican
   después de que estén listos todos los backends a los que llaman.
5. **Switches de funcionalidades después del código.** Habilitá un switch como
   `TWO_FACTOR_ENABLED`, `CHANNEL_READ_ENABLED` o `UNREAD_LIVE_ENABLED` solo
   después de que los servicios de ambos lados estén `live`.

Un release sin contratos nuevos entre servicios puede deployar sus backends en cualquier
orden. La guía o el README propio de una funcionalidad reemplaza este orden por defecto cuando indica
un orden distinto.

## Variables de entorno

Solo nombres; los valores viven en el dashboard de Render. El `.env.example` de cada servicio
documenta las variables opcionales de ajuste que se omiten acá. La misma lista está
en `render.yaml`.

| Servicio | Requeridas en producción | Grupos de funcionalidades y proveedores |
| --- | --- | --- |
| Gateway | `DISCORDIA_ENVIRONMENT`, `DISCORDIA_USERS_BASE_URL`, `DISCORDIA_SERVERS_BASE_URL`, `DISCORDIA_COMMUNICATIONS_BASE_URL`, `DISCORDIA_NOTIFICATIONS_BASE_URL`, `DISCORDIA_AUTH_PUBLIC_KEY_PATH`, `DISCORDIA_AUTH_KEY_ID`, `DISCORDIA_CORS_ORIGINS`, `DISCORDIA_BACKEND_SERVICE_CREDENTIAL` | Ninguno |
| Users | `DISCORDIA_ENVIRONMENT`, `DATABASE_HOST`, `DATABASE_PORT`, `DATABASE_NAME`, `DATABASE_USER`, `DATABASE_PASSWORD`, `GATEWAY_SERVICE_CREDENTIAL`, `INTERNAL_SERVICE_CREDENTIAL`, `AUTH_PRIVATE_KEY_PATH`, `AUTH_KEY_ID`, `AUTH_REFRESH_COOKIE_ALLOWED_ORIGINS` | Broker: `RABBITMQ_HOST`, `RABBITMQ_PORT`, `RABBITMQ_USER`, `RABBITMQ_PASSWORD`, `RABBITMQ_VIRTUAL_HOST`. Recuperación: `RECOVERY_ENABLED`, `RECOVERY_ENVELOPE_KEY_ID`, `RECOVERY_ENVELOPE_KEY`, `RECOVERY_PUBLISHER_ENABLED`. Sesiones: `SESSION_REVOCATION_PUBLISHER_ENABLED`. 2FA: `TWO_FACTOR_ENABLED`, `TWO_FACTOR_ENCRYPTION_KEY_ID`, `TWO_FACTOR_ENCRYPTION_KEY`. Google: `GOOGLE_CLIENT_ID`. Avatares: `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`. Métricas: `DATADOG_SITE`, `DATADOG_API_KEY`, `DATADOG_EMBED_BASE_URL`, `DATADOG_EMBED_CREDENTIAL` |
| Servers | `DISCORDIA_ENVIRONMENT`, `DATABASE_HOST`, `DATABASE_PORT`, `DATABASE_NAME`, `DATABASE_USER`, `DATABASE_PASSWORD`, `GATEWAY_SERVICE_CREDENTIAL`, `INTERNAL_SERVICE_CREDENTIAL` | Broker: los cinco nombres `RABBITMQ_*` de arriba. Reportes: `COMMUNICATIONS_BASE_URL`. Invitaciones: `INVITATIONS_LANDING_URL`. Íconos: los tres nombres `CLOUDINARY_*`. Métricas: `DATADOG_SITE`, `DATADOG_API_KEY` |
| Communications | `DISCORDIA_ENVIRONMENT`, `MONGODB_HOST`, `MONGODB_PORT`, `MONGODB_NAME`, `MONGODB_USER`, `MONGODB_PASSWORD`, `MONGODB_REPLICA_SET`, `RABBITMQ_HOST`, `RABBITMQ_USER`, `RABBITMQ_PASSWORD`, `SERVERS_BASE_URL`, `SERVERS_SERVICE_CREDENTIAL`, `USERS_BASE_URL`, `GATEWAY_SERVICE_CREDENTIAL`, `INTERNAL_SERVICE_CREDENTIAL` | Base de datos: `MONGODB_AUTH_SOURCE`, `MONGODB_TLS`. Broker: `RABBITMQ_PORT`, `RABBITMQ_VIRTUAL_HOST`, `RABBITMQ_TLS`. Adjuntos: los tres nombres `CLOUDINARY_*`. Métricas: `DATADOG_SITE`, `DATADOG_API_KEY` |
| Notifications | `SPRING_PROFILES_ACTIVE`, `DATABASE_HOST`, `DATABASE_PORT`, `DATABASE_NAME`, `DATABASE_USER`, `DATABASE_PASSWORD`, `RABBITMQ_HOST`, `RABBITMQ_PORT`, `RABBITMQ_USER`, `RABBITMQ_PASSWORD`, `SMTP_HOST`, `SMTP_PORT`, `GATEWAY_SERVICE_AUTH_CREDENTIAL`, `SERVERS_BASE_URL`, `COMMUNICATIONS_BASE_URL`, `RECOVERY_EMAIL_LINK_BASE_URL` | Broker: `RABBITMQ_VIRTUAL_HOST`, `SPRING_RABBITMQ_SSL_ENABLED`. Login SMTP: `SMTP_USERNAME`, `SMTP_PASSWORD`. No leídos: `CHANNEL_READ_ENABLED`, `CHANNEL_UNREAD_ENABLED`, `UNREAD_LIVE_ENABLED`, `CHANNEL_READ_SERVICE_CREDENTIAL`. Recuperación: `RECOVERY_EMAIL_ENABLED`, `RECOVERY_EMAIL_FROM`, `RECOVERY_ENVELOPE_KEY_ID`, `RECOVERY_ENVELOPE_KEY`. Push: `PUSH_NOTIFICATIONS_ENABLED`, `FCM_SERVICE_ACCOUNT_BASE64` |
| Cliente web | `VITE_API_BASE_URL` (en tiempo de build) | `VITE_GOOGLE_CLIENT_ID`, `VITE_ICE_SERVERS` (en tiempo de build) |
| Backoffice | `VITE_API_BASE_URL` (en tiempo de build) | Ninguno |

`DISCORDIA_ENVIRONMENT` es `production` para Gateway, Users, Servers y
Communications, y `SPRING_PROFILES_ACTIVE` es `production` para Notifications.
Esos switches eliminan las alternativas locales y hacen obligatorias las credenciales, por eso
son los únicos valores literales en `render.yaml`. Las configuraciones exclusivas del entorno local (`CDN_*`,
`*_ALLOWED_LAN_IPV4`, `DATADOG_LOCAL_EMULATOR_ENABLED`) deben quedar sin definir: los
servicios se niegan a arrancar con ellas en producción.

Valores que deben coincidir entre servicios:

| Significado | Variables |
| --- | --- |
| Credencial de Gateway hacia los backends | Gateway `DISCORDIA_BACKEND_SERVICE_CREDENTIAL`; Users, Servers y Communications `GATEWAY_SERVICE_CREDENTIAL`; Notifications `GATEWAY_SERVICE_AUTH_CREDENTIAL` |
| Credencial de servicio interna | Users, Servers y Communications `INTERNAL_SERVICE_CREDENTIAL`; Communications `SERVERS_SERVICE_CREDENTIAL`; Notifications `CHANNEL_READ_SERVICE_CREDENTIAL` |
| Identificador de la clave del access token | Users `AUTH_KEY_ID`; Gateway `DISCORDIA_AUTH_KEY_ID` |
| Clave de sobre de recuperación | Users y Notifications `RECOVERY_ENVELOPE_KEY_ID`, `RECOVERY_ENVELOPE_KEY` |
| Cliente OAuth de Google | Users `GOOGLE_CLIENT_ID`; cliente web `VITE_GOOGLE_CLIENT_ID` |
| Orígenes de navegador | Gateway `DISCORDIA_CORS_ORIGINS` y Users `AUTH_REFRESH_COOKIE_ALLOWED_ORIGINS` listan los orígenes exactos del cliente web y de Backoffice |
| Origen de Gateway | Cliente web y Backoffice `VITE_API_BASE_URL` (el valor de Backoffice termina en `/api`); la variable de repositorio `ANDROID_API_BASE_URL` en `discordia-app` |

La identidad de migración (`DATABASE_MIGRATION_*`, `DATABASE_RUNTIME_ROLE`,
`MONGODB_MIGRATION_*`) nunca se guarda en un servicio de Render.

## Estado de salud y readiness

| Servicio | Liveness | Readiness | La readiness requiere |
| --- | --- | --- | --- |
| Gateway | `/livez` | `/readyz` | Los endpoints de estado propios de Kong; no consulta a los backends |
| Users | `/livez` | `/readyz` | PostgreSQL, la revisión exacta de Alembic y las tablas requeridas |
| Servers | `/livez` | `/readyz` | PostgreSQL, la revisión exacta de Alembic y los objetos de esquema requeridos |
| Communications | `/livez` | `/readyz` | Un primario de MongoDB escribible con el historial exacto de migraciones y los índices requeridos, y RabbitMQ |
| Notifications | `/livez` | `/readyz` | Las versiones de Flyway y los índices que necesita, RabbitMQ, SMTP y cada listener de eventos |
| Cliente web | — | `/` | nginx sirviendo el bundle construido |

Las rutas de health siguen siendo públicas, mientras que las demás rutas de backend requieren la credencial de Gateway o la
credencial de servicio interna. El 2026-12-04 cada `/readyz` de arriba y la `/` del cliente
web respondieron `200` en los hosts deployados.

Un web service gratuito se apaga después de 15 minutos sin tráfico entrante, y
Render documenta alrededor de un minuto para volver a responder. El 2026-12-04 la primera solicitud
a un servicio de Notifications inactivo tardó más de 100 segundos. Una primera
respuesta lenta después de un período de inactividad es ese arranque en frío, no un deploy fallido; pedí
`/readyz` en cada servicio para despertarlos antes de una demostración o de una verificación de release.

## Rollback

Preferí avanzar con una corrección. Un rollback es seguro solo cuando ninguna migración separa los
dos builds.

- **Regresión en un cliente o sin estado.** En el dashboard de Render abrí el servicio,
  **Deploys**, y elegí **Rollback** sobre el último deploy bueno. Render reutiliza
  el artefacto de build y la configuración de ese deploy sin reconstruir, y un rollback
  desde el dashboard desactiva el auto-deploy del servicio. Después revertí el cambio mediante
  el flujo normal de branches, publicalo en un release y volvé a activar el auto-deploy en la
  configuración del servicio.
- **Regresión del backend después de una migración.** Users, Servers y Communications
  no pueden volver atrás cruzando una migración: el build anterior falla la readiness
  contra el esquema más nuevo. Corregí hacia adelante con un release nuevo. No hagas downgrade de una
  migración para que arranque un build anterior; varias migraciones rechazan un downgrade
  una vez que existen datos, y las guías de cada funcionalidad listan qué datos destruye un downgrade.
- **Regresión de una funcionalidad detrás de un switch.** Desactivá el switch en el servicio
  dueño y dejá el esquema, las claves y los datos en su lugar, como describen las guías de
  [2FA](two-factor-deployment.md#rollback) y de
  [reportes de moderación](moderation-reports-deployment.md#rollback).
- **Deploy fallido.** Render cancela un build que nunca queda listo
  después de 15 minutos y no necesita rollback, salvo que una migración ya haya dejado al
  build anterior sin readiness. En ese caso la solución es un build listo, no un rollback.
- **Android.** Un APK instalado no se puede retirar. Publicá un release corregido
  y pedí a los usuarios que instalen su APK, desinstalando antes el anterior si
  Android se niega a actualizarlo en el lugar.

Render no hace rollback de las bases de datos, el broker ni los objetos almacenados, y un
rollback no restaura las rutas ni los headers del sitio estático.

## APK de Android

El workflow `Android APK` de `discordia-app` construye el APK independiente con el
mismo builder en contenedores que usa `scripts/local-up.sh`, apuntado al origen HTTPS de
Gateway guardado en la variable `ANDROID_API_BASE_URL` de ese repositorio.

- **Desde un release.** Publicar un release de GitHub en `discordia-app` adjunta
  `discordia-android-<tag>.apk`, su `.sha256` y `build-info.json` al
  release. Descargá el APK desde la página del release.
- **Sin un release.** Ejecutá el workflow manualmente desde la pestaña Actions y
  descargá el artefacto `discordia-android-apk` de la ejecución.
- **Localmente.** `bash scripts/local-up.sh` sigue produciendo el APK de testing en LAN
  descrito en [infraestructura local](local-infrastructure.md#localhost-and-android-testing).

El APK publicado está firmado con la clave de debug del proyecto de Android generado,
así que solo se instala como APK por sideload, y no tiene configuración de Firebase, así que
las notificaciones push están desactivadas. El
[README de App](../../discordia-app/README.md#android-apk) lista las variables, los
límites y lo que necesitaría un build firmado para release.

## Configuraciones no verificadas

Estas no se pudieron leer mientras se escribía esta guía. El dueño de cada cuenta
debería confirmarlas y corregir `render.yaml` o esta guía donde difieran.

- **Variables de entorno de Render.** Qué nombres están realmente definidos en cada
  servicio, y que los switches de producción tengan los valores indicados arriba. Users
  no tiene reemplazo del comando de inicio, así que no se sabe si también fuerza TLS en PostgreSQL (como
  lo hace el comando de inicio de Servers).
- **Archivos secretos de Render.** Que la clave privada de Users y la clave pública de Gateway
  se entreguen como archivos secretos, y en qué rutas.
- **Rutas estáticas de Backoffice.** El sitio respondió `/login` con el shell de la
  aplicación el 2026-12-04, así que existe una alternativa, pero su regla no se puede leer. El
  rewrite en `render.yaml` es el convencional, no una copia.
- **Nombre del entorno del proyecto en Render, dominios personalizados, configuración de notificaciones y
  filtros de build.**
- **Por qué el auto-deploy de Backoffice está desactivado** y si eso es intencional.
- **Proveedores de bases de datos.** Plan, región, versiones de PostgreSQL y MongoDB, configuración de backup
  o de recuperación a un punto en el tiempo, y los nombres de las identidades de migración y de runtime
  que existen en cada base de datos deployada.
- **Broker.** Plan, y si cada servicio tiene su propia identidad con el mínimo privilegio.
  Users y Servers abren su conexión a RabbitMQ sin TLS: su
  configuración no tiene opción de TLS, a diferencia de Communications (`RABBITMQ_TLS`) y
  Notifications (`SPRING_RABBITMQ_SSL_ENABLED`). Si al broker se llega por
  internet pública, sus credenciales y eventos viajan sin cifrar.
- **SMTP.** El puerto del proveedor y si la conexión usa TLS; Render
  bloquea los puertos salientes 25, 465 y 587 en los servicios gratuitos.
- **Cloudinary, Firebase y Google OAuth.** Cuentas, planes y qué
  entornos los comparten.
- **GitHub.** Que CI actualmente reporte sobre `main`, de lo que depende el disparador
  automático, y que la variable `ANDROID_API_BASE_URL` esté definida. El workflow de
  Android todavía no se ejecutó en GitHub Actions.
