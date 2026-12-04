> Traducción al español de [`0014-synchronous-internal-calls.md`](0014-synchronous-internal-calls.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0014: Llamadas internas sincrónicas entre servicios

- Estado: aceptada
- Fecha: 2026-12-04
- Registrada a posteriori: cada llamada de abajo ya existe en el código fuente. Este registro
  las enumera e indica, para cada una, el motivo que respaldan los repositorios. No
  describe una discusión mantenida en ese momento, y no cambia ningún comportamiento.

## Contexto

La materia hace que la comunicación entre servicios de backend sea asincrónica por defecto. Una
llamada sincrónica se permite cuando el flujo necesita una respuesta inmediata para completar la
operación que pidió el usuario, y cada una de esas llamadas debe justificarse en un ADR.
La [arquitectura del sistema](../system-architecture-es.md) enuncia la misma regla: HTTP sincrónico
solo cuando se requiere una decisión o un resultado inmediato de cara al usuario.

Los flujos asincrónicos están cubiertos por el [ADR 0013](0013-cross-service-consistency-es.md). Este
registro cubre el otro lado: cada endpoint `/internal/v1/*` de Users, Servers,
Communications y Notifications según `origin/main` al 2026-12-04. Hay catorce
endpoints y quince pares de llamador y llamado. Notifications no expone ninguno.

Registros anteriores ya justifican algunos de ellos de a uno; la tabla los cita.

## Decisión

Una llamada interna sincrónica se acepta cuando se cumplen las dos condiciones:

1. El llamador no puede completar una solicitud que un usuario está esperando sin la respuesta.
2. La respuesta es una decisión actual que solo puede dar el dueño, y actuar sobre una
   copia más vieja permitiría que alguien haga o vea algo que ya no tiene permitido.

Las llamadas que cumplen ambas son **justificadas**. Las llamadas que se hacen mientras se entrega un evento, sin
ningún usuario esperando, se enumeran como **de momento de entrega**, con el motivo que da el código fuente. Las llamadas
que cumplen la primera condición pero devuelven datos de referencia que cambian lentamente, para los que una
copia alimentada por eventos es un diseño comparable, se enumeran como **candidatas** a volverse
asincrónicas. Se registran tal como son; nada se reclasifica para que parezca justificado.

Las catorce comparten estas propiedades, verificadas en el código fuente:

- Ninguna la rutea el Gateway. Kong solo declara las rutas `/api/v1/*`, `/ws`, `/livez` y
  `/readyz` (`discordia-gateway/config/kong.yaml`).
- La llamada de validación de sesión lleva la credencial de servicio del Gateway. Las otras
  trece llevan la credencial de servicio interna compartida en un header configurado.
  Las solicitudes llevan solo identificadores: ningún token de usuario final y ningún contenido de mensajes.
- Cada cliente define un timeout acotado y falla de forma cerrada: un timeout, un estado de error o un
  cuerpo mal formado se trata como "no disponible", nunca como permiso.
- Ninguna le pide al llamado que cambie datos de negocio en nombre del llamador. El llamador commitea su
  propia escritura solo después de la respuesta ([ADR 0013](0013-cross-service-consistency-es.md)).

### Inventario

Llamadores: **G** Gateway, **C** Communications, **N** Notifications, **S** Servers.

#### Provistos por Users

| # | Endpoint | Llamador | Cuándo se llama | Por qué el llamador necesita la respuesta ya | Veredicto |
| --- | --- | --- | --- | --- | --- |
| 1 | `POST /internal/v1/session-validations` | G | Cada solicitud HTTP protegida y cada handshake de WebSocket | Un logout, una suspensión o un reseteo de contraseña deben rechazar la solicitud inmediatamente siguiente. El token por sí solo no puede mostrar eso. Users además registra acá su propio hecho de actividad diaria. Registrado en el [ADR 0002](../../../discordia-gateway/docs/adr/0002-session-enforcement-es.md) de Gateway y en el [ADR 0002](../../../discordia-users/docs/adr/0002-session-validation-refresh-and-revocation-es.md) de Users | Justificada |
| 2 | `POST /internal/v1/contact-decisions` | C | Enviar un mensaje directo o un adjunto; iniciar o atender una llamada privada | Un bloqueo debe aplicarse al siguiente intento de contacto, tanto en mensajes como en llamadas. Registrado en el [ADR 0010](../../../discordia-users/docs/adr/0010-directed-user-blocks-es.md) de Users, que además rechaza copiar los bloqueos a Communications | Justificada |
| 3 | `POST /internal/v1/account-existence` | C | Un mensaje directo a un destinatario sin conversación existente; una subida de adjunto privado | Communications no debe crear historial privado durable para un identificador que no es una cuenta. La respuesta es un booleano y cambia solo cuando se crea una cuenta | Candidata |
| 4 | `POST /internal/v1/activity-preferences` | C | Una suscripción de presencia, y cada actualización posterior de esa observación | Un usuario invisible nunca debe mostrarse como activo, así que Communications lee la elección actual en lugar de confiar en un evento. Las actualizaciones no tienen ningún usuario esperando | Candidata |

#### Provistos por Servers

| # | Endpoint | Llamador | Cuándo se llama | Por qué el llamador necesita la respuesta ya | Veredicto |
| --- | --- | --- | --- | --- | --- |
| 5 | `POST /internal/v1/channel-access-decisions` | C | Suscribirse a un canal, enviar, editar y moderar mensajes, reaccionar, buscar, unirse y hablar en voz, abrir el feed de no leídos | La materia exige que el acceso a los canales se valide contra los roles del usuario antes de la admisión. Servers es dueño de la membresía, los roles, los overrides, los silenciamientos y la suspensión. Registrado para voz en el [ADR 0004](../../../discordia-servers/docs/adr/0004-voice-channel-admission-es.md) de Servers | Justificada |
| 5 | El mismo endpoint | C | Antes de cada entrega en vivo protegida a una suscripción abierta | Un evento de revocación puede atrasarse; la reverificación evita que un mensaje llegue a alguien que acaba de perder el acceso. No hay ningún usuario esperando, y cuesta una solicitud por suscriptor local por entrega | De momento de entrega |
| 5 | El mismo endpoint | N | Marcar un canal como leído; leer el snapshot de no leídos del servidor; marcar todo como leído | El estado de lectura no debe escribirse ni revelarse para un canal que el usuario no puede ver actualmente. Notifications no tiene datos de permisos | Justificada |
| 6 | `POST /internal/v1/server-navigation-access-decisions` | C | Abrir una observación de navegación o de configuración; registrar una observación de actividad en primer plano | Solo los miembros actuales pueden observar un servidor o ser contados como activos en él. Contrato: [navegación de servidores v1](../contracts/server-navigation-v1.md); extendido por el [ADR 0010](../../../discordia-servers/docs/adr/0010-server-settings-contract-es.md) de Servers. La misma verificación se repite en el momento de la entrega cuando llega una invalidación | Justificada |
| 7 | `POST /internal/v1/channel-mention-decisions` | C | Enviar un mensaje que contiene tokens de mención | Servers decide qué menciones puede usar el autor y qué miembros las reciben. Las menciones permitidas se guardan con el mensaje, así que la respuesta no puede llegar después del envío | Justificada |
| 8 | `POST /internal/v1/server-metrics-access-decisions` | C | Leer las métricas de actividad de un servidor | Solo un owner o administrador actual puede leerlas; Communications tiene los conteos pero no los roles | Justificada |
| 9 | `POST /internal/v1/user-server-scopes` | C | Un socket de sesión se identifica | El socket no puede marcarse como listo antes de que Communications sepa de qué servidores puede recibir eventos. Después, la lista se mantiene actualizada a partir de `servers.membership_changed.v1` | Justificada |
| 10 | `POST /internal/v1/server-audience-decisions` | C | Retransmitir un evento en vivo restringido a un permiso o a un canal | La autorización se decide cuando se entrega el evento, así que a un miembro degradado después de la publicación se le deniega. No hay ningún usuario esperando. Ante una falla, nadie recibe el payload y los clientes releen. Registrado en el [ADR 0008](0008-payload-dispatch-live-updates-es.md) | De momento de entrega |
| 11 | `POST /internal/v1/custom-emoji-decisions` | C | Agregar una reacción que usa un emoji personalizado | Un emoji borrado no debe usarse en una reacción nueva, y Communications guarda el nombre devuelto junto con la reacción. El catálogo cambia solo cuando se edita | Candidata |
| 12 | `GET /internal/v1/servers/{server_id}/forbidden-words` | C | Cada envío y edición de un mensaje de canal | El filtro debe usar la lista tal como se guardó por última vez. La lista está versionada y cambia solo cuando se edita | Candidata |

#### Provistos por Communications

| # | Endpoint | Llamador | Cuándo se llama | Por qué el llamador necesita la respuesta ya | Veredicto |
| --- | --- | --- | --- | --- | --- |
| 13 | `POST /internal/v1/channel-sequence-validations` | N | Marcar un canal como leído hasta una secuencia | Notifications se entera de los mensajes a través de eventos y puede estar atrasado. Sin la respuesta, se negaría a marcar un mensaje que el usuario está mirando o aceptaría una secuencia que no existe | Justificada |
| 14 | `POST /internal/v1/message-report-target-decisions` | S | Crear un reporte de moderación sobre un mensaje | El reporte se guarda con el autor y la fecha de creación del mensaje, que solo tiene Communications, y un mensaje desconocido debe rechazarse en la misma respuesta | Justificada |

### Llamadas de momento de entrega

Las filas 5 (segundo uso), 6 (repetición) y 10 se ejecutan mientras Communications maneja un evento, no
una solicitud. No cumplen la condición de la materia de un usuario esperando. El código fuente
las justifica por confidencialidad: la alternativa es entregar confiando en un
evento que puede llegar tarde. Su costo es una solicitud a Servers durante el fan-out, y para
la fila 5 una solicitud por suscriptor local por mensaje entregado, algo contra lo que los
[estándares de ingeniería](../engineering-standards.md) advierten como una cadena conversadora.
Se aceptan tal como son y se registran como el primer lugar a mirar si la carga de Servers
o la latencia de entrega se vuelven un problema.

### Candidatas a volverse asincrónicas

Para estas cuatro, el llamador sí necesita el valor durante la solicitud de un usuario, pero el valor
es un dato de referencia y no una decisión de autorización actual. El código fuente documenta
por qué existe la llamada; no documenta por qué una copia alimentada por eventos sería insuficiente.
No se agrega acá ninguna justificación más allá de lo que indica el código fuente.

| # | Llamada | Qué necesitaría un diseño asincrónico | Qué costaría |
| --- | --- | --- | --- |
| 12 | Palabras prohibidas | Un evento de Servers que lleve la lista y su `forbidden_words_version`, y una copia por servidor en Communications | Un mensaje enviado justo después de una edición podría verificarse contra la lista anterior hasta que llegue el evento |
| 11 | Decisión de emoji personalizado | Un evento de Servers que lleve los cambios del catálogo, y una copia por servidor en Communications | Una reacción podría usar un emoji durante un momento después de su borrado |
| 4 | Preferencias de actividad | Aplicar el valor que `users.activity_preference_changed.v1` ya lleva, con una copia durable y una carga inicial | Una copia desactualizada podría mostrar como activo a un usuario invisible, un riesgo que el diseño actual se niega a correr |
| 3 | Existencia de cuenta | Un evento nuevo de Users para la creación de cuentas, y una copia de los identificadores de cuentas en Communications | Un primer mensaje a una cuenta creada momentos antes podría rechazarse |

Hasta que se rediseñe alguna de estas, una caída de Servers o de Users detiene la operación de la
columna "Cuándo se llama", con un error de no disponibilidad y sin escritura parcial.

## Alternativas descartadas

Estos son los diseños técnicamente comparables para las llamadas justificadas y el motivo por el que
cada uno no es el elegido. No son el registro de opciones evaluadas en una fecha pasada.

- **Replicar los permisos y la membresía en cada consumer mediante eventos.**
  Communications y Notifications decidirían el acceso a partir de su propia copia. Una copia
  que se atrasa respecto de una revocación admite o revela después de que se quitó el acceso, y el
  modelo de permisos (roles, jerarquía, overrides de canal, silenciamientos, suspensión) se
  implementaría en tres servicios. La arquitectura del sistema mantiene la verdad sobre los permisos solo en
  Servers.
- **Cachear las decisiones positivas por un tiempo corto.** Cambia la misma desactualización por
  menos solicitudes. El [ADR 0002](../../../discordia-gateway/docs/adr/0002-session-enforcement-es.md) de Gateway
  lo rechaza para la validación de sesiones, y la arquitectura del sistema indica que
  `access_version` no es un lease de autorización.
- **Poner claims de autorización en el token de acceso.** El Gateway ya verifica
  el token offline; los roles que contenga seguirían siendo válidos hasta que el token venza, y el
  token crecería con cada servidor al que se une un usuario.
- **Dejar que el Gateway agregue o autorice.** Kong no puede inspeccionar comandos después de
  un upgrade de WebSocket, y la arquitectura del sistema excluye de él la autorización de dominio y la
  agregación de respuestas.
- **Leer la base de datos de otro servicio.** Excluido por el contrato de persistencia.
- **Aceptar el comando y validarlo después mediante eventos.** Para un envío de
  mensaje, un reporte o un marcador de lectura, el usuario recibiría un éxito que un evento posterior
  revierte. Los flujos actuales, en cambio, rechazan antes de escribir.

## Consecuencias

- Communications depende de Servers en runtime para cada operación de canal, y de
  Users para el contacto privado. Cuando el dueño no es alcanzable, esas operaciones devuelven un
  error de no disponibilidad; la mensajería de canales y los mensajes directos fallan de forma independiente.
- El Gateway depende de Users para cada solicitud protegida.
- Cada endpoint interno es un contrato entre dos repositorios y debe deployarse
  primero en el proveedor. La credencial interna compartida debe configurarse en cada llamador
  y en cada proveedor.
- Una llamada sincrónica nueva necesita una fila en esta tabla con su veredicto, o su propio ADR.
  Una llamada que devuelve datos de referencia debería empezar como una proyección alimentada por eventos.
- El comportamiento de reintentos y circuit breaker de estas llamadas queda fuera de este registro.
- Este inventario es un snapshot. Queda desactualizado cuando se agrega o se quita un endpoint;
  la búsqueda que lo produjo es `/internal/v1` en el código fuente de cada servicio.
