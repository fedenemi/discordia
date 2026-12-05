# Discordia

## Interfaz de los clientes (DIS-395)

Las interfaces Web y Android se reconstruyeron desde cero en DIS-395 sobre la
lógica Shared y los contratos del Gateway, que no cambiaron. La estructura, el
diseño, los controles y la cobertura actuales de cada cliente se documentan por app:

- Web: [arquitectura](apps/web/docs/architecture.md), [diseño](apps/web/docs/design.md),
  [cobertura de producto](apps/web/docs/product-coverage.md), [integración con el backend](apps/web/docs/backend-integration.md)
- Android: [arquitectura](apps/mobile/docs/architecture.md), [diseño](apps/mobile/docs/design.md),
  [cobertura de producto](apps/mobile/docs/product-coverage.md), [integración con el backend](apps/mobile/docs/backend-integration.md)
- Ambos clientes: [sistema de diseño y accesibilidad](docs/ux/design-system.md)

Los párrafos de funcionalidades de más abajo siguen siendo correctos para el
comportamiento de Shared y los contratos del backend. Cuando describen dónde está
un control, un flujo de pantallas o una corrida de validación pasada, describen la
UI que DIS-395 reemplazó; los documentos de cada app de más arriba tienen
prioridad. La app Android reconstruida todavía no se ejecutó en un dispositivo
ni en un emulador.

Web y Android exponen perfiles públicos autenticados desde los autores de
mensajes de canal, las acciones sobre miembros y el encabezado del mensaje directo
seleccionado. Shared coordina lecturas mínimas por owner y la cancelación por
login/vista; la actividad efectiva reutiliza el observador de presencia
existente. Ver [perfiles públicos](docs/public-profile.md).

Web y Android montan una conexión de presencia efectiva y bindings de actividad
cuyo owner es el login. Ambos clientes exponen la edición de preferencias y la
presencia de los miembros usando hooks de observación de Shared. Ver
[actividad y presencia](docs/activity-presence.md) para el ciclo de vida, los
estados no disponibles y el comando aislado de verificación contra el Gateway.

Las llamadas privadas de Web y Android se inician desde mensajes directos existentes
y reciben llamadas entrantes a través de la navegación. Shared es owner del ciclo de
vida y la señalización; cada plataforma es owner del micrófono, el audio WebRTC y la
captura de cámara y de pantalla. Ver el [flujo de llamadas](docs/private-calls.md) y la
[decisión breve de clientes](docs/adr/0025-private-call-clients.md) para la selección
de dispositivos, la política de compartir pantalla en segundo plano de Android, la
cancelación y la aceptación de dispositivos.

Shared expone la gestión versionada de palabras prohibidas y los rechazos
correlacionados de mensajes de canal para Web y Android. Ver el
[traspaso del filtro de Shared](docs/forbidden-words-shared.md) para el adaptador,
el ciclo de vida del editor, las acciones de recuperación y los chequeos aislados
contra el Gateway. Web y Android exponen el editor en la configuración del servidor,
en Palabras prohibidas.

Las excepciones de permisos de canal de Shared proveen un único adaptador del Gateway
y un único owner del editor para Web y Android. Ver la [guía de clientes](docs/channel-role-overrides.md)
para heredar/permitir/denegar, los guardados versionados, la recuperación y el
chequeo de integración con el proveedor. Web y Android abren el editor desde el menú
de un canal, Permisos del canal.

Un único repositorio de frontend con dos interfaces específicas por plataforma y comportamiento compartido en TypeScript.

Web y Android usan toasts verdes de confirmación consistentes después de
confirmaciones significativas del servidor, de a uno por vez. Los errores de
formulario quedan junto a sus campos. Los errores rojos de otras acciones
permanecen hasta que se descartan y ofrecen un botón para copiar. Ver
[feedback de acciones](docs/action-feedback.md) para los flujos auditados, las
excepciones contextuales, el ciclo de vida de los modales y la reconstrucción del
portapapeles de Android.

Web y Android buscan mensajes del servidor por texto y autor a través del Gateway
usando el parser mínimo de búsqueda de Shared y su owner de paginación cancelable.
Ver la [guía de búsqueda](docs/message-search.md) para la selección de autor, los
límites de permisos del roster, la limpieza de la sesión y la aceptación aislada de
integración.

La expulsión de miembros, el baneo, la revocación de bans retenidos y los reportes
de moderación comparten su adaptador del Gateway y sus límites de recuperación entre
Web y Android. Los miembros pueden reportar un mensaje del servidor o a su autor sin
persistir borradores, mientras que los moderadores pueden revisar la bandeja de
pendientes cuyo owner es Servers. Los nombres se enriquecen a través de Users y la
identidad UUID estable sigue visible cuando un perfil no está disponible. Ver la
[guía de moderación](docs/moderation-ui.md) para los contratos, la recuperación de
solicitudes inciertas, los límites ante la pérdida de acceso y la evidencia en
ejecución.
El mismo espacio de trabajo expone el registro de auditoría de moderación cuyo owner
es Servers, con refresco explícito y paginación. Las entradas de auditoría quedan
solo en memoria, mantienen los UUID estables como alternativa cuando los perfiles no
están disponibles y se borran ante la pérdida de autorización o de sesión.

| Directorio        | Responsabilidad                                                                                                |
| ----------------- | -------------------------------------------------------------------------------------------------------------- |
| `apps/web`        | UI de navegador con React/Vite, CSS, navegación del navegador y configuración pública del entorno              |
| `apps/mobile`     | UI con React Native/Expo, estilos nativos, navegación con Expo Router y configuración pública del entorno      |
| `packages/shared` | Reglas de negocio, validación, hooks, estado de sesión, tokens de diseño, adaptadores en memoria y del Gateway |

## Ejecución local

Usá Node **22.22.3** y npm **11.19.0** para la resolución de dependencias (npm 10.9.8 también permite instalar el lockfile commiteado). Desde este directorio:

```sh
nvm use
npx --yes npm@11.19.0 ci
npm run dev:web
```

En otra terminal, ejecutá `npm run dev:mobile` para Expo o `npm run android` para abrir Android. Instalá las dependencias solo en la raíz del repositorio. Cada aplicación importa `@discordia/shared` directamente; no necesita un build separado del paquete compartido.

