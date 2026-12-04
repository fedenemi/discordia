> Traducción al español de [`0011-cloud-deployment.md`](0011-cloud-deployment.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0011: Deployar en Render con servicios de datos administrados en planes gratuitos

- Estado: aceptada (registrada a posteriori)
- Fecha: 2026-12-04
- Paquete de trabajo: WP-13 de la auditoría de requisitos del 2026-12-03

## Contexto

La materia exige que los servicios corran en la nube sobre una plataforma como servicio,
un orquestador de contenedores administrado o un proveedor cloud que tenga un plan gratuito o de
bajo costo. La elección debe justificarse en un ADR, el entorno de producción debe ser
reproducible y el deploy debe estar automatizado desde el pipeline de CI/CD.

Discordia ya estaba deployado cuando se escribió este registro. La API de Render
informa que seis servicios se crearon el 2026-09-17 y el sitio de Backoffice el
2026-10-19, pero ningún repositorio contenía la decisión: la
[arquitectura del sistema](../system-architecture-es.md) todavía decía que el deploy a producción
estaba diferido. Este ADR registra el entorno tal como existe el 2026-12-04
y lo compara con las alternativas frente al requisito. No afirma
que la comparación de abajo se haya hecho antes del primer deploy.

Lo que tiene que correr:

- cuatro servicios de negocio ([ADR 0001](0001-consolidate-service-boundaries-es.md)):
  Users, Servers y Communications en Python, Notifications en la JVM;
- un gateway Kong, un cliente Web servido por nginx y un sitio estático de Backoffice;
- tres bases de datos PostgreSQL, un replica set de MongoDB (Communications usa
  transacciones), un broker RabbitMQ, entrega SMTP, almacenamiento de imágenes y
  adjuntos, y Firebase Cloud Messaging para el push de Android.

Restricciones que dan forma a la elección:

- Discordia es un proyecto universitario sin presupuesto; el
  [flujo de trabajo de agentes](../agent-workflow.md) descarta una arquitectura a escala de producción
  que ningún requisito pide.
- Todos los repositorios deployados salvo Backoffice ya incluyen un `Dockerfile`, y
  todos los servicios leen su configuración de variables de entorno.
- Communications mantiene conexiones WebSocket de larga duración, y Users, Servers,
  Communications y Notifications corren publishers de outbox o consumers de RabbitMQ
  dentro del proceso web. La plataforma debe correr un contenedor que siga levantado
  entre solicitudes, no solo un handler de solicitudes.
- El Gateway y ambos clientes de navegador necesitan orígenes HTTPS públicos, y los
  clientes necesitan un origen estable del Gateway para las cookies y CORS.

## Decisión

Correr todos los deployables en **Render** y mantener el estado en servicios administrados fuera
de él.

| Deployable | Servicio de Render | Tipo | Plan y región |
| --- | --- | --- | --- |
| Gateway | `discordia-gateway` | Servicio web Docker | Free, Ohio |
| Users | `discordia-users` | Servicio web Docker | Free, Ohio |
| Servers | `discordia-servers` | Servicio web Docker | Free, Ohio |
| Communications | `discordia-communications` | Servicio web Docker | Free, Ohio |
| Notifications | `discordia-notifications` | Servicio web Docker | Free, Ohio |
| Cliente Web | `discordia-app` | Servicio web Docker | Free, Ohio |
| Backoffice | `discordia-backoffice` | Sitio estático | Los sitios estáticos son gratuitos |

Esta tabla se leyó de la API de Render el 2026-12-04. Los siete pertenecen a un único
proyecto de Render en el workspace `discordia` y siguen la branch `main` de su
repositorio. Las URLs de servicio que informa la API son nombres de host `onrender.com` de Render;
no se inspeccionaron dominios personalizados. El workspace no tiene ninguna instancia de Render PostgreSQL
ni de Key Value.

| Capacidad | Proveedor | Fundamento de este registro |
| --- | --- | --- |
| PostgreSQL para Users, Servers y Notifications | Neon, un proyecto por servicio | Instrucciones operativas del workspace y la auditoría del 2026-12-03; no inspeccionado |
| Replica set de MongoDB para Communications | MongoDB Atlas | Lo mismo, y la readiness probe de Communications documenta el comportamiento de Atlas |
| RabbitMQ | CloudAMQP | Lo mismo, y el README de Communications documenta su puerto TLS |
| Almacenamiento de imágenes y adjuntos | Cloudinary | Adaptadores de Cloudinary en Users, Servers y Communications |
| SMTP para el email de recuperación | Brevo | Instrucciones operativas del workspace y la auditoría; no inspeccionado |
| Push de Android | Firebase Cloud Messaging | El emisor FCM de Notifications y el [contrato de push](../contracts/push-notifications-v1.md) |

Las reglas de deploy son:

1. **Imágenes, no buildpacks.** Render buildea cada servicio Docker a partir del
   `Dockerfile` propio del repositorio, el mismo archivo que buildean CI y el Compose local.
2. **Deployar desde `main` después de CI.** Los seis servicios Docker usan el disparador
   de auto-deploy de Render "After CI Checks Pass". `main` solo recibe pull requests `release/*`
   ([flujo de trabajo de repositorios](../repository-workflow.md)), así que mergear
   un release es la acción de deploy. Backoffice tiene el auto-deploy apagado y se
   deploya a mano.
3. **Las migraciones corren fuera de Render, antes de que el release llegue a `main`.** El
   plan gratuito no tiene comando de pre-deploy, y ningún comando de arranque de servicio aplica
   migraciones. Cada API recibe solo su identidad de base de datos de runtime
   ([roles de base de datos](../database-roles.md)).
4. **La readiness habilita cada deploy.** Cada backend y el Gateway exponen
   `/readyz`, y Render promueve una instancia nueva solo después de que ese path responde.
5. **La definición vive en Git.** [`render.yaml`](../../render.yaml) describe
   los siete servicios y los nombres de sus variables, y la
   [guía de deploy](../deployment-es.md) describe el flujo, el orden de las migraciones,
   el rollback y el APK de Android. Los valores secretos quedan en los dashboards
   de los proveedores.

## Alternativas descartadas

Las cifras de los planes gratuitos son las de la
[guía de Cloud Computing](https://ingenieria-del-software-2.github.io/blog/2026-09-07-cloud-computing/)
de la materia, con fecha 2026-09-07, y las cifras propias de Render salen de su documentación; ambas
cambian con el tiempo.

| Opción | Plan gratuito o de bajo costo | Deploy reproducible y automatizado | Por qué encaja peor que Render acá |
| --- | --- | --- | --- |
| **Render** (elegida) | 750 horas de instancia gratuitas por workspace por mes, con apagado por inactividad; sitios estáticos gratuitos | Builds Docker conectados a Git, auto-deploy condicionado a los checks de CI, archivo Blueprint | No tiene MongoDB ni RabbitMQ administrados, y su PostgreSQL gratuito vence a los 30 días, así que el estado vive en otro lado |
| Railway | Prueba de 30 días con un crédito de USD 5, después USD 1 de crédito mensual | Deploys conectados a Git y configuración como código | USD 1 de crédito mensual no cubre siete servicios de larga duración; sus templates de PostgreSQL son volúmenes no administrados |
| Fly.io | Prueba de 7 días o 2 horas de VM, después pago por uso (unos USD 2 por mes por la máquina más chica) | `fly.toml` por app y `flyctl deploy` desde CI | No hay un plan gratuito duradero: siete apps siempre definidas son un costo recurrente, y el PostgreSQL administrado arranca en USD 38 por mes |
| Google Cloud Run | Always Free hasta 2 millones de solicitudes por mes; Cloud SQL no tiene plan Always Free | Deploys de contenedores desde CI; la infraestructura como código necesita una herramienta aparte | Requiere una cuenta de facturación. Una plataforma basada en solicitudes sirve para handlers sin estado; los consumers dentro del proceso, los workers de outbox y los WebSockets de larga duración necesitan instancias que sigan levantadas y conserven CPU entre solicitudes, algo para lo que una cuota gratuita basada en solicitudes no está dimensionada |
| AWS (EC2 o ECS con RDS) | Créditos de USD 100 a 200, válidos por como máximo 6 meses del Free Plan | Es posible tener infraestructura como código completa | Los créditos tienen tiempo limitado, y habría que construir y operar la red, IAM y el balanceo de carga para siete deployables |
| Azure (Container Apps o VMs) | USD 200 por 30 días, o USD 100 por 12 meses con Azure for Students | Es posible tener infraestructura como código completa | Créditos con tiempo limitado, atados a cuentas individuales de estudiantes y no a un workspace de equipo |
| Kubernetes administrado (GKE, EKS, AKS) | Tarifa de cluster de USD 0.10 por hora en GKE y EKS (GKE la exime para un cluster; el plano de control de AKS es gratuito); los nodos se pagan en todos | Manifiestos declarativos | La guía de la materia desaconseja Kubernetes por defecto; el proyecto no tiene ninguna necesidad de escalado ni de scheduling que justifique operar un cluster |
| Una VM corriendo el stack de Compose | Una e2-micro de Compute Engine es Always Free | `compose.yaml` ya existe | El modelo de Compose es un entorno de desarrollo con credenciales locales compartidas; una VM chica además alojaría tres servidores PostgreSQL, MongoDB y RabbitMQ, y el equipo se haría cargo de los parches, TLS y los backups |

Para los almacenes de datos, la misma comparación explica por qué se mantienen fuera de Render:

- El PostgreSQL gratuito de Render vence a los 30 días. El plan gratuito de Neon no tiene límite
  de tiempo y permite muchos proyectos, lo que coincide con una base de datos por servicio;
  el plan gratuito de Supabase permite dos proyectos, uno menos de los tres necesarios.
- Communications requiere un replica set de MongoDB para las transacciones, y los cuatro
  servicios intercambian eventos a través de un broker AMQP. Render no ofrece ninguno de los dos como
  producto administrado, así que ambos necesitan un proveedor dedicado sea cual sea la plataforma que corra
  los contenedores.

## Consecuencias

- **Sin costo mensual, con arranques en frío.** Render apaga un servicio web gratuito
  después de 15 minutos sin tráfico entrante y tarda alrededor de un minuto en volver a
  levantarlo. Una sola acción de usuario puede despertar varios servicios en secuencia (Gateway, después
  Users para la validación de la sesión, después el servicio dueño), así que la primera solicitud
  después de un período de inactividad puede superar los timeouts de dos segundos entre servicios. La
  auditoría del 2026-12-03 observó esto como un timeout del snapshot de no leídos.
- **El trabajo en segundo plano se pausa mientras un servicio está apagado.** Los publishers de outbox y
  los consumers de RabbitMQ corren dentro de los procesos web. Las colas durables y las filas del outbox
  conservan el trabajo, pero un servicio apagado no publica ni consume nada
  hasta que una solicitud HTTP o una conexión WebSocket lo despierta. Por eso, el email de
  recuperación, el push y la proyección de no leídos pueden demorarse hasta que el servicio
  consumidor vuelva a recibir tráfico.
- **Horas de instancia compartidas.** Los seis servicios web gratuitos comparten 750 horas de instancia
  por mes, lo que solo alcanza porque se apagan. Si la asignación se
  agota, Render suspende todos los servicios web gratuitos hasta el mes siguiente.
- **Una instancia por servicio.** Los servicios gratuitos no pueden escalar horizontalmente, así que producción
  corre un único proceso de Communications. El fan-out con dos instancias del
  [ADR 0005](0005-local-multi-instance-channel-messaging-es.md) se ejercita solo
  localmente y en los tests de integración.
- **Sin red privada.** Los servicios gratuitos no pueden recibir tráfico privado, así que el
  Gateway y los servicios se llaman entre sí a través de orígenes HTTPS públicos. Por eso, el
  modo de producción de cada backend exige la credencial del Gateway en las
  rutas de cliente, y las rutas `/internal/v1` exigen la credencial de servicio
  interno; esos controles son lo que impide que un origen público de backend se
  use directamente.
- **Las migraciones son un paso manual.** Sin un comando de pre-deploy, jobs únicos
  ni una shell en el plan gratuito, una persona corre cada migración desde una estación de trabajo
  con la identidad de migración. La readiness limita el daño de un paso omitido: un
  build cuyo esquema falta nunca queda sano, y Render mantiene la
  instancia anterior sirviendo y cancela el deploy después de 15 minutos.
- **Los deploys dependen de los checks de GitHub.** Si el check de CI sobre el commit de `main` no
  informa éxito, Render no deploya y el release se tiene que deployar a
  mano. El historial de deploys leído el 2026-12-04 muestra que los deploys vigentes de Users, Servers,
  Communications, Notifications y Web se iniciaron mediante la API de Render
  el 2026-11-20, y el deploy vigente del Gateway por su commit el 2026-11-13.
- **Los puertos SMTP están restringidos.** Render bloquea los puertos salientes 25, 465 y 587 en
  los servicios gratuitos, así que al proveedor SMTP hay que llegar por otro puerto.
- **La configuración está repartida.** Los nombres de las variables están en `render.yaml`; los valores y
  los archivos de claves existen solo en el dashboard de Render, y las cuentas de las bases de datos, el broker,
  el almacenamiento, SMTP y Firebase se aprovisionan a mano en sus propios
  dashboards. El Blueprint no se aplicó al workspace existente, así que
  puede desviarse de él hasta que alguien los compare.
- **Irse es barato.** Cada servicio es un contenedor simple configurado mediante
  variables de entorno, así que pasar a un plan pago de Render (sin apagado, con un
  comando de pre-deploy para migraciones) o a otra plataforma de contenedores cambia
  la definición del deploy, no los servicios.
