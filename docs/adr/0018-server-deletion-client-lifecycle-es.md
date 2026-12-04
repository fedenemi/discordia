> Traducción al español de [`0018-server-deletion-client-lifecycle.md`](0018-server-deletion-client-lifecycle.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0018: Confirmar la eliminación del servidor y retirar solo sus recursos de cliente

> **Nota de estado (DIS-395).** La implementación de cliente que describe esta decisión
> se reemplazó cuando se reconstruyeron ambas UI; los archivos y componentes nombrados
> aquí ya no existen. La decisión se conserva como historial. El comportamiento actual
> está en los documentos de [Web](../../apps/web/docs/architecture-es.md) y
> [Android](../../apps/mobile/docs/architecture-es.md).

## Estado y responsabilidad

Contrato de cliente acordado para [DIS-303](https://linear.app/discordia-is2/issue/DIS-303)
y [DIS-25](https://linear.app/discordia-is2/issue/DIS-25) CA1–CA3. Las interfaces de
abajo son exportaciones de Shared implementadas. El transporte y el ciclo de vida de
Shared están implementados en `serverDeletion.ts`, `gatewayServerDeletionAdapter.ts` y
`useServerDeletion.ts`. [DIS-311](https://linear.app/discordia-is2/issue/DIS-311) es
dueño del transporte, la validación y el estado de Shared.
[DIS-312](https://linear.app/discordia-is2/issue/DIS-312) es dueño de las presentaciones
de ambas plataformas, los adaptadores de almacenamiento y los efectos sobre recursos,
con evidencia separada de navegador y de APK de Android reconstruido.

La composición por plataforma está implementada en la
[guía de la UI de eliminación](../server-deletion-ui.md).
`useServerDeletionWorkspace` conserva los owners de presentación con alcance de cuenta
y las referencias de recuperación inertes, mientras que `useServerDeletionPresentation`
cierra el consentimiento y las verificaciones sin terminar cuando cambia su espacio de
trabajo. Estos hooks no agregan transporte de comandos ni registro terminal.
`useRetiredServerIds` expone en modo de solo lectura la barrera existente del login para
las protecciones de ruta/historial y de recursos coincidentes.

La [owner API v1](../../../discordia-servers/docs/adr/0008-server-deletion-events.md#owner-api-v1)
es autoritativa para la semántica de HTTP, autorización, normalización, auditoría y
purga. Su documentación acordada está en DIS-302; las rutas nuevas requieren la
implementación de backend de DIS-310. El DELETE de staff existente, los eventos y los
receipts conservan ese contrato. El código de cliente llama solo a Gateway.

## Contexto

Los owners de servidores necesitan eliminar un servidor completo mediante la owner API
que define Servers. La eliminación es terminal, pero se completa por etapas: Servers le
hace commit de inmediato, mientras que Communications y Notifications purgan sus datos más
tarde e informan receipts. Quien la solicita puede perder la respuesta HTTP, cerrar la
sesión o reiniciar antes de conocer el resultado, y los otros miembros solo observan la
eliminación a través de las señales existentes. Cada recurso de cliente ligado al
servidor (páginas de la lista, navegación, alcance de notificaciones, chat, presencia y
voz) debe retirarse sin afectar a otros servidores ni al login.

## Decisión y alternativas

Se leen la identidad/nombre actual del servidor y la membresía propia antes de ofrecer
la eliminación. Solo `membership.isOwner === true` para ese servidor presenta un comando
habilitado; un administrador, un indicador de staff o una concesión de rol no sustituyen
la titularidad. Servers vuelve a autorizar bajo su lock de mutación, así que esto es
presentación, no una reserva. Ambas lecturas se ligan al login y al servidor actuales;
IDs de membresía de owner inconsistentes requieren una lectura nueva en lugar de adivinar
la titularidad.

Se exige ingresar explícitamente el nombre y confirmar. Una operación validada y
reconocida significa que Servers hizo commit de la eliminación terminal, aun mientras la purga
remota está pendiente. Ese espacio de trabajo se retira de inmediato a través de los
owners de recursos existentes. No se copia la
[salida de la membresía](0017-server-departure-confirmation-es.md): su verificación de
ausencia de membresía de seguimiento protege una posible reincorporación, mientras que
la eliminación es terminal. Ni una membresía faltante ni un 404 arbitrario prueban una
operación de eliminación.

Se conserva una referencia de recuperación mínima por cuenta antes de enviar. Una
intención solo en memoria dejaría a quien la solicita sin salida después de un logout,
un reinicio o la pérdida de la respuesta HTTP; se rechazó exigir que el usuario guarde e
ingrese un UUID. Solo se persisten UUIDs de servidores, nunca el texto de confirmación,
nombres, tokens, IDs de eventos, marcas de tiempo ni resultados de operaciones. Las
referencias sirven para lecturas explícitas, no para una cola de reintentos ni un
servicio de historial de eliminaciones.

## Interfaces de Shared

Estos ejemplos usan camelCase orientado a la pantalla. Solo el adaptador mapea la
operación de seis campos del wire a este resultado discriminado. Los UUIDs y las marcas
de tiempo son strings validados; `accessVersion` sigue siendo el string decimal canónico
original.

```ts
export type ServerDeletionOperation = Readonly<{
  serverId: string;
  deletionEventId: string;
  accessVersion: string;
  requestedAt: string;
}> &
  (
    | Readonly<{ status: 'pending'; completedAt: null }>
    | Readonly<{ status: 'completed'; completedAt: string }>
  );

export type ServerDeletionAdapter = Readonly<{
  confirm(
    serverId: string,
    input: Readonly<{ confirmServerName: string }>,
    signal: AbortSignal,
  ): Promise<ServerDeletionOperation>;
  status(
    serverId: string,
    signal: AbortSignal,
  ): Promise<ServerDeletionOperation>;
}>;

export type ServerDeletionFailure = Readonly<{
  code:
    | 'owner_required'
    | 'server_unavailable'
    | 'invalid_confirmation'
    | 'session_expired'
    | 'outcome_uncertain'
    | 'recovery_unavailable'
    | 'recovery_storage_unavailable';
  message: string;
}>;

export type ServerDeletionRecoveryStore = Readonly<{
  read(userId: string): Promise<readonly string[]>;
  remember(userId: string, serverId: string): Promise<void>;
  forget(userId: string, serverId: string): Promise<void>;
}>;
```

El `ServersAdapter` existente expone `deletion?: ServerDeletionAdapter`; su ausencia
significa que esta capacidad no está configurada, no que el usuario carezca de
titularidad. Se reutilizan su función de autorización actual y las lecturas
`membership.current`/`open`. No se obliga a fixtures no relacionados a implementar la
eliminación ni se cambia el transporte de staff.

```ts
export type ServerDeletionPhase =
  | 'closed'
  | 'loading'
  | 'confirming'
  | 'submitting'
  | 'accepted_pending'
  | 'completed'
  | 'denied'
  | 'invalid_confirmation'
  | 'outcome_uncertain';

export type ServerDeletionState = Readonly<{
  serverId: string;
  serverName: string | null;
  isOwner: boolean | null;
  confirmation: string;
  phase: ServerDeletionPhase;
  operation: ServerDeletionOperation | null;
  error: ServerDeletionFailure | null;
  checking: boolean;
}>;

export type ServerDeletionActions = Readonly<{
  open(): Promise<void>;
  editConfirmation(value: string): void;
  confirm(): Promise<void>;
  cancel(): void;
  checkStatus(): Promise<void>;
}>;
```

`useServerDeletion(serverId, servers, recoveryStore, onTerminal)` expone ese estado y
esas acciones. `onTerminal(operation)` es una notificación local de retiro, con alcance
y como máximo una vez por intención de servidor/login montada, no un receipt del broker.
El progreso del estado permanece en el estado; las lecturas repetidas no deben navegar
repetidamente. Los efectos de retiro son idempotentes porque otra intención de
recuperación montada de forma independiente puede observar la misma operación.
`operation` es null antes de la aceptación reconocida; las fases aceptada/completada
llevan la variante de operación correspondiente. `checking` está separado para que una
lectura fallida no pueda borrar una aceptación conocida ni volver pendiente una
operación completada. Las plataformas renderizan los controles, navegan e implementan el
almacenamiento; Shared no importa ninguna API de DOM, React Native, Expo Router ni de
almacenamiento de plataforma.

### Transporte, validación y errores

| Método    | Ruta de Gateway                             | Solicitud                                                        | Resultado esperado                                    |
| --------- | ------------------------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------- |
| `confirm` | `POST /api/v1/servers/{server_id}/deletion` | Exactamente `{ "confirm_server_name": input.confirmServerName }` | 202 con una operación pendiente o completada validada |
| `status`  | `GET /api/v1/servers/{server_id}/deletion`  | Sin cuerpo; sin parámetro de confirmación ni de ID de evento     | 200 con la misma representación validada              |

Se usa la autorización autenticada actual en cada solicitud, `cache: 'no-store'`, la
cancelación por parte de quien llama y un plazo de 15 segundos que incluye la
decodificación del cuerpo. Se validan exactamente los seis campos del wire, el UUID del
servidor coincidente, el UUID del evento, marcas de tiempo con zona UTC, la revisión de
acceso canónica en `1..9223372036854775807` y el emparejamiento de estado/marca de
tiempo. La finalización no puede ser anterior al momento de la solicitud. Nunca se pasa
la revisión por `Number`. Para una operación conocida, el estado debe conservar el ID
del evento, la revisión y el momento de la solicitud; se rechazan resultados en
conflicto y se preserva el conocimiento previo. Completada es monótono.

La confirmación sigue las reglas de `str.strip()` de Python y de caracteres imprimibles
del ADR del owner, la longitud cruda de 1–100 code points y el rechazo de bytes nulos.
Se preservan las mayúsculas y minúsculas, los espacios internos y los code points de
Unicode. `trim()` de JavaScript y el validador de nombres de creación no son
automáticamente equivalentes a ese contrato. Por ejemplo, Python elimina un U+0085
exterior, un tab interno es inválido, y las grafías Unicode canónicamente equivalentes
no se normalizan para coincidir. Un nombre almacenado que cambió requiere datos de
presentación nuevos y otra confirmación deliberada; nunca se completa ni se reenvía en
silencio.

| Observación                                                                                                  | Falla / decisión de Shared                                                                                                              |
| ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| POST 403 con `Current owner required`                                                                        | `owner_required`; denegada, sin reconocimiento de eliminación                                                                           |
| POST 404 con `Server not found` o `Server deletion not found` terminal                                       | `server_unavailable`; no disponible para este actor, no es evidencia de una eliminación exitosa                                         |
| POST 409 con `Server name confirmation does not match`, o validación de entrada 422                          | `invalid_confirmation`; limpiar la confirmación, refrescar owner/nombre actual antes de reconfirmar                                     |
| 401 definitivo                                                                                               | `session_expired`; respetar al owner de sesión existente, nunca repetir el POST                                                         |
| Timeout/pérdida de red/5xx del POST, éxito malformado, respuesta inesperada o interrupción después de enviar | `outcome_uncertain`; conservar la referencia y ofrecer solo una verificación de solo lectura hasta una intención nueva separada         |
| GET sin éxito, incluido un 404 que no revela información, timeout o resultado malformado                     | `recovery_unavailable` (401 usa `session_expired`); lo desconocido sigue incierto, la aceptación/finalización reconocida sigue conocida |
| La referencia de recuperación no puede guardarse antes del POST                                              | `recovery_storage_unavailable`; sin POST, conservar el contexto editable                                                                |

Se reconocen los detalles de dominio seguros esperados; nunca se muestran cuerpos de
respuesta crudos ni excepciones internas. Una respuesta que no puede clasificarse de
forma segura no es prueba de que no hubo mutación. El ADR del owner permite repetir
exactamente un POST autorizado, pero este cliente usa GET para la recuperación y nunca
reintenta automáticamente un comando destructivo. Solo quien la solicitó (conservado) o
el staff actual pueden descubrir el estado. Los UUIDs de eventos, una titularidad
anterior, una referencia guardada y conocer el nombre no confieren autoridad.

## Tabla canónica de transiciones

| Estado actual / evento                                                           | Estado siguiente y acción permitida                                      | Efecto sobre el espacio de trabajo / la referencia                                                  |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| Cerrado; el usuario abre la acción                                               | Cargando; leer el servidor actual y la membresía propia                  | Todavía sin mutación ni referencia                                                                  |
| Cargando; owner/nombre actual coherente                                          | Confirmando; confirmación editable vacía                                 | Sin mutación                                                                                        |
| Cargando; no owner o servidor inaccesible                                        | Denegado; explicar la restricción actual                                 | Sin afirmación de eliminación; retirar el contenido inaccesible a través de su owner                |
| Cargando; falla de lectura transitoria                                           | Seguir cargando con un error seguro; `open` explícito reintenta lecturas | Sin POST ni remoción optimista                                                                      |
| Confirmando; texto vacío/inválido/no coincidente                                 | Confirmación inválida; editar o cancelar                                 | Sin POST                                                                                            |
| Confirmando; confirmación explícita válida                                       | Enviando; congelar servidor/login/nombre, guardar referencia, luego POST | Un comando admitido; una falla al guardar vuelve a confirmando con error                            |
| Antes de enviar; cancelar                                                        | Cerrado; retirar lecturas pendientes/continuación de almacenamiento      | Sin POST; quitar solo una referencia recién preparada                                               |
| Enviando; confirmación/verificación duplicada                                    | Seguir enviando; ignorar la acción duplicada                             | Sin segundo comando ni lectura de recuperación superpuesta                                          |
| Enviando; pendiente validado y reconocido                                        | Aceptado pendiente                                                       | Retirar el espacio de trabajo coincidente; conservar la referencia                                  |
| Enviando o verificando; completado validado                                      | Completado                                                               | Retirar el espacio de trabajo coincidente si hace falta; olvidar la referencia                      |
| Enviando; denegación definitiva o confirmación inválida                          | Denegado o confirmación inválida                                         | Sin afirmación terminal; quitar una referencia nueva si no existe una intención previa sin resolver |
| Enviando; respuesta perdida/inválida o cancelación después de enviar             | Resultado incierto mientras está montado                                 | Preservar el contexto salvo denegación separada; conservar la referencia                            |
| Incierto; el usuario verifica explícitamente                                     | Misma fase con `checking: true`; solo GET                                | Sin POST ni remoción optimista                                                                      |
| Verificando; pendiente/completado validado                                       | Aceptado pendiente/completado                                            | Mismas reglas de retiro y de referencia que con el reconocimiento                                   |
| Verificando; 404/falla                                                           | Fase previa con error seguro y `checking: false`                         | Nunca inferir ausencia ni restaurar un espacio de trabajo retirado                                  |
| Pendiente; el usuario verifica explícitamente y sigue pendiente                  | Aceptado pendiente                                                       | Sin navegación repetida; sin afirmación de finalización                                             |
| Pendiente/completado; el usuario descarta el aviso                               | Cerrar la presentación; conservar el conocimiento terminal reconocido    | La referencia pendiente se mantiene; la referencia completada se olvida                             |
| Incierto/denegado/inválido; el usuario inicia un intento separado                | Cargando, luego owner/nombre nuevos y confirmación vacía                 | Se vuelve a exigir confirmación explícita; sin reenvío automático                                   |
| Cualquier intención viva; cambio de login/cuenta/servidor/adaptador o desmontaje | Owner retirado; el reemplazo empieza de forma independiente              | Abortar la E/S, suprimir efectos tardíos; la referencia guardada sin resolver sobrevive             |
| Señal `server_deleted` existente coincidente                                     | Retiro terminal del espacio de trabajo, independiente de este formulario | Sin auditoría de operación ni afirmación de purga completada para otro miembro                      |
| Denegación genérica / suspensión                                                 | Retirar detalle/recursos inaccesibles; refrescar el descubrimiento       | No etiquetarlo como eliminación ni como purga completada                                            |

Editar no puede liberar la protección de envío. `cancel` aborta el trabajo local;
después de que empieza el POST no puede deshacer un posible commit. Se protegen
los callbacks además de abortar, porque un adaptador puede ignorar la cancelación. La
identidad lógica es `(userId, sessionId, serverId, adapter/intent generation)`, no el
token de acceso. La renovación dentro de la misma sesión preserva la intención. Una
intención retirada no puede navegar, quitar alcances ni actualizar un formulario de
reemplazo. Sus callbacks de red tardíos no pueden olvidar referencias de recuperación.
La cancelación termina de limpiar una referencia preparada para un comando no enviado
antes de admitir una intención de reemplazo para esa cuenta/servidor; no puede borrar
una referencia más antigua sin resolver.

## Tiempo de vida de la referencia de recuperación

Se usa una clave versionada por usuario, `discordia.server-deletion-recovery.v1.<userId>`,
cuyo valor es un array JSON deduplicado de UUIDs de servidores. Web usa almacenamiento
local; Android usa el Expo SecureStore instalado a través de un adaptador separado. El
UUID del usuario proviene de la identidad autenticada activa, no del email ni de datos
de la ruta. Estas referencias son localizadores no secretos, nunca autenticación ni
prueba terminal. No se mezclan con los registros existentes de sesión/presentación ni se
limpian en el logout.

Se cargan solo las referencias de la cuenta activa, se validan los UUIDs y se ocultan a
otras cuentas y a las pantallas sin sesión iniciada. Los registros locales malformados
no confieren estado ni autoridad. Una falla de lectura muestra un aviso de recuperación
seguro sin alterar el login. Las operaciones de almacenamiento de la plataforma son
asíncronas en el límite de Shared. Las actualizaciones se serializan dentro de la
aplicación actual para que guardar un servidor no borre otro. El almacenamiento es local
del dispositivo; limpiar los datos del navegador/la app elimina esta comodidad.

Se guarda antes de invocar el POST; cancelar o retirar la identidad antes de enviar
impide el POST y quita solo una referencia recién preparada. Un rechazo definitivo puede
quitar esa referencia nueva, pero nunca borrar un intento más antiguo sin resolver. Una
vez enviada, se conserva ante incertidumbre, retiro de la sesión o purga pendiente. Se
olvida después de un resultado completado validado. Si la remoción falla, un GET manual
repetido es inofensivo; no se degrada el conocimiento de completado. Nunca se interpreta
un UUID guardado como prueba de que la solicitud se envió, se aceptó o sigue pendiente.

El espacio de trabajo con sesión iniciada, fuera del detalle del servidor seleccionado,
presenta cada referencia con una acción explícita **Check deletion**. Un login nuevo
como el mismo solicitante puede leer el estado pese a la remoción de la membresía. La
carga, el foco, la reconexión, la renovación del token y la restauración de referencias
no emiten POSTs de eliminación ni polling automático del estado. Cualquier verificación
nueva usa la sesión nueva y un owner con alcance nuevo. Otra cuenta no recibe la tarjeta
de la cuenta anterior, y la recuperación del backend sigue sin revelar información.

```mermaid
sequenceDiagram
    actor Person
    participant UI as Web or Android workspace
    participant Shared as Shared deletion intent
    participant Store as Account reference adapter
    participant API as Gateway / Servers
    Person->>UI: Open deletion, enter name, confirm
    UI->>Shared: Confirm current server/login intent
    Shared->>Store: Save user-scoped server UUID
    Store-->>Shared: Saved
    Shared->>API: POST confirmed deletion
    alt Validated acknowledged operation
        API-->>Shared: 202 pending or completed
        Shared-->>UI: Retire matching workspace, show known status
    else Response lost after possible commit
        Shared-->>UI: Outcome uncertain, retain reference
        Person->>UI: Sign in again as same user, Check deletion
        UI->>Shared: New intent, explicit read-only check
        Shared->>API: GET deletion status with current session
        API-->>Shared: Authorized operation or non-disclosing failure
        Shared-->>UI: Known pending/completed, or still uncertain
    end
    Note over UI,API: Only completed operation proves both remote receipts, no client retry queue
```

Este diagrama cubre solo la intención/recuperación del cliente. La secuencia canónica
de purga y receipts del backend sigue en la [arquitectura de Servers](../../../discordia-servers/docs/architecture.md#administrative-and-owner-server-deletion).

## Owners de recursos y observaciones remotas

| Owner / fuente actual                                                                                                                                                                      | Comportamiento de eliminación requerido en DIS-311 / DIS-312                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`useServerList`](../../packages/shared/src/servers/hooks.ts)                                                                                                                              | Retirar las páginas primera/siguientes en curso, limpiar el cursor viejo y recargar la página uno. Agregar una exclusión terminal separada del `remove` de la salida, que permite reincorporarse; filtrar cada página posterior por los UUIDs terminales reconocidos para este login. Preservar las entradas no relacionadas.                                                           |
| [`useServerNavigation`](../../packages/shared/src/servers/useServerNavigation.ts)                                                                                                          | Retirar las lecturas de detalle coincidentes, el trabajo de socket/reconexión y los callbacks antes del retiro. Los resultados tardíos no pueden restaurar datos. El contenido denegado se retira; una falla de transporte transitoria por sí sola no es terminal.                                                                                                                      |
| Espacio de trabajo/navegación de Web (antes `ServersScreen.tsx`)                                                                                                                           | Extender los efectos existentes con alcance de la salida. Olvidar solo la ruta seleccionada coincidente, el servidor/canal recordado y los destinos del historial; preservar un servidor seleccionado no relacionado. Un UUID terminal no puede reabrirse con Atrás ni con navegación explícita en el mismo login. Mantener el aviso de recuperación/estado fuera del detalle retirado. |
| Espacio de trabajo de Android (antes `ServersScreen.tsx`)                                                                                                                                  | Quitar el rail/alcance de notificaciones coincidente y reemplazar los parámetros de ruta coincidentes por el inicio; no redirigir desde otro servidor. Refrescar el descubrimiento autoritativo en el foco posterior. Mantener la recuperación fuera del detalle retirado.                                                                                                              |
| [`NotificationSessionProvider`](../../packages/shared/src/notifications/notificationSession.tsx)                                                                                           | Llamar a `removeScopes([serverId])`; las lecturas pendientes coincidentes y el registro del alcance deben seguir retirados pese a callbacks tardíos de lista/detalle. Conservar el feed de toda la sesión y los alcances no relacionados; no limpiar globalmente el estado de notificaciones.                                                                                           |
| [`useChannelMessages`](../../packages/shared/src/messages/useChannelMessages.ts), [`useVoicePresence`](../../packages/shared/src/voice/useVoicePresence.ts) y los owners de canal montados | Desmontar/retirar el historial, los borradores, las suscripciones, la presencia y los callbacks coincidentes; conservar los owners no relacionados. Reutilizar el desmontaje de socket existente en lugar de agregar un servicio de limpieza paralelo.                                                                                                                                  |
| `VoiceSessionProvider` de Web (antes `VoiceSession.tsx`)                                                                                                                                   | Llamar al `leave` existente solo si `voice.target.serverId` coincide, incluidos los intentos de micrófono/conexión. Detener tracks, peers, reproducción y callbacks tardíos a través de su owner. Navegar la eliminación de A mientras se llama en B preserva B.                                                                                                                        |
| Voz de Android (antes `VoiceChannel.tsx`)                                                                                                                                                  | Conservar la limpieza por foco de ruta/AppState en primer plano. El reemplazo de la ruta coincidente termina la captura/los peers; el segundo plano/blur ya termina la llamada. Volver nunca reincorpora en silencio.                                                                                                                                                                   |
| Owner de la sesión activa de Shared y almacenamiento de sesión de la plataforma                                                                                                            | La eliminación no cierra la sesión, no revoca el login ni limpia datos de cuenta/sesión no relacionados. El logout sigue retirando todos los recursos vivos ligados a la sesión a través de los owners existentes.                                                                                                                                                                      |

Se extiende `NavigationLiveListener.failed` de forma compatible con un segundo argumento
opcional `reason?: 'forbidden' | 'server_deleted' | 'server_suspended'`. Su
`denied: boolean` existente sigue primero, y los consumidores actuales de un argumento
siguen siendo válidos. El adaptador reenvía un código de error existente reconocido; los
frames malformados, las fallas de transporte y un cierre genérico de socket por política
no deben fabricar `server_deleted`. En DIS-311, se expone `accessDenied: boolean` y un
`unavailableReason` opcional con esa misma unión de motivos en el resultado de
navegación. El estado inicial no tiene denegación ni motivo. La denegación de acceso
HTTP actual activa el booleano sin inventar un motivo; el error de socket existente
aporta un motivo reconocido. Una lectura actual exitosa limpia la denegación genérica,
pero nunca reabre una exclusión ya terminal. No se agrega ningún frame de WebSocket,
endpoint ni evento de backend.

Para otro miembro, una señal `server_deleted` coincidente retira solo ese servidor. No
necesita, y no se le debe enviar a descubrir, la operación del solicitante. Una
prohibición/suspensión/denegación de acceso HTTP genérica limpia el detalle inaccesible
y los recursos activos coincidentes, y refresca la lista respaldada por membresías.
Puede quitar un servidor inaccesible de la presentación actual, pero no debe crear una
auditoría de eliminación ni marcar la purga como completa. Recargar/reconectar lee el
descubrimiento autorizado actual; la mera ausencia en una página parcial no es evidencia
terminal. No se cambia el comportamiento existente de refresco ante la invalidación
ordinaria de permisos.

Las exclusiones terminales se registran en el login lógico actual, independientemente
de los montajes de rutas, antes de retirar recursos o iniciar lecturas de reemplazo. La
recuperación de A mientras se ve B no debe sacar de B ni interrumpir su llamada. Una
sesión nueva reconstruye su presentación a partir de lecturas autoritativas; una
referencia local sin resolver por sí sola no debe excluir un servidor. Ni una página
obsoleta ni el registro de un alcance de notificaciones pueden reintroducir un UUID
terminal durante el login actual.

El desalojo asíncrono existente puede retrasarse durante una caída del broker. La
aceptación local, el cierre del socket, la remoción de un alcance de no leídos y la
confirmación del publisher no prueban ni la entrega entre dispositivos ni la purga
completada. Solo un `status: 'completed'` validado con su marca de tiempo permite un
aviso de purga completada, después de ambos receipts correlacionados de
Communications/Notifications bajo la owner API.

## Ejemplos de aceptación y traspaso de verificación

| Escenario                                                                      | Evidencia requerida en los issues de implementación                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| El owner cancela o deja la confirmación vacía                                  | Tests de Shared y de ambas plataformas: cero POSTs; ninguna referencia nueva conservada; el servidor/login/recursos se mantienen.                                                                                                                                                                          |
| Espacios en blanco/Unicode y servidor renombrado                               | Los fixtures de adaptador/validación coinciden con la normalización del owner, incluidos la longitud cruda, los bytes nulos, U+0085, el tab interno, las mayúsculas/minúsculas y la grafía no normalizada. Un 409 limpia la confirmación; se leen nombre y owner nuevos, nunca se reenvía automáticamente. |
| Administrador sin titularidad / gana una transferencia de titularidad          | Acción de owner deshabilitada según la membresía actual; un comando forzado recibe una denegación segura. El ex owner debe obtener datos nuevos antes de cualquier intención nueva.                                                                                                                        |
| Doble clic y falla al guardar                                                  | Exactamente un POST admitido; ningún POST cuando el almacenamiento falla o la cancelación gana antes de enviar. Los controles pendientes no pueden admitir otra mutación.                                                                                                                                  |
| La respuesta de Alice se pierde después del commit                             | El contexto del servidor es incierto; el UUID sigue guardado. El mismo solicitante vuelve a iniciar sesión y hace GET explícito del estado, sin membresía/nombre/ID de evento ni otro POST.                                                                                                                |
| Bob conoce el UUID del servidor de Alice                                       | El 404 de recuperación del backend no revela información. Ningún éxito de operación/purga; cambiar de cuenta no expone ninguna de las referencias de Alice. Un 404 mientras un commit sigue pendiente sigue siendo incierto.                                                                               |
| Receipts demorados/desordenados o caída del broker                             | Un pendiente válido retira el espacio de trabajo local e indica que la limpieza está pendiente. Un GET manual sigue pendiente después de un receipt; solo ambos receipts correlacionados producen un aviso de completado. La desaparición en el cliente no es evidencia suficiente.                        |
| Operación malformada o en conflicto                                            | Rechazar servidor/evento incorrecto, revisión redondeada/numérica/con overflow, campos extra/faltantes, marcas de tiempo inválidas y emparejamiento de estado inconsistente. Conservar cualquier operación reconocida anterior.                                                                            |
| Cambio de servidor, logout, sesión nueva, desmontaje, segundo plano en Android | Las respuestas tardías de abortos ignorados y las continuaciones de almacenamiento no pueden mutar el estado/los recursos de reemplazo. La renovación del token en la misma sesión conserva la intención; los medios de Android igual se cierran en blur/segundo plano.                                    |
| Resultados tardíos paginados de lista/detalle/notificaciones                   | El servidor terminal nunca reaparece ni se vuelve a suscribir. Los servidores no relacionados, sus resultados de reparación de cursor y los recursos activos sobreviven.                                                                                                                                   |
| Eliminación remota frente a denegación genérica                                | La señal explícita de eliminación existente retira el servidor seleccionado del miembro sin descubrir la operación; la denegación genérica retira el acceso y refresca las lecturas sin afirmar purga. Recargar/reconectar no puede reabrir contenido terminal.                                            |
| Alcance de la llamada en Web / ciclo de vida de Android                        | Eliminar A seleccionado mientras se llama en A: liberar los medios pendientes/adquiridos. Eliminar A mientras se llama/ve B: preservar B. El reemplazo de la ruta/AppState de Android retira los medios nativos y volver requiere unirse explícitamente.                                                   |

Se usan los ejemplos JSON de pendiente/completado de la owner API como fixtures de
consumidor, incluida la revisión de acceso `9007199254740993`; no se inventa un segundo
esquema de wire. DIS-303 verifica estos ejemplos, las declaraciones de TypeScript, los
links/anclas relativos, la sintaxis de Mermaid y las afirmaciones contra el código
fuente actual, además de las verificaciones requeridas del repositorio de
validación/auditoría/imagen de Web. Que las verificaciones pasen aquí prueba la
documentación y la compatibilidad de base, no la disponibilidad de las rutas de owner ni
de la UI de eliminación.

DIS-311 incluye tests de adaptador/hook/carreras con la implementación. El almacén
terminal con alcance de login es independiente de las referencias de recuperación
persistidas: las páginas de la lista filtran sus exclusiones, la navegación rechaza las
lecturas/observaciones excluidas, y el provider de notificaciones quita los alcances
coincidentes a través de su coordinador existente y filtra los registros posteriores. El
espacio de preparación/limpieza de referencias se serializa por cuenta/servidor a través
del reemplazo del almacenamiento; los almacenes concretos de cada plataforma igual
serializan las escrituras de toda la cuenta. Esto preserva las referencias antiguas sin
resolver sin agregar una cola de reintentos de comandos.

DIS-312 debe probar
ambos flujos de plataforma, la ausencia tras recarga/reinicio, la recuperación, la
limpieza demorada y el desmontaje con alcance de texto/voz a través del Gateway real. Se
registran las identidades reales del navegador y del dispositivo/emulador con el APK
reconstruido por separado de las exportaciones del bundle, y se correlaciona la
finalización de la operación del backend con los dos receipts de los dueños de datos
antes de afirmar DIS-25 CA1.

No hay nuevas variables de entorno, migraciones, dependencias, rutas de Gateway,
protocolo de tiempo real, worker de purga ni cola de reintentos automática. Las rutas
del backend deben deployarse antes de que los clientes habiliten esta capacidad; los
consumers de purga existentes siguen siendo requisitos previos. El rollback del cliente
puede quitar la presentación, nunca restaurar un servidor terminal ni cancelar una
limpieza ya commiteada. El almacenamiento de referencias es una comodidad, no un mecanismo
de restauración.

## Consecuencias

- Un reconocimiento validado retira de inmediato el espacio de trabajo del servidor,
  aun mientras la purga remota está pendiente; solo un estado `completed` validado
  permite el aviso de purga completada.
- Cada cuenta guarda referencias de UUIDs de servidores locales del dispositivo para una
  lectura explícita **Check deletion**. Son localizadores, nunca prueba ni autoridad, y
  limpiar los datos del navegador o de la app los elimina.
- El cliente nunca reintenta el POST destructivo ni hace polling automático del estado;
  la incertidumbre se resuelve solo con una verificación explícita de solo lectura.
- La eliminación no cierra la sesión ni toca otros servidores: una llamada o una vista
  en otro servidor sobrevive.
- No se agregan nuevas variables de entorno, migraciones, dependencias, rutas de
  Gateway, protocolo de tiempo real ni cola de reintentos, pero las rutas del backend
  deben deployarse antes de que los clientes habiliten la capacidad.
- Hacer rollback del cliente solo quita la presentación; no puede restaurar un servidor
  terminal ni cancelar una limpieza ya commiteada.
