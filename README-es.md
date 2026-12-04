> Traducción al español de [`README.md`](README.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# discordia-backoffice

Panel web interno para administrar la plataforma Discordia.

La base usa **React 19**, **TypeScript 6**, **Vite 8** y **React Router**. Implementa el login de staff, rutas protegidas, la restauración/renovación de la sesión y el logout.
El staff puede suspender cuentas por UUID o desde el directorio de usuarios del staff, reactivar
cuentas suspendidas desde ese directorio o desde un expediente, recorrer y buscar en el directorio de
servidores de la plataforma, y suspender o reactivar servidores con confirmación explícita.
El staff también puede eliminar permanentemente un servidor seleccionado después de una confirmación explícita.
El staff puede abrir un expediente de investigación para cualquier usuario o servidor.
El despliegue sigue siendo un trabajo aparte.
El staff también puede ver totales globales de uso y gráficos diarios privados opcionales de Datadog.

## Requisitos

- Node.js 22 LTS
- npm 10 o superior
- Git

Se recomienda usar `nvm`:

```bash
nvm install
nvm use
```

## Primeros pasos

```bash
npm install
cp .env.example .env
npm run dev
```

Vite va a mostrar la dirección local, normalmente `http://localhost:5173`.

## Comandos

| Comando                | Propósito                                |
| ---------------------- | ---------------------------------------- |
| `npm run dev`          | Inicia el servidor local                 |
| `npm run build`        | Genera el sitio de producción en `dist/` |
| `npm run preview`      | Sirve localmente el contenido de `dist/` |
| `npm run format:check` | Verifica el formato                      |
| `npm run lint`         | Ejecuta Oxlint                           |
| `npm run typecheck`    | Verifica TypeScript                      |
| `npm test`             | Ejecuta los tests una vez                |
| `npm run validate`     | Ejecuta todos los chequeos anteriores    |

Antes de abrir un pull request:

```bash
npm run validate
```

El workflow Quality ejecuta el mismo comando en los pull requests hacia `dev` y `main` y
en cada push a esas branches, de modo que un commit en `main` lleva un resultado de chequeo que un
deploy puede esperar.

## Estructura

```text
src/
├── app/                  # Router, providers, and global composition
├── components/ui/        # Reusable UI components
├── features/             # Administrative modules
│   ├── auth/
│   ├── investigations/
│   ├── metrics/
│   ├── servers/
│   └── users/
├── lib/                  # Shared infrastructure
│   ├── api/
│   ├── auth/
│   └── config/
├── pages/                # Entry points for each route
├── styles/               # Global styles and tokens
└── main.tsx              # Browser entry point
```

Las responsabilidades y las reglas para extender estas carpetas se detallan en
[`docs/architecture.md`](docs/architecture-es.md).
Estilo visual, contraste y tamaños de texto: [`docs/ux/design-system.md`](docs/ux/design-system.md).

## Variables de entorno

```text
VITE_API_BASE_URL=/api
VITE_API_PROXY_TARGET=http://127.0.0.1:18006
```

- `VITE_API_BASE_URL` es la ruta que usa el navegador.
- `VITE_API_PROXY_TARGET` es el origen local del Gateway que usan el proxy `/api` de Vite y
  su proxy `/ws` para el socket de actualizaciones en vivo.
  El ejemplo apunta a `http://127.0.0.1:18006`. Los builds de producción no usan este proxy.
- Para un Gateway HTTPS separado, definí `VITE_API_BASE_URL=https://<gateway-host>/api`.
  El Gateway tiene que permitir en CORS el origen exacto del Backoffice; Users tiene que permitirlo para las mutaciones de cookies.

Las variables `VITE_*` se incluyen en el navegador. Nunca deben contener secretos, tokens ni
contraseñas.

## Configuración de la sesión

Abrí **http://localhost:5173** para el Backoffice. Vite mantiene fijo el puerto 5173 para que su
origen no pueda cambiar silenciosamente. En el `.env` ignorado de Infra, agregá ese origen exacto a
`USERS_AUTH_REFRESH_COOKIE_ALLOWED_ORIGINS`, conservando los orígenes existentes de Web:

```text
USERS_AUTH_REFRESH_COOKIE_ALLOWED_ORIGINS=["http://127.0.0.1:18008","http://localhost:5173"]
```

Recreá Users mediante el flujo normal de Compose local después de cambiar su
configuración. La lista local de CORS mantenida del Gateway ya permite el puerto 5173.
Un origen CORS permitido no reemplaza el chequeo aparte de origen de cookies de Users.
Usá una cuenta de staff existente; el registro común deliberadamente crea cuentas que no son de staff.
El Backoffice no otorga roles ni provee un endpoint de arranque de staff.

Usá Web en `http://127.0.0.1:18008` y el Backoffice en `http://localhost:5173` para mantener
las cookies de refresh locales en hosts distintos. Las cookies ignoran los puertos, mientras que Web Locks
coordina solo pestañas del mismo origen. Abrir ambas aplicaciones bajo el mismo host
puede reemplazar o revocar su sesión de cookie compartida. Los despliegues HTTPS necesitan su
propio origen verificado, cookie Secure/Partitioned y configuración de compatibilidad con navegadores.
El navegador tiene que soportar Web Locks y almacenamiento; las credenciales nunca se guardan en
localStorage. Al recargar se recupera el access token en memoria a través de la cookie HttpOnly.

### Inicio de sesión con dos factores

Una cuenta de staff con autenticación de dos factores habilitada tiene un segundo paso después de la
contraseña: el código de 6 dígitos de la app autenticadora, o **Use a recovery code** para
usar uno de los códigos de un solo uso guardados en el enrolamiento. Un código incorrecto se puede corregir ahí
mismo. Después de cinco códigos incorrectos, o de cinco minutos, Users da de baja el paso y hay que
volver a ingresar la contraseña; **Back to sign in** hace lo mismo a pedido.
El Gateway además limita cada dirección a 10 intentos de verificación por minuto. El enrolamiento
de dos factores y los códigos de recuperación se administran desde los clientes de Discordia, no desde acá.

## Cómo obtener acceso de staff

El Backoffice solo admite cuentas con el rol global de staff de la plataforma; cualquier otra
cuenta ve "This account does not have staff access." y se le vuelve a cerrar la sesión.
Staff es un flag propiedad de Users y se otorga mediante un comando de operador, no desde esta
interfaz:

1. Registrá una cuenta común, por ejemplo en Web en `http://localhost:18008`.
2. Otorgale staff con el comando de Users. Contra el stack de Compose local, desde
   `discordia-infra`:

   ```bash
   docker compose run --rm --no-deps users-migrations \
     python -m app.modules.identity.administration.grant_staff learner@example.com
   ```

   El comando imprime el UUID de la cuenta si tiene éxito y termina con `1` cuando ninguna cuenta
   tiene ese email. El uso como proceso local y en producción, la identidad de base de datos que
   usa y los códigos de salida están en el
   [README de Users](../discordia-users/README.md#granting-platform-staff).

3. Iniciá sesión en el Backoffice con esa cuenta. El otorgamiento cierra las sesiones abiertas de la cuenta,
   así que volvé a iniciar sesión también en Web.

Es seguro repetir el comando: una cuenta que ya es staff queda sin cambios.

## Integración con el Gateway real

Con Docker, Python 3, Node 22, las dependencias de npm y checkouts hermanos de Users, Servers, Gateway
e Infra:

```bash
npm run test:integration
```

Esto construye bases de datos PostgreSQL aisladas de Users/Servers, Users, Servers y Kong
con claves de firma temporales y cuentas de prueba de staff y no staff. Ejercita el store/cliente de sesión real con un
arnés de transporte de cookie/origen; no es un test de navegador/CORS. El ejecutor limpia
solo sus propios contenedores y volúmenes descartables. Los puertos por defecto de la base de datos de Users, la API de Users y el
Gateway son 55523, 18120 y 18126; sobrescribilos con `BACKOFFICE_TEST_DB_PORT`,
`BACKOFFICE_TEST_USERS_PORT` y `BACKOFFICE_TEST_GATEWAY_PORT` si están ocupados. Servers
usa un puerto de base de datos disponible; todas las imágenes del fixture tienen tags únicos. No se usan
credenciales de producción.

El código fuente de Users tiene que incluir el listado administrativo, la suspensión y la reactivación
(como en `dev` de Users). Para usar un checkout separado sin cambiar la branch activa del
repositorio hermano:

```bash
npm run test:integration -- /absolute/path/to/users-checkout
```

El ejecutor resuelve las fuentes hermanas a partir del directorio Git compartido, incluso desde
worktrees de issues. Para seleccionar una raíz de workspace y checkouts de fuentes explícitos, pasá el
checkout de Users primero, la raíz del workspace segunda, y los checkouts opcionales de Servers e Infra
tercero y cuarto:

```bash
npm run test:integration -- /absolute/path/to/discordia-users /absolute/path/to/discordia /absolute/path/to/discordia-servers /absolute/path/to/discordia-infra
```

La forma anterior de tres rutas con los checkouts de Users, Servers e Infra sigue soportada.

El fixture construye Users y sus migraciones a partir de esa misma fuente. Los chequeos de suspensión
cubren la autorización de staff, los headers falsificados, los comandos repetidos, la intención de auditoría/outbox
y el rechazo de las credenciales de access/refresh anteriores y de futuros logins. El publisher
está deshabilitado acá: este fixture verifica el bloqueo sincrónico, no la expulsión de sockets.

Para la verificación manual en el navegador contra ese mismo fixture descartable:

```bash
BACKOFFICE_TEST_REVIEW=1 npm run test:integration
```

Una vez que los tests pasen, abrí `http://localhost:5173`, iniciá sesión como `staff@example.test` o
`member@example.test` con la contraseña exclusiva de prueba `backoffice test password`, y
verificá la recarga, las rutas protegidas y el logout. Presioná Enter en la terminal del ejecutor para
detener Vite y eliminar el fixture. Esto no crea una cuenta de staff de producción.

Decisiones del cliente y contrato consumido: [Arquitectura](docs/architecture-es.md) y
[ADR 0001](docs/adr/0001-browser-staff-session-es.md).
Selección de la suspensión, confirmación y resultados inciertos: [ADR 0002](docs/adr/0002-confirmed-user-suspension-es.md).

## Directorio de servidores

Abrí **Servers** en la barra lateral o visitá `/servers` después del login de staff. Enviá un
prefijo de nombre con **Search**; un prefijo vacío lista todos los servidores existentes, incluidas
las comunidades suspendidas y aquellas a las que no te uniste. La coincidencia ignora mayúsculas y minúsculas y
usa caracteres literales: `dis` coincide con `Discordia`, mientras que `cord` no.

Cada página muestra hasta 20 nombres/IDs, la cantidad actual de miembros y las fechas de creación
en UTC, de la más nueva a la más vieja. **Next** y **Previous** vuelven a consultar a través del Gateway; no hay
total de páginas ni snapshot congelado. Cambiar la búsqueda vuelve a empezar. Si un cursor pasa a ser
inválido, **Back to first page** conserva la búsqueda y reinicia. Los mensajes de error seguros
y los reintentos explícitos nunca muestran cuerpos del upstream.

La integración real verifica 21 servidores creados por un owner que no es staff, la búsqueda,
la paginación, los cursores desconocidos, los headers de staff falsificados y la remoción de la autoridad de staff.
Usa el adaptador real de la funcionalidad; la revisión manual en el navegador usa el mismo fixture.
Decisiones del cliente: [ADR 0003](docs/adr/0003-staff-server-directory-es.md).

## Directorio de usuarios

Abrí **Users** en la barra lateral o visitá `/users` después del login de staff. Ingresá un prefijo de email
o de nombre y elegí All statuses, Active o Suspended, y luego **Search users**.
Un prefijo vacío lista todas las cuentas en el estado elegido. La búsqueda es literal y
no distingue mayúsculas de minúsculas: `ada` coincide con `Ada Lovelace` o con `ada@example.test`, mientras que
`lovelace` no coincide con ese nombre. No hay predicados separados para email/nombre.

Cada página muestra hasta 50 nombres, emails, UUIDs, estados de cuenta y fechas de registro
en UTC. **Next** y **Previous** vuelven a consultar los datos actuales; no hay un total. Cambiar
los filtros empieza desde la página uno. Una continuación fallida ofrece **Restart from
first page** con los filtros aplicados. **Refresh users** también vuelve a empezar y
observa los cambios de cuentas hechos en otro lado, incluida la reactivación.

**Suspend** revisa la cuenta fija antes de la confirmación existente. Cancel
no envía nada. Una suspensión confirmada vuelve a consultar la primera página con los mismos filtros;
una lista de solo activas ya no va a incluir esa cuenta. Un comando incierto
sigue requiriendo una nueva confirmación deliberada. La acción por UUID de la vista general sigue disponible.

**Reactivate** aparece en las filas suspendidas. Revisá el nombre, el email y el UUID fijos,
y luego elegí **Confirm reactivation**; Cancel no envía nada. La confirmación significa que la
cuenta puede volver a iniciar sesión. Las sesiones revocadas por la suspensión siguen siendo inválidas, así que el
usuario tiene que volver a iniciar sesión. Después, el directorio vuelve a consultar la primera página con los mismos
filtros, y una lista de solo suspendidas ya no va a incluir esa cuenta. Un resultado incierto
pudo haber tenido éxito y necesita otra confirmación explícita.

La integración real usa 52 fixtures de cuenta/perfil para verificar los filtros combinados,
la paginación, los cursores desactualizados después de una suspensión, la visibilidad de la reactivación, la identidad falsificada
y el permiso de staff actual a través del adaptador real de la funcionalidad y del Gateway.
Decisiones del cliente: [ADR 0004](docs/adr/0004-staff-user-directory-es.md).

## Suspensión y reactivación de servidores

Cada fila del directorio muestra **Active** o **Suspended**, con **Suspend** o **Reactivate**
según corresponda. Revisá el nombre y el UUID fijos del servidor antes de confirmar. La suspensión
bloquea el acceso de los miembros y conserva los canales, los roles y las membresías. Su motivo de auditoría opcional
acepta hasta 500 caracteres imprimibles en una sola línea; la reactivación no necesita motivo.
Cancel no envía nada. Los comandos pendientes deshabilitan la búsqueda, la paginación y los controles de acción.

El mensaje de éxito confirma el comando y luego refresca la misma búsqueda y página. Un
refresco fallido no deshace un comando confirmado. Las fallas de red o las respuestas
inesperadas pueden dejar el resultado desconocido: usá **Refresh status** antes de decidir si
confirmar de nuevo. Ningún comando incierto se reintenta automáticamente. El estado es una lectura
actual, no una suscripción en vivo, y otra acción de staff puede cambiarlo después.

Servers autoriza ambos comandos a través del Gateway y aplica el acceso de los miembros. La expulsión
de sockets existentes depende de la entrega asincrónica de eventos del backend; el panel no
promete que todos los sockets se hayan cerrado cuando aparece la confirmación. El fixture de integración
verifica la suspensión/reactivación, el acceso del owner denegado/restaurado con las mismas credenciales,
los canales/roles/membresías conservados, los comandos repetidos y la autorización de staff. No
ejercita la entrega del broker ni la expulsión de sockets. Durante la revisión en el navegador, abrí **Servers**,
cancelá una confirmación, luego suspendé y reactivá **Suspension fixture** y verificá el
estado refrescado y los controles de teclado.

## Eliminación confirmada de servidores

En **Servers**, elegí **Delete** al lado del objetivo. Verificá su nombre y su
UUID mostrados, escribí el nombre exacto (distingue mayúsculas de minúsculas, se ignoran los espacios alrededor) y
elegí **Confirm deletion**. **Cancel** no envía ningún comando. Esta acción es permanente;
Servers vuelve a verificar la autoridad de staff actual en cada solicitud.

Después de la aceptación, el servidor queda inaccesible y el directorio reinicia en la página uno
con la búsqueda aplicada. **Cleanup pending** significa que Communications y Notifications
todavía no confirmaron ambos la eliminación. Elegí **Check deletion status** para leer la misma
operación idempotente. Solo **Cleanup is complete** confirma esos receipts. Un chequeo
fallido conserva el último estado confirmado. No hay consulta periódica automática.

Un resultado inicial incierto pudo haber hecho commit: otro intento requiere escribir
el nombre y volver a confirmar explícitamente. Un conflicto de nombre requiere cancelar y
refrescar la lista. Descartar o salir de esta página nunca cancela la limpieza en el backend;
el panel de la operación se mantiene solo en memoria y se pierde al navegar o recargar.
Los bytes inmutables de íconos alojados en el proveedor siguen la política de retención existente del backend.

Ejecutá el chequeo de aceptación real de la eliminación por separado del fixture de sesión normal:

```bash
npm run test:integration:server-deletion
```

Usa la definición de Compose de test mantenida por Infra y bases de datos, claves,
broker y consumers de limpieza reales descartables. Verifica la autorización de staff, el estado pendiente
durante una caída del broker, el bloqueo inmediato, los reintentos estables, ambos receipts, la limpieza
final y la preservación de otra comunidad. Elimina solo su propio fixture.
Las fuentes hermanas se resuelven a partir del directorio común de Git, incluso en worktrees.
No se agregan variables de entorno de producción, dependencias ni migraciones.

Para un contenedor de verificación con una disposición de montajes distinta, pasá la raíz absoluta
del workspace como primer argumento del ejecutor de eliminación. El ejecutor de sesión acepta
el checkout de Users primero y la raíz del workspace segunda, seguidos por los checkouts opcionales de fuentes de Servers
e Infra. `TMPDIR` puede apuntar a un directorio temporal compartido cuando
Docker necesita montar archivos del fixture desde el host.

Para la revisión en el navegador, ejecutá `BACKOFFICE_TEST_REVIEW=1 npm run test:integration:server-deletion`.
Una vez que los tests pasen, iniciá sesión en `http://localhost:5173` usando la cuenta descartable de staff o de
miembro descripta arriba. `Browser review server` sigue disponible para la revisión de
confirmación/cancelación y de eliminación. Presioná Enter en el ejecutor para eliminar el stack.

## Expedientes de investigación

Elegí **Investigate** en el directorio de Users o de Servers, o abrí `/users/<UUID>` o
`/servers/<UUID>` directamente. Cada ID de usuario y de servidor dentro de un expediente enlaza a su propio
expediente, así que el staff puede seguir un reporte desde el usuario reportado hasta el servidor y volver.

Un **expediente de usuario** muestra la cuenta (estado, fecha de registro, email, UUID), los días
con actividad validada en los últimos 30 días UTC, las acciones de plataforma más recientes, las membresías
actuales de servidores (con etiquetas de owner y suspendido), los reportes recibidos (como usuario reportado o
autor del mensaje) y las acciones de moderación de comunidades que nombran al usuario. **Suspend account**
o, para una cuenta suspendida, **Reactivate account** reutiliza la confirmación del directorio
y vuelve a leer la cuenta después.

Un **expediente de servidor** muestra la fecha de creación, la cantidad de miembros, el estado y el owner, los
reportes más recientes de todos los estados con sus motivos, las entradas de auditoría de moderación y las cantidades diarias de mensajes
y de miembros activos de los últimos 30 días UTC. **Suspend/Reactivate server** y
**Delete server** reutilizan los flujos confirmados existentes. Después de una eliminación aceptada, el
expediente no se recarga, porque el servidor intencionalmente ya no se puede leer.

Cada sección pertenece a un dueño (Users, Servers o Communications) y carga, falla
y reintenta de forma independiente con mensajes seguros fijos. Las listas son resúmenes de lo más nuevo a lo más viejo
(20 entradas, 50 membresías) con una nota cuando existen entradas más viejas; no se paginan.
Nada consulta periódicamente: recargá una sección o la página para observar cambios posteriores. Las sesiones
que no son de staff son rechazadas por todos los dueños. No se requiere ninguna variable de entorno, dependencia ni
migración nueva en el Backoffice; Servers agrega la migración `0019_investigation_indexes`.

## Métricas globales de la plataforma

Abrí **Metrics** o `/metrics` después del login de staff. Today, Last 7 days, Last 30 days
y las fechas personalizadas usan días calendario UTC inclusivos, con un máximo de 90 días por lectura.
Users, Servers y Communications proveen los tres totales de forma independiente a través del
Gateway. Los conteos distinguen la ausencia de actividad, la cobertura parcial del despliegue y el historial
no disponible; las fallas tienen controles de reintento por dueño. Cambiar el período aplicado oculta
los valores viejos y aborta las lecturas reemplazadas. Cada total tiene su propia hora de observación.

Los usuarios activos son únicos en todo el intervalo seleccionado, incluidos los inicios de sesión
exitosos y las solicitudes HTTP/handshakes de WebSocket validados. Los sockets que siguen abiertos por sí solos
no cuentan. El historial de creación de servidores incluye las raíces suspendidas/eliminadas conservadas;
el historial de mensajes enviados sobrevive a la eliminación de contenido y empieza con el despliegue del seguimiento.

Los gráficos de Datadog son opcionales y tienen sus propios controles de período. El navegador
recibe de Users solo una URL de un solo uso autorizada para staff y la mantiene en memoria
mientras está montada; nunca recibe credenciales del proveedor. Recargar los gráficos solicita otra concesión.
La pérdida de la sesión elimina el iframe. Los gráficos deshabilitados/no disponibles dejan los totales utilizables.

El staff también obtiene un link opcional **Open in Datadog** al mismo dashboard cuando
`VITE_DATADOG_DASHBOARD_URL` está definida en tiempo de build (ver `.env.example`). No
depende de la concesión del embed, así que sigue siendo utilizable cuando Datadog se niega a servir el
embed, pero cada persona que lo vea tiene que iniciar sesión en la organización de Datadog de Discordia. Solo se acepta una
página HTTPS `/dashboard/` en un host de la app de Datadog; cualquier otra cosa lo oculta.

Ejecutá `bash ../discordia-infra/scripts/assert-global-metrics.sh` para la aceptación real de dueños/Gateway,
o anteponé `METRICS_TEST_REVIEW=1` para el fixture descartable en el navegador.
Consultá el [contrato compartido](../discordia-infra/docs/contracts/global-metrics-v1.md) y la
[configuración de Datadog](../discordia-infra/docs/observability/datadog.md), incluidas las migraciones
y las credenciales propiedad de los backends. La validación completa del frontend sigue siendo `npm run validate`.

Mientras el fixture descartable de revisión está corriendo, `npm run test:integration:metrics`
renderiza la página real de React contra su proxy de Vite y las APIs dueñas. Verifica
los conteos, los períodos UTC/desconocidos, los controles de fecha enfocables, la falla parcial/reintento y la
concesión de gráficos deshabilitada con un arnés de cookie/origen en memoria. Esto es evidencia funcional
del contrato, no una aceptación de navegador/CORS ni visual.

Para gráficos sin Datadog, ejecutá Infra con `bash scripts/local-up.sh --datadog-local`
y usá el servidor `npm run dev` de este Backoffice. Recibe métricas reales exportadas localmente
a través de un iframe firmado. Solo se permite la URL exacta del emulador en loopback
en desarrollo; los builds de producción la rechazan. Consultá la sección del emulador local en
la guía de Datadog enlazada.

## Estado declarado de la plataforma

La página Platform status publica y resuelve avisos del staff a través del Gateway.
La publicación requiere revisión y congela su UUID/payload para reintentos explícitos después de
un resultado incierto. La resolución requiere confirmación. El éxito del comando se informa
por separado de un refresco posterior fallido de la lista. La sesión de staff existente es dueña de la renovación.

El [contrato compartido](../discordia-infra/docs/contracts/platform-status-v1.md) registra el flujo, la semántica de reintentos,
la precedencia de estados y el despliegue coordinado. No se agregan variables de entorno.