La compilación nativa del APK usa `scripts/build-local-android.mjs`; ver
[arquitectura de Android](apps/mobile/docs/architecture.md#piezas-nativas).

Para obtener un APK autónomo que se pueda copiar a un teléfono Android físico,
ejecutá `bash scripts/local-up.sh` desde el checkout compatible de Infra. Su builder
de Docker usa el código fuente de esta App como contexto y exporta un APK de testing
firmado. Incluye los orígenes del Gateway de Render para Android y de localhost. Para
probar Local con un dispositivo conectado por USB, ejecutá `adb reverse tcp:18006 tcp:18006`
y elegí **Local** al iniciar sesión. Cambiar de servidor no requiere un APK nuevo.
Recompilá solo cuando cambie el código fuente de la App o una dirección incluida.
No se necesitan Metro ni instalaciones de Node/Java/SDK en el host. La ruta opcional
`GOOGLE_SERVICES_JSON` de Infra agrega la configuración de Firebase para Android como
secreto de BuildKit para habilitar push. La clave de firma descartable es solo para
testing. Ver [integración de Android con el backend](apps/mobile/docs/backend-integration.md).
GitHub Actions compila el mismo APK para los releases; ver [APK de Android](#apk-de-android).

La instalación en la raíz aplica dos backports de seguridad con versión fijada para
braces y decode-uri-component, que no tienen correcciones publicadas compatibles con
este workspace. El gate de auditoría ejecuta chequeos de regresión contra el código
instalado antes de aceptar esas advisories de versión exacta; eliminá cada backport
y su excepción de auditoría cuando se adopten paquetes upstream compatibles que lo
corrijan.

El override de la raíz fija node-forge en **1.4.2**, que incluye la corrección
upstream de la validación RSA DigestInfo. Su chequeo de regresión sobre el código
instalado sigue activo; el backport anterior de 1.4.0 y su excepción de auditoría ya
no son necesarios.

El override de la raíz también fija Zod en la corrección publicada del tamaño de
colecciones en **4.6.6**. Expo CLI todavía declara Zod 3, así que la instalación y la
auditoría verifican sus esquemas instalados de entrada/salida de DevTools, el
registro MCP y la conversión a JSON Schema, además del rechazo de arrays, sets y maps
acotados de tamaño excesivo antes de validar los elementos. Estos chequeos preservan
el SDK actual de Expo sin agregar una excepción de auditoría para Zod.
El servidor externo opcional `expo-mcp` no se instala ni se ejercita. Revisá el
override cuando Expo declare un rango de Zod parcheado; mantené los chequeos de
compatibilidad hasta que sus consumidores se verifiquen contra ese reemplazo.
El lockfile también mantiene la dependencia Undici de jsdom en el release parcheado
**8.12.3**, dentro de su rango soportado existente; no se necesita ninguna excepción
de auditoría.

La misma instalación en la raíz aplica reparaciones fijadas del ciclo de vida del
selector de imágenes de Android. Recompilá el APK nativo después de instalarlas; las
actualizaciones solo de JavaScript no pueden reemplazar el código nativo del launcher.
Los parches se definen en `scripts/native-picker-patches.mjs`.

El login, el registro, la solicitud de recuperación de contraseña y el restablecimiento de contraseña de Web y Mobile llaman a sus contratos aprobados de Users a través del Gateway configurado. La prueba de recuperación se lee del fragmento del link del email, se elimina de la navegación de la plataforma, se mantiene solo en memoria y nunca crea una sesión después del restablecimiento. Mobile solicita la entrega del refresh token en el cuerpo de la respuesta, guarda el refresh token en el almacenamiento seguro nativo, restaura y renueva la sesión a través del Gateway, y lo revoca antes del logout local. El email abre Web en `/password-recovery`; esa página puede pasar explícitamente la prueba a Mobile mediante `discordia://reset-password`. La aceptación del traspaso en un dispositivo físico sigue pendiente. Cada aplicación en ejecución tiene su propia sesión de UI; compartir código fuente no sincroniza sesiones entre dispositivos.

El registro normalmente activa la sesión devuelta por `POST /api/v1/users`. Si esa
solicitud específica recibe un `504` del Gateway, el cliente compartido trata su
resultado como incierto y hace exactamente una solicitud de login con el email y la
contraseña enviados y la entrega existente de la plataforma por cookie o por cuerpo
de respuesta. Acepta la recuperación solo después de validar la nueva sesión completa
y nunca repite el registro. Un login de recuperación fallido o malformado no deja
ninguna sesión activa y presenta `registration_uncertain`, que le indica a la persona
que intente hacer login antes de volver a registrarse.
Otros resultados `5xx` no disparan la recuperación; `409 email_in_use` y los
resultados de validación `422` existentes conservan su significado. La sesión
original commiteada, si la hubo, no se puede recuperar porque sus credenciales nunca
llegaron al cliente.

Después del login, el registro o la restauración de la sesión, ambos clientes leen el perfil autenticado y usan su nombre autoritativo como etiqueta visible de la cuenta. Si esa lectura del perfil no está disponible temporalmente, la sesión válida sigue siendo usable con su etiqueta existente.

Web (Tu cuenta → Perfil) y Android (Vos) muestran el perfil propio como un resumen de solo lectura antes de editarlo: foto, nombre, estado de actividad, estado personalizado, descripción y la fecha de registro como "Miembro desde". `useOwnProfile` de Shared mantiene en pantalla el último perfil confirmado mientras se vuelve a leer y muestra un perfil guardado de inmediato; `getOwnActivityLabel` nombra una preferencia manual (No molestar, Invisible) y, si no hay ninguna, la presencia efectiva. "Editar perfil" abre el editor, y un guardado confirmado vuelve al resumen con un toast de éxito. No se agrega ningún contrato del Gateway, dependencia, variable de entorno ni migración.

La recarga/el inicio espera la validación de la sesión. Si el chequeo no está
disponible, Web y Android conservan sus datos de restauración guardados y ofrecen
**Reintentar** sin abrir pantallas protegidas. Las credenciales rechazadas siguen
requiriendo login. Ver la
[decisión breve de restauración de sesión](docs/adr/0029-session-restoration-after-outages.md).

Una sesión que expira o se revoca durante el uso se detecta en la siguiente llamada
de una funcionalidad: un `401 invalid_session` del Gateway renueva una vez y repite la
solicitud, y una credencial rechazada abre el login con "Tu sesión expiró…" y
después devuelve al mismo usuario al canal de texto abierto y a su borrador. Ver la
[decisión de expiración de sesión](docs/adr/0030-session-expiry-during-use.md).

Android puede registrar un PIN vinculado al dispositivo desde el perfil autenticado
y luego crear la sesión ordinaria de Mobile sin enviar email ni contraseña. La
credencial opaca del dispositivo se guarda bajo una clave de SecureStore separada de
la sesión de refresh; el PIN y el access token nunca se persisten. Users sigue siendo
la autoridad para los intentos fallidos y el bloqueo, mientras que un almacenamiento
local ausente o corrupto vuelve al login completo.
Ver la [interacción del PIN y su límite de seguridad](docs/pin-access.md).

Web y Android pueden activar 2FA con TOTP desde Perfil / Seguridad y completar el
login con contraseña usando un autenticador o un código de recuperación de un solo
uso. Una respuesta de contraseña que requiere 2FA nunca activa una sesión. El
material de aprovisionamiento, los códigos y el challenge opaco quedan solo en el
flujo montado; las matrices QR se generan localmente y siempre hay disponible una
clave manual seleccionable. Ver la
[interacción de 2FA y su límite de seguridad](docs/two-factor-authentication.md).

La creación de servidores, la navegación al detalle del servidor y el descubrimiento
paginado de miembros en Web y Mobile conservan la membresía independientemente de la
visibilidad de los canales. Servers devuelve arrays vacíos de categorías/canales sin
`view_channels` ni bypass de owner/admin. Watches dedicados por WebSocket del Gateway,
autorizados por membresía, refrescan las pantallas de detalle y de canal después de
invalidaciones de roles sin polling, incluida la restauración desde cero roles. Ver
el [contrato de navegación](../discordia-infra/docs/contracts/server-navigation-v1.md).

La creación de servidores, la navegación y las listas paginadas de servidores de
miembros usan contratos protegidos de Servers a través del Gateway. La creación
admite la carga opcional de un ícono; las solicitudes sin ícono mantienen el contrato
JSON existente, mientras que los archivos seleccionados usan multipart a través del
mismo adaptador. Las URL de íconos devueltas aparecen en la navegación y el detalle
del servidor.

Los paneles de transferencia de propiedad de Web y Android consumen el contrato
autenticado existente de Servers a través del Gateway. Muestran la membresía del
owner, permiten seleccionar solo membresías actuales del roster, requieren un segundo
paso de confirmación antes de proponer y mantienen explícitas las mutaciones inciertas
en lugar de reenviarlas automáticamente.
Un miembro al que se le ofrece un servidor lo ve en un banner arriba del espacio de
trabajo, con Aceptar y Rechazar, sin abrir la configuración de ese servidor: un owner
compartido a nivel de sesión lee la solicitud pendiente de cada servidor listado al
iniciar sesión y después sigue `server.ownership_transfer.changed`.
Servers sigue siendo la autoridad de autorización. Ver la [guía de transferencia de propiedad](docs/ownership-transfers.md)
para las rutas, la regla de encarnación de membresía, la lectura pendiente que no
revela información, los límites del descubrimiento de ofertas y el traspaso a
Verificación.

La eliminación por parte del owner en Web y Android usa la sección de peligro de la
gestión, la confirmación del owner actual y del nombre tipeado, la recuperación de
cuenta solo por UUID y el retiro acotado del espacio de trabajo. Aceptada/pendiente y
la purga completada siguen siendo estados separados. Ver la
[guía de UI de eliminación](docs/server-deletion-ui.md) para el ciclo de vida, el
almacenamiento, los chequeos y el registro separado de aceptación en navegador/Android.

La [API acordada de eliminación por el owner](../discordia-servers/docs/adr/0008-server-deletion-events.md#api-de-owner-v1)
define la confirmación explícita del owner, una operación estable con una revisión sin
pérdida y la recuperación del estado por parte del solicitante o del staff actual
después de la remoción de la membresía. Las rutas del backend requieren DIS-310.
Shared implementa la capacidad opcional `ServersAdapter.deletion` y
`useServerDeletion`, incluidas las referencias de recuperación guardadas antes del
POST y el filtrado terminal acotado al login en los owners de recursos existentes. El
[contrato compartido del ciclo de vida de eliminación](docs/adr/0018-server-deletion-client-lifecycle.md)
define estas interfaces y el límite de limpieza. Los controles de ambas plataformas,
los almacenes concretos de recuperación, el ruteo y los efectos sobre medios siguen la
[guía de UI de eliminación](docs/server-deletion-ui.md); los adaptadores mock
existentes pueden omitir la eliminación.
La eliminación local aceptada sigue siendo distinta de la purga remota completada, y
las respuestas inciertas se deben reconciliar mediante recuperación de solo lectura,
sin reintentos destructivos automáticos.

Los tipos de roles, la validación, el adaptador del Gateway, el helper de combinación
para mostrar el catálogo y los hooks de Shared soportan catálogos de roles, creación
de roles, selección para futuras incorporaciones, listado de solo lectura de miembros
por rol, reemplazo explícito completo de permisos, solicitudes de eliminación de roles
no predeterminados seleccionados y gestión de roles de miembros para encarnaciones de
membresía existentes. Shared también consume el catálogo versionado de roles de
Servers y su comando de reordenamiento relativo. Web y Android exponen controles
confirmados de Subir/Bajar, mantienen visible el orden confirmado y reconcilian
confirmaciones, conflictos y resultados inciertos con lecturas nuevas en lugar de
persistir o reproducir un orden local. Los hooks de gestión de miembros descubren a
los miembros actuales, leen los IDs de roles asignados de los miembros seleccionados y
la presentación de permisos a nivel servidor de Servers, y otorgan o quitan roles a
través del Gateway. Web y Android proveen los paneles de roles existentes y paneles
separados de catálogo, roles de miembros y rol predeterminado desde el detalle del
servidor; cada plataforma es owner de sus pantallas, su navegación y su presentación.
La búsqueda inversa de un rol a sus miembros asignados sigue siendo de solo lectura;
el flujo separado de miembros actuales asigna o quita un rol por vez. La configuración
del rol predeterminado ofrece opciones accesibles, guardado explícito, refresco y
paginación; confirma el marcador actual después de una lectura y reconcilia los
resultados inciertos con lecturas en lugar de reenviar una mutación.
Cambiar el predeterminado afecta las incorporaciones futuras, no las asignaciones
existentes. La configuración del rol predeterminado no tiene acción de eliminación.
Los paneles de roles ofrecen confirmación por nombre exacto para la eliminación de
roles no predeterminados y mantienen explícitos la solicitud con UUID/versión
capturados, el filtrado acumulado de lo confirmado y los resultados inciertos mediante
el hook `useRoleDeletionPresentation` de Shared. La aceptación en ejecución del rol
predeterminado pasó anteriormente en un navegador y en un emulador Pixel Tablet
(Android 15/API 35); la revalidación en ejecución separada de esa configuración está
pendiente, y los chequeos en dispositivo físico y con TalkBack hablado siguen sin
verificarse. Ver la [guía compartida de roles](docs/roles-shared.md) para los
contratos y los flujos de recuperación, las
[entradas y resultados de aceptación contra el Gateway real](docs/roles-shared.md#real-gateway-acceptance),
y la [guía de UI de roles](docs/roles-ui.md) para el comportamiento de los paneles y la
evidencia de aceptación. Desde la raíz del repositorio de la App, ejecutá
`bash scripts/assert-role-gateway-contract.sh ENV_FILE COMPOSE_FILE SERVERS_REPOSITORY`
con el checkout de Servers compatible con DIS-64 seleccionado como tercer argumento.
Con tres argumentos, el runner selecciona su suite predeterminada `catalog` (o podés
pasar `catalog` como cuarto): combina la aceptación del catálogo versionado, el orden
jerárquico, la creación, el predeterminado, los permisos
y la eliminación con el descubrimiento de miembros actuales de DIS-183, la paginación
de asignaciones y los casos de cambio de pares. La suite opcional `members` es la
aceptación separada del listado de miembros por rol de DIS-194; no selecciona la
cobertura de gestión de miembros de DIS-183.

DIS-265 pasó la Verificación 13 local el 2026-10-01. La validación de la App pasó
con Node 22.22.3/npm 11.19.0: Shared 323 tests (89.57% de cobertura), Web 99
(88.56%), Mobile 90, lint, typecheck y los exports de Web y de Android/iOS.
El build de Docker de Web pasó. El APK de release de Android recompilado pasó
AC1–AC4 en Android 16/API 36 con React Compiler y Hermes habilitados, incluidas la
creación con PNG/JPEG/WebP, la persistencia del ícono después de reiniciar, las
iniciales sin ícono, el rechazo de archivos inválidos y la falla del proveedor con
snapshots de base de datos sin cambios.
El adaptador nativo ahora usa objetos File de Expo compatibles con el fetch de Expo 57;
el selector valida los assets originales sin invocar el recortador nativo inseguro.
Ver la [evidencia de aceptación de servidores](docs/servers-ui.md) para la identidad
del APK, los chequeos y los límites. Los chequeos en dispositivo físico, en producción
y de CI remoto siguen siendo separados.

La creación de canales en Web y Mobile usa el contrato de DIS-121 ya mergeado a través
del mismo adaptador protegido del Gateway. Ambos clientes soportan metadatos de
texto/voz y refrescan la navegación del servidor después de la creación. Web y
Android físico tienen evidencia local integrada a través del Gateway y Servers. Ver
`docs/channels-ui.md`.

La organización por categorías en Web y Mobile usa el contrato de Servers de DIS-221 a
través de ese mismo adaptador. La navegación muestra primero la categoría sintética
**General** y después las categorías persistidas en el orden de Servers. Los miembros
con la capacidad de gestión actual pueden crear categorías, mover un canal con su
versión observada o devolverlo a General; Servers vuelve a autorizar cada mutación.
La navegación rechaza una colección de categorías ausente o un canal que referencia
una categoría desconocida, para que una respuesta incompleta no pueda ocultar canales
en silencio. Hay cobertura automatizada de los clientes; la persistencia después de
recargar todavía necesita aceptación integrada Gateway → Servers y en Android físico.
Ver `docs/channels-ui.md`.

La eliminación de canales en Web y Mobile usa el contrato de confirmación por nombre
de Servers a través del adaptador compartido del Gateway. Ambos quitan de la
navegación una eliminación confirmada; la purga posterior sigue siendo asíncrona.
Mobile todavía necesita verificación en Android físico para este flujo. Ver
`docs/adr/0001-channel-deletion-ui.md` y
`docs/adr/0002-channel-deletion-mobile.md`.

La gestión de invitaciones en Web y Mobile consume DIS-124 a través del Gateway:
duración y límites de uso opcionales, un link de un solo uso, metadatos gestionables
paginados y revocación confirmada. Web copia el link; Mobile muestra texto
seleccionable y abre la hoja nativa de compartir sin guardar el bearer. El backend
debe configurar su URL de aterrizaje de invitaciones. La unión en Web y Mobile usa el
flujo de canje de DIS-128/DIS-129.
La unión local a través del Gateway pasó en Web y en un APK recompilado en un
emulador Android 16/API 36; la aceptación en Android físico sigue pendiente. Leé
[las decisiones y el recorrido](docs/invitations-decisions.md) para el límite de
auth/sesión, el manejo de secretos, las decisiones sobre reintentos y las
limitaciones actuales.

Web y Mobile exponen pantallas de conversación de canales de texto usando el contrato
compartido de validación de mensajes, ordenamiento y deduplicación entre
confirmaciones y broadcasts. Web y Mobile usan por defecto adaptadores reales de `/ws`
del Gateway. Web ofrece `discordia.auth.v1` y `discordia.jwt.<access-token>` como
subprotocolos ordenados; el Gateway quita la credencial y selecciona solo el protocolo
fijo. El cliente nativo usa el header bearer. El adaptador compartido de socket se
suscribe después de que Communications informa `connected`, envía mensajes con IDs de
cliente estables y preserva los borradores después de fallas sin confirmación.
Mobile obtiene los IDs de `randomUUID()` nativo de Expo Crypto; el valor por defecto
compartido del navegador se mantiene para Web. Cada intento de socket se aborta al
desmontar, al cambiar de canal, al reintentar o ante una falla terminal. Los errores
de validación dejan la conexión usable para un borrador corregido; el acceso
prohibido es terminal y deshabilita el compositor. Si Communications envía
`message_ack` antes de `delivery_unavailable`, ambos clientes mantienen visible el
mensaje confirmado. Ese error no tiene ID de mensaje y también informa fallas de
suscripción o de stream, así que la app cierra la conexión y muestra un feedback
neutral; un envío distinto que espera confirmación conserva su borrador y su ID de
cliente como inciertos a través de la reconexión. `connected` informa solo que el
socket está listo; Communications sigue siendo la autoridad sobre el acceso al canal.
Ambos clientes conservan fixtures inyectables para tests y leen el historial protegido
a través del Gateway, pidiendo el replay desde la última secuencia contigua. La
primera lectura del historial espera la confirmación `subscribed` de Communications,
que se envía solo después de la admisión al canal y la recuperación, para descartar
un hueco.
El 2026-09-28, `npm run validate` terminó con código 0 (Shared 282 tests, Web 83,
Mobile 64; formato, lint, typechecks, cobertura, build de Web y exports de
Android/iOS). Dos clientes de navegador intercambiaron mensajes en vivo a través del
Gateway, Servers y dos instancias de Communications reales. La recarga preservó el
historial. Después de reiniciar el Gateway, la reconexión recuperó un mensaje perdido
conservando el borrador.
Un cliente nativo con bearer entregó mensajes a Web y verificó el reintento
idempotente, el contenido inválido, la suscripción denegada y el historial autorizado.
La aceptación en Android físico sigue pendiente; una prueba con bearer y los exports
de Expo no prueban el comportamiento en el dispositivo.

Las reacciones a mensajes de canal de Shared exponen resúmenes confirmados, una paleta
de doce emojis más las reacciones existentes del mensaje, comandos de estado deseado y
recuperación del historial. Web y Android proveen controles de reacciones. Ver la
[interfaz compartida y el traspaso a las plataformas](docs/message-reactions.md).

Web y Android gestionan los emojis personalizados del servidor en la configuración del
servidor, en Emojis (los controles visibles siguen el `can_manage` de Servers),
renderizan los tokens de mensaje `<:name:uuid>` desde el catálogo actual con
`:name:` como alternativa, insertan tokens desde el compositor y ofrecen reacciones
personalizadas. Ver [emojis personalizados](docs/custom-emojis.md).

Web y Android ofrecen la eliminación confirmada de mensajes propios y la eliminación
de mensajes ajenos cuando la navegación de Servers provee la indicación de moderación.
Shared usa el socket existente del Gateway, preserva los borradores del compositor y
reconcilia los mensajes históricos faltantes después de reconectar sin inventar
tombstones del backend. Communications vuelve a autorizar cada comando. Ver
[eliminación de mensajes](docs/message-deletion.md) para los errores, la
recuperación, los controles accesibles y la aceptación en ejecución.

Web y Android mantienen un canal legible y deshabilitan su compositor cuando la
navegación de Servers indica que el miembro no puede escribir ahí:
`can_send_messages: false` en el canal, con `mute_expires_at` cuando la causa es un
silenciamiento activo. El compositor muestra entonces "No podés escribir en este
canal." o "Estás silenciado hasta" el plazo como hora corta en `es-AR` (con la fecha
cuando el silenciamiento termina otro día). Shared mapea los campos a
`canSendMessages` y `muteExpiresAt`; un campo ausente significa que el miembro puede
escribir, y uno presente pero malformado rechaza la respuesta. La indicación no es
una concesión de permiso: Communications autoriza cada envío, y un envío rechazado
sigue informando "No tenés permiso para enviar mensajes en este canal.". La navegación
se vuelve a leer ante el evento `server.member.mute_updated` del propio miembro, cuando
pasa el plazo conocido, y ante la invalidación de navegación existente por cambios de
roles y de reglas de canal, así que el compositor se actualiza sin recargar.

Web y Android permiten que un usuario confirme un bloqueo o desbloqueo cuyo owner es
Users desde el autor existente de un mensaje del servidor o desde un participante de
una conversación directa, y que lo revierta desde la lista de bloqueos propios en el
perfil. Shared usa el Gateway, vuelve a leer después de cada mutación, descarta el
estado ante cambios de sesión y nunca guarda una lista de bloqueos divergente. El
historial de mensajes confirmado sigue visible porque la política se aplica solo a
nuevos contactos privados. Communications provee una denegación neutral de contacto
no disponible sin revelar quién bloqueó a quién, y los envíos directos rechazados
conservan su borrador. Ver [bloqueo de usuarios](docs/user-blocking.md) para el
contrato, la interacción accesible y la verificación contra los servicios reales.

Los canales de voz de Web ofrecen una unión explícita. El navegador usa su access
token en memoria para `/ws` del Gateway, espera la admisión a la sala por parte de
Communications e intercambia audio WebRTC directamente con los demás pares. Cierra
las conexiones entre pares y las pistas del micrófono al colgar explícitamente, al
unirse a otro canal de voz, al salir del espacio de trabajo/la sesión, ante una
denegación o ante una desconexión. La navegación entre canales/servidores conserva la
llamada activa. La configuración
de pares usa un servidor STUN público y ningún relay TURN. Un chequeo local con dos
procesos separados de Chrome y micrófonos sintéticos confirmó paquetes de audio
bidireccionales y la limpieza de pistas al navegar; falta comprobar la escucha con
dispositivos reales.
Ver [la decisión de voz de Web](docs/adr/0011-web-voice-client.md).
La voz local necesita el Gateway, Users, Servers con `connect_voice`, Communications,
RabbitMQ y el permiso de micrófono del navegador. Levantá el stack desde
`discordia-infra`; usá HTTPS/WSS fuera del desarrollo en loopback.

Web y Android ofrecen silenciar/reactivar el micrófono propio sin salir de la llamada.
Las pistas salientes cambian de inmediato; la confirmación del servidor y los rosters
de participantes informan el anuncio por separado. El reintento conserva la elección
local y el audio entrante; volver a unirse explícitamente dentro de la pantalla
empieza con esa elección. Ambas instancias de Communications necesitan el contrato de
DIS-204. Ver [control y verificación](docs/voice-microphone.md)
y el [ADR 0015](docs/adr/0015-own-microphone-control.md).

Ambos clientes ofrecen silenciar localmente a un participante sin cambiar al emisor ni
el login. Ver [controles de reproducción local](docs/local-voice-audio.md) y el
[ADR 0016](docs/adr/0016-local-participant-audio.md).

Ambos clientes ofrecen salir explícitamente y cancelar una unión pendiente sin salir
de la pantalla del canal ni terminar el login. Ver [comportamiento de salida](docs/voice-departure.md)
y el [ADR 0014](docs/adr/0014-explicit-voice-departure.md).

La voz de Android usa el mismo protocolo de sala mediante el handshake nativo con bearer.
Requiere un development build con WebRTC nativo y permiso de micrófono;
Expo Go no puede ejecutar voz. La sala sobrevive a los cambios de pestaña y de panel dentro de la app; salir de la pantalla (segundo plano o bloqueo) la abandona, y volver requiere unirse explícitamente.
La aceptación audible Android–Android / Web–Android sigue pendiente. Ver
[integración de Android con el backend](apps/mobile/docs/backend-integration.md#voice-and-calls) y
[la decisión de Android](docs/adr/0012-android-voice-client.md).

El [contrato compartido de video](docs/voice-video-contract.md) prepara carriles
independientes de cámara/pantalla y el estado de visualización de los pares en ambos
adaptadores de voz. Preserva el audio y no agrega ningún comando de backend. Los
clientes Web y Android reconstruidos no capturan ni renderizan video de cámara ni de
pantalla; los ADR
[0022](docs/adr/0022-independent-video-sources.md),
[0023](docs/adr/0023-web-camera.md), [0026](docs/adr/0026-web-screen-sharing.md) y
[0027](docs/adr/0027-android-screen-sharing.md) registran la implementación anterior.

Web y Android muestran participantes por canal de voz en la navegación del
servidor, sin iniciar una llamada. Véanse el [flujo y comprobación](docs/voice-presence.md)
y el [ADR del cliente](docs/adr/0013-voice-presence-navigation.md).

Los badges de no leídos de Web y Mobile comparten un único `NotificationSessionProvider`
montado por encima de la navegación de rutas. Es owner de un único feed estable de
`/ws` del Gateway para la sesión autenticada, conserva los alcances de servidor
representados a través de las transiciones entre lista, detalle y conversación, y
cancela el feed cuando la sesión termina o cambia. La renovación del access token
permite brevemente que un feed de reemplazo quede listo y reconcilie snapshots antes
de que se cierre el feed anterior. Mobile suspende el feed en segundo plano y se vuelve
a suscribir cuando la app vuelve al primer plano.

El feed lleva solo controles de invalidación y recuperación. El snapshot HTTP
existente de servidor de Notifications a través del Gateway sigue siendo la única
fuente para los valores de los badges de servidor y de canal de texto; la actividad de
mensajes y los contadores del feed nunca determinan el estado de no leído. Una línea de
base sigue al `notification.ready.v1` correspondiente, y un cambio durante la lectura
de un snapshot recibe un único seguimiento serializado. Las fallas transitorias
mantienen visible el último snapshot como desactualizado. Una denegación confirmada o
una autorización incierta del proveedor oculta los badges afectados.
El feedback de carga, desactualización, recuperación y error se mantiene separado de la
navegación del servidor, con recuperación automática al recuperar el foco/reconectar y
sin un loop de GET de no leídos disparado por temporizador.

Un control de recuperación recibe ACK al ser recibido y después se reconcilia mediante
snapshots para sus alcances seleccionados; el ACK no significa que esas lecturas
estén completas. Un nuevo control de recuperación no solicita por sí mismo otra
resincronización, salvo que su secuencia revele un hueco real de entrega. El cliente
solicita la resincronización cuando sus propias observaciones de entrega o de
checkpoint revelan un intervalo faltante. Una recuperación normal se asienta después
de que los snapshots seleccionados cubren el objetivo y un checkpoint sano y reciente
confirma la salud de la entrega. Un intervalo observado de fuente no sana mantiene sus
barreras de snapshot inicial y final hasta que se completa la pasada final sobre todos
los alcances. Los heartbeats sanos en reposo no causan GET de no leídos.

El cliente mantiene los campos existentes del snapshot y las direcciones del Gateway.
DIS-274 no agrega variables de entorno ni migraciones a la App. Los tests de la App
ejercitan el parseo, las condiciones de carrera de la sesión, la recuperación, el ciclo
de vida y el comportamiento de los indicadores; no prueban la entrega del servicio al
dispositivo. La aceptación en ejecución de DIS-274 debe identificar el navegador o
dispositivo probado y la entrada de build/código fuente de la App. Este gate
específico sigue separado de la aceptación integrada de plataforma, voz y latencia
general de DIS-273. Ver las guías de
[Web](apps/web/docs/backend-integration.md)
y de [Mobile](apps/mobile/docs/backend-integration.md), la
[decisión sobre no leídos](docs/adr/0006-web-unread-indicators.md) y el
[contrato canónico de no leídos](../discordia-infra/docs/contracts/unread-notifications-v1.md).

## Mensajes directos

Web y Android exponen adjuntos de mensajes en los compositores de canales y de mensajes
directos, con carga/descarga autenticada a través del Gateway, IDs de reintento
estables y preparación de los bytes originales en Web/Android. Las imágenes se
renderizan inline; los archivos se pueden descargar en Web o abrir/compartir en Android.
Ver [lógica y verificación de adjuntos](docs/message-attachments.md).

Web y Android usan un owner de sesión de Shared para las conversaciones por mensaje
directo, la entrega en vivo por el Gateway y la recuperación durable, independiente de
la navegación de servidores.
Ver [el contrato de cliente mantenido](docs/direct-messages.md) para la readiness, la
paginación fija hasta un punto, los envíos inciertos estables, la integración con el
bloqueo de usuarios, el ciclo de vida y la verificación.
No se requiere ninguna variable de entorno, dependencia ni migración nueva de la App.

## Lógica compartida y UI de cada plataforma

Agregá las reglas de negocio, los servicios, los tipos y el comportamiento con estado de los formularios en `packages/shared/src`. Ambas UI usan los mismos hooks de login, registro, recuperación y restablecimiento. Solo vinculan campos, muestran feedback y navegan. Inicio lee el store compartido de la sesión; el logout borra tanto el usuario como cualquier token del Gateway.

El estado de un formulario de login nuevo empieza con los campos de email y contraseña
vacíos. Las indicaciones existentes de autocompletado del navegador y nativas se
mantienen en los campos de la plataforma; que un gestor de contraseñas o el sistema
operativo los complete lo controla esa plataforma y queda fuera de la garantía de
estado inicial de la app.

Mantené los eventos del DOM, el historial del navegador, los controles nativos, los permisos, los estilos y el ruteo dentro de la aplicación correspondiente. El código de Shared no debe importar React DOM, React Native ni Expo Router, ni leer variables de entorno de la plataforma. Las dependencias de animación de Expo están fijadas en las versiones incluidas en su SDK para evitar módulos nativos incompatibles. React es una peer dependency del paquete compartido; ambas apps usan la versión 19.2.3 de React, compatible con Expo.

`createGatewaySessionClient`, `createGatewayLogin` y `createGatewayRegistration` requieren una elección explícita de entrega: `cookie` para Web, `body` para Mobile. Las respuestas con cookie no deben exponer un refresh token; las respuestas con body deben incluir uno. El login y el registro de Mobile usan el contrato body y nunca persisten el access token de vida corta. La configuración de la plataforma lee `VITE_API_BASE_URL` o `EXPO_PUBLIC_API_BASE_URL`; son valores públicos, nunca secretos.

## Chequeos y builds

Los paneles de roles de Web y Android implementan la eliminación con confirmación por
nombre exacto, selección por UUID/versión, controles pendientes, recuperación, filtrado
de snapshots y retiro del alcance usando el hook `useRoleDeletionPresentation` de
Shared. La validación completa y la auditoría de dependencias pasaron; la recuperación
se observó en el runtime de Web reconstruido y en el APK de release instalado en un
emulador Android 16/API 36. Ver el
[traspaso de tests](docs/role-deletion-tests.md) para las identidades de código
fuente/artefactos y la tabla de evidencia por plataforma, incluido el comportamiento no
verificado de TalkBack hablado.
La excepción del emulador de DIS-192 no cambia los requisitos de dispositivo de otras funcionalidades.

```sh
npm run validate
npm run build:web
npm run build:mobile
```

`validate` ejecuta el formato, lint, TypeScript, los tests con cobertura, el build de Web y los exports de bundles de Android/iOS. Los umbrales de cobertura de Shared y Web son del 70%. El export del bundle nativo no es un build de APK ni un test en dispositivo; Android es el destino de entrega requerido e iOS sigue siendo opcional.

Para compilar el contenedor de Web, usá la raíz de este repositorio como contexto:

```sh
docker build -f apps/web/Dockerfile --build-arg VITE_API_BASE_URL=http://localhost:18006 -t discordia-web .
```

Web y Mobile siguen siendo salidas de build separadas y se pueden entregar de forma independiente. Ver el directorio `docs` de cada aplicación para las referencias de diseño y las restricciones de integración con el Gateway. Esta reorganización no resuelve las brechas existentes de integración con el backend.

## APK de Android

El workflow `Android APK` (`.github/workflows/android-apk.yml`) compila el APK
autónomo en GitHub Actions con el mismo builder `apps/mobile/Dockerfile.local` que usa
`scripts/local-up.sh` de Infra, y lo publica:

- **Release publicado.** Publicar un release de GitHub adjunta
  `discordia-android-<tag>.apk`, su `.sha256` y `build-info.json` a ese release.
- **Ejecución manual.** **Actions → Android APK → Run workflow** sube los mismos tres
  archivos, nombrados según el commit, como el artefacto de workflow
  `discordia-android-apk` durante 30 días.

Configuralo en **Settings → Secrets and variables → Actions → Variables**. Estos
valores se compilan dentro del APK, así que son variables y nunca secretos:

| Variable                   | Requerida | Propósito                                                                                                                                               |
| -------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ANDROID_API_BASE_URL`     | Sí        | Origen HTTPS sin credenciales del Gateway deployado, sin ruta. La ejecución falla antes de compilar cuando no es HTTPS.                                 |
| `ANDROID_GOOGLE_CLIENT_ID` | No        | ID público del cliente OAuth Web que se pasa como `EXPO_PUBLIC_GOOGLE_CLIENT_ID`. Vacío oculta el login con Google, como en el APK de testing local.    |
| `ANDROID_ICE_SERVERS`      | No        | JSON de servidores ICE que se pasa como `EXPO_PUBLIC_ICE_SERVERS`, con el mismo formato que `VITE_ICE_SERVERS` de Web. Vacío deja solo el STUN público. |

El workflow le pasa `ANDROID_API_BASE_URL` al builder como `EXPO_PUBLIC_API_RENDER_URL`.
`scripts/build-local-android.mjs` rechaza cualquier cosa que no sea un origen HTTPS
pelado, y falla salvo que el APK lleve la política de red que permite tráfico en texto
plano solo hacia `localhost`. El APK publicado es el mismo build que el local: también
incluye `http://localhost:18006` y muestra el selector de servidor al iniciar sesión,
que llega a un stack local solo mediante `adb reverse`. `build-info.json` registra
ambos orígenes, la revisión del código fuente, `signing` y `push_notifications` de cada APK.

Límites del APK publicado:

- **Firma de debug.** La variante release se firma con la clave de debug del proyecto
  Android generado (`"signing": "local-testing-only"`), no con una clave de release. Se
  instala solo como APK por sideload: habilitá la instalación desde orígenes
  desconocidos; no se puede subir a Google Play. Un build firmado para release
  necesitaría un keystore privado guardado fuera de Git, secretos del repositorio para
  el keystore, su contraseña, el alias de la clave y la contraseña de la clave, un
  `signingConfig` de release en el proyecto Gradle generado alimentado con esos valores
  (por ejemplo, mediante un config plugin de Expo) y un paso del workflow que los monte
  como secretos de BuildKit. Cambiar el certificado de firma requiere desinstalar
  primero el APK firmado con debug y registrar el nuevo SHA-1 en el cliente OAuth de
  Android de Google.
- **Sin notificaciones push.** El workflow no provee un `google-services.json` de
  Firebase, así que `push_notifications` es `false` y la app oculta sus controles de
  push. Proveerlo seguiría el secreto de BuildKit `google_services` y el argumento
  `GOOGLE_SERVICES_SHA256` que el Dockerfile ya acepta.
- **Solo STUN público.** `EXPO_PUBLIC_ICE_SERVERS` no es un argumento de build del
  Dockerfile, así que la voz y las llamadas usan STUN público sin un relay TURN.

El workflow se validó con actionlint pero, al 2026-12-04, no se ejecutó en GitHub
Actions. La [guía de deploy](../discordia-infra/docs/deployment.md#apk-de-android) de Infra
explica dónde encaja el APK en un release.

## Origen de la migración

Copiado de los working trees locales `demo/DIS-21-web-mock` y `demo/DIS-21-mobile-mock`. Los repositorios originales y su historial de Git siguen separados y sin cambios. Este repositorio no contiene repositorios de código fuente anidados.

Ver el [historial de la migración](docs/migration-history.md) para los branches de issues existentes, sus dependencias y las revisiones del código fuente.

La resolución de dependencias usa npm 11.19.0 porque npm 10 puede fallar al resolver los peers opcionales de Vitest ([issue de npm](https://github.com/npm/cli/issues/9960)). Para agregar o actualizar dependencias sin cambiar el npm instalado globalmente, usá `npx --yes npm@11.19.0 install`.

## Login con Google

Web y Android intercambian opcionalmente una prueba de Google vinculada a un nonce por
la sesión existente de Discordia. Configurá `VITE_GOOGLE_CLIENT_ID` o
`EXPO_PUBLIC_GOOGLE_CLIENT_ID` con el mismo ID público del cliente OAuth Web
configurado en Users. Vacío oculta la acción de Google. La primera vinculación
confirma la contraseña existente de Discordia; la pantalla normal de recuperación
puede establecer la primera contraseña de una cuenta solo con Google.
Ver la [decisión de los clientes](docs/adr/0019-google-login-clients.md) y la
[configuración del proveedor](../discordia-users/docs/google-login.md). Las
dependencias nativas requieren recompilar Android y registrar el paquete/la huella de
firma; los exports de bundles no prueban la aceptación de Google en el dispositivo.

## Métricas de administración del servidor

Web y Android exponen Métricas dentro de la sección de administración de cada servidor
para los owners actuales y los administradores explícitos. Shared es owner de las
lecturas validadas del Gateway, los borradores de fechas UTC, la cancelación, la
cobertura y las observaciones de actividad en primer plano; cada plataforma es owner
de las barras, los valores diarios accesibles y los bindings del ciclo de vida. La
ausencia de `can_view_metrics` significa false. El historial desconocido nunca se
presenta como cero. Ver el
[contrato de métricas del servidor](../discordia-infra/docs/contracts/server-metrics-v1.md).
Ver las métricas no agrega ninguna dependencia, migración ni variable de entorno.

### Exportar las métricas del servidor

En **Administración → Métricas**, elegí y aplicá un período UTC, después seleccioná
**Exportar CSV** y confirmá. La confirmación nombra las fechas aplicadas; editar los
campos de fecha sin aplicarlos no cambia la exportación. Ambos owners se vuelven a
leer a través del Gateway con la autorización actual. Una lectura fallida de un owner
no produce ningún archivo y permite un reintento explícito. Los huecos históricos
siguen siendo exportables como conteos desconocidos con sus metadatos de cobertura.
Exportar no genera actividad.

El archivo contiene tres filas `period_total` y después una fila `daily` por métrica y
fecha UTC, en orden ascendente de fecha. El orden de las métricas es `active_members`,
`messages_sent`, `new_members`. Los miembros activos del período son usuarios
distintos en todo el intervalo y nunca se deben reconstruir sumando los usuarios
diarios. El período máximo de 90 días produce 273 filas de datos.

```csv
row_type,server_id,start_date,end_date,date,metric,count,complete,coverage_started_at,as_of
```

Las celdas `date` del resumen están vacías. Las celdas `count` desconocidas están
vacías; el cero conocido es `0`. `complete` preserva el indicador de cobertura del
owner (`true` o `false`), y cada métrica conserva su propio inicio de cobertura y su
timestamp de observación. Estas lecturas separadas de servicios no establecen un
snapshot compartido de base de datos. La fecha UTC actual describe la actividad
registrada hasta el momento. Los archivos usan UTF-8 con BOM, campos escapados
separados por comas y líneas CRLF. Los nombres de archivo contienen solo el UUID del
servidor y las fechas: `server-metrics_<server-id>_<start-date>_<end-date>.csv`.
No se incluye ninguna identidad de miembro, nombre de servidor, credencial ni detalle
del proveedor.

Web descarga un Blob local y libera su URL temporal después del envío.
Android escribe un adjunto en la cache privada de la app y abre la hoja nativa de
compartir con `text/csv`; descartarla no implica que se haya guardado o entregado.
La dependencia `expo-sharing` 57.0.24, solo de salida, requiere un APK recompilado.
No se agrega ningún permiso de almacenamiento, intent de compartir entrante, variable
de entorno ni migración. Los binarios nativos viejos no pueden recibir este módulo
mediante una actualización solo de JS.

La preparación se cancela ante cambios de alcance/sesión/período, pérdida de permiso,
salida de la sección o paso a segundo plano. Los resultados tardíos no pueden enviar
un archivo. Una vez que el usuario le entregó el adjunto a Android, el paso a segundo
plano normal de la hoja de compartir no lo borra; los destinatarios pueden leerlo
después. Los archivos que fallan antes del envío se eliminan de inmediato. Las
exportaciones posteriores podan los directorios de cache de esta funcionalidad con más
de 24 horas, excluyendo un traspaso activo; el sistema operativo puede desalojar la
cache antes. Las copias exportadas bajo control del usuario no se pueden recuperar
después de la pérdida de permiso.

```mermaid
flowchart LR
  Confirm[Confirmar el período UTC aplicado] --> Reads[Lecturas autorizadas nuevas al Gateway]
  Reads --> CSV[Serializador CSV de Shared]
  CSV --> Web[Descarga del navegador]
  CSV --> Android[Adjunto privado en cache]
  Android --> Share[Hoja de compartir de Android]
```

Ejecutá `npm run validate`, la auditoría de dependencias y el chequeo de la imagen de
runtime de Web. La aceptación en ejecución debe inspeccionar una descarga real del
navegador y un adjunto del APK de Android recompilado contra servicios de métricas de
Servers/Communications compatibles. Incluí la cancelación del consentimiento, la
denegación de permisos, las lecturas fallidas, el paso a segundo plano y el regreso,
el texto grande y la interacción accesible. Los exports de bundles por sí solos no
verifican un traspaso nativo.

## Gráfico de crecimiento de la membresía

El panel de métricas de administración incluye el total diario de miembros como un
gráfico de líneas en Web y Android, con los mismos controles de período UTC y valores
diarios accesibles. Su total es la membresía en la fecha final seleccionada, nunca la
suma de los conteos diarios. Hoy muestra la membresía hasta el momento; las fechas sin
cambios conservan el conteo anterior. Las fechas anteriores al seguimiento quedan no
disponibles y las líneas no unen el historial desconocido. Las respuestas más viejas
de Servers sin `total_members` muestran un feedback de funcionalidad no disponible.
Shared es owner de las lecturas validadas y de la limpieza de solicitudes/sesión; Web
usa SVG y Android usa vistas nativas, sin dependencias ni variables de entorno nuevas.
Deployá solo después de la migración `0013_member_growth` de Servers y del servicio
compatible.

## Preferencias personales de notificaciones

Web y Android ofrecen modos personales de actividad por servidor/canal de texto en configuración del servidor →
Notificaciones, incluida la herencia explícita por canal. Todo miembro actual puede acceder a estas
preferencias sin permiso de administración del servidor. Una relectura confirmada de la preferencia termina
el guardado incluso mientras se recupera la entrega en vivo; una escritura/lectura sin resolver libera los
controles después de diez segundos con feedback de incertidumbre y una acción explícita de refresco. Shared preserva los silenciamientos estrictos, los indicadores de no leídos y el ciclo de vida
existente de la sesión. Deployá Notifications V6 antes de exponer estos controles. No se agrega ninguna migración,
dependencia ni variable de entorno a la App. Ver el [contrato de Notifications](../discordia-notifications/docs/contracts/notification-preferences-v1.md).

## Notificaciones push

Android recibe avisos FCM sin contenido para menciones y mensajes directos mientras
la app no está en primer plano, con un interruptor **Notificaciones push** para toda la
cuenta en el destino Notificaciones. Web no tiene push: no registra ningún dispositivo
y no muestra el interruptor. Ver [notificaciones push](docs/push-notifications.md)
para la configuración de Firebase, el registro, el logout y la aceptación separada en
dispositivo.
Android toma la ruta `GOOGLE_SERVICES_JSON` en tiempo de build; un valor ausente oculta push.
Dependencia: `expo-notifications` (Android). Migraciones de la App: ninguna.

## Centro de notificaciones recientes

Web abre las notificaciones recientes desde el dock del usuario; Android tiene una pestaña Notificaciones. Shared combina
metadatos acotados de menciones recientes y de mensajes directos recibidos a través del Gateway, con acciones de
conversación directa y estados distintos de carga/error/vacío. El historial no cambia los no leídos ni las
preferencias de alertas.
Ver [la guía del historial en los clientes](docs/notification-history.md) para la cobertura de fuentes, la paginación
finita, el retiro ante login/segundo plano, el deploy y la aceptación separada en ejecución/dispositivo.
Migraciones de la App, nuevas variables de entorno y dependencias: ninguna. Notifications V7 y
Communications 0013 compatibles son prerrequisitos.

## Estado declarado de la plataforma

Web y Android usan `packages/shared/src/platformStatus` para lecturas autenticadas
validadas y un loop de polling en primer plano. El código de sesión existente es owner
de la renovación; los cambios de logout/login retiran las lecturas viejas. Los
detalles del estado muestran los avisos activos, los servicios afectados y la
paginación. Las lecturas fallidas preservan avisos marcados explícitamente como
desactualizados o muestran no disponible; nunca inventan un resultado sano. Las
actualizaciones ocurren al hacer login, al volver al primer plano o al renovar el token,
y 30 segundos después de cada lectura completada, con un plazo de 8 segundos por solicitud.

El [contrato compartido](../discordia-infra/docs/contracts/platform-status-v1.md) registra el flujo, la semántica de reintentos,
la precedencia de estados y el rollout coordinado. No se agregan variables de entorno.

### Salida de audio de llamadas privadas en Android

Las llamadas privadas exponen un interruptor personal Altavoz en Android. El módulo de
voz local existente selecciona el altavoz/auricular de comunicación y conserva la ruta
y el modo previos de Android para el cierre de la llamada. La selección nativa
confirmada controla el estado mostrado; las salidas no soportadas muestran un error
reintentable. Los APK viejos sin los métodos de ruteo muestran que se requiere una
actualización. Recompilá Android antes de la aceptación en dispositivo. El módulo
agrega el permiso normal MODIFY_AUDIO_SETTINGS; no se agrega ningún pedido de permiso
en tiempo de ejecución, dependencia, variable de entorno ni migración.
