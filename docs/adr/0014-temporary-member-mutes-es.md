> Traducción al español de [`0014-temporary-member-mutes.md`](0014-temporary-member-mutes.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0014: Modelar los silenciamientos temporales de miembros como restricciones de acceso actuales

_Nota de numeración: este registro era `0005-temporary-member-mutes.md` hasta el 2026-12-04. Se renumeró porque `0005-server-icon-creation.md` ya usaba el 0005; el contenido no cambia._

## Contexto

Los roles describen las capacidades duraderas de un miembro en la comunidad, pero un silenciamiento temporal
tiene que suprimir el envío de mensajes y la transmisión de voz sin reescribir esos
grants. La restricción tiene que vencer aunque no se ejecute ningún scheduler, sobrevivir a caídas
del broker, seguir siendo segura ante reintentos con comandos de moderadores concurrentes y nunca seguir
a un usuario a una encarnación posterior de la membresía.

Communications necesita una señal de invalidación para las conexiones activas, mientras que Servers
tiene que seguir siendo la autoridad de permisos. La admisión a un canal de voz y el permiso
para transmitir audio son decisiones distintas: escuchar puede seguir permitido mientras
hablar está restringido temporalmente.

## Decisión

Guardar cada silenciamiento en `member_mutes` y asociarlo a la identidad compuesta
`(server_id, membership_id)` del objetivo. La eliminación de la membresía elimina en cascada el silenciamiento, así que
una reincorporación posterior recibe una identidad nueva y no puede heredar la restricción. Conservar
los campos de actor, identidad del request, motivo opcional, vencimiento y revocación; no
editar ningún rol ni grant de rol.

Serializar las mutaciones de silenciamientos con el orden de locks existente que empieza por el servidor. Un reintento exacto
de `(server, actor, request_id)` devuelve el resultado conservado. Mientras otra
fila está vigente, una creación distinta entra en conflicto. La revocación apunta al ID de un
silenciamiento y es idempotente para esa fila conservada, así que no puede revocar por
accidente un silenciamiento más nuevo.

Resolver la restricción en la misma sentencia de PostgreSQL que la membresía actual,
los grants de roles y el tipo de canal. Un silenciamiento no revocado está vigente solo mientras
`expires_at > clock_timestamp()`. Deniega `send_messages` en canales de texto y
`speak` en canales de voz, incluidos los atajos de grants de owner y administrador.
No deniega `view_channels`, `connect_voice` ni `add_reactions`.
Un miembro silenciado puede reaccionar cuando se cumplen el grant de reacción independiente y los requisitos
de visibilidad; el permiso de reacción no implica permiso para enviar mensajes. Por lo tanto, el vencimiento no necesita
ningún job de limpieza puntual.

Aplicar y revocar manualmente un silenciamiento incrementan `Server.access_version` y agregan
`servers.permissions_changed.v1` al outbox en la misma transacción. El
evento incluye el usuario y la membresía objetivo, `send_messages` y `speak`, el
estado de la restricción, `effective_until`, el actor, la hora del cambio y la versión de acceso.
Es un aviso de invalidación: los consumidores toleran IDs de evento estables duplicados y
vuelven a consultar a Servers. `effective_until` le permite a un consumidor programar una decisión nueva,
porque el vencimiento natural no emite ningún evento puntual. `access_version` describe un
cambio commiteado; no es un lease de autorización permanente.

## Consecuencias

- Las decisiones de acceso actuales restauran los grants subyacentes en el límite exacto del
  vencimiento sin que un worker elimine o actualice la fila.
- Las filas conservadas soportan reintentos y la auditoría de revocaciones hasta que se elimina su membresía.
  El índice parcial de búsqueda cubre las filas no revocadas sin incluir
  la hora de reloj en un predicado de unicidad inseguro.
- Una falla del broker no hace rollback de la moderación aceptada. La entrega es al menos
  una vez, y que la publicación tenga éxito no prueba que una conexión activa se haya
  revalidado.
- Servers puede publicarse antes de DIS-217: las versiones anteriores de Communications ignoran la nueva
  routing key. La revalidación de sockets activos corresponde a DIS-217, y los controles del cliente
  corresponden a DIS-218.
- La migración `0007_member_mutes` es aditiva y no agrega ninguna dependencia ni variable de
  entorno. Deployá la migración y la imagen de Servers correspondiente juntas, porque
  la readiness requiere el head, la tabla y el índice exactos. El downgrade elimina el historial
  de silenciamientos; después de un uso real, preferí un arreglo hacia adelante.

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro; la decisión anterior no cambia._

**Registrada** marca una opción que este registro o un documento enlazado ya rechaza;
el motivo se toma de ahí. **Comparable** marca una opción técnicamente comparable
descartada por la restricción citada; el repositorio no registra que se haya
evaluado cuando se tomó la decisión.

- **Registrada — silenciar editando o quitando los roles o grants del miembro.** La
  restricción tiene que suprimir el envío y el habla sin reescribir grants
  duraderos ("Contexto"), así que no se edita ningún rol ni grant de rol y el vencimiento restaura los
  grants subyacentes sin una escritura.
- **Registrada — un scheduler o un job de limpieza que termine los silenciamientos.** La restricción
  tiene que vencer aunque no se ejecute ningún scheduler. La consulta de acceso compara `expires_at`
  con `clock_timestamp()`, así que el vencimiento no necesita ningún job puntual.
- **Registrada — asociar el silenciamiento al ID de usuario.** Un silenciamiento nunca debe seguir a un
  usuario a una encarnación posterior de la membresía. Está ligado a
  `(server_id, membership_id)` y se elimina con esa membresía.
- **Registrada — una regla de unicidad que incluya la hora actual.** El índice
  parcial cubre las filas no revocadas sin la hora de reloj en un predicado de unicidad
  ("Consecuencias"); el único silenciamiento vigente se decide bajo el lock del servidor.
- **Registrada — un evento `servers.permissions_changed.v1` en el vencimiento natural.**
  El vencimiento natural no emite ese evento. `effective_until` le permite a un consumidor programar
  su propia decisión nueva, y `access_version` no es un lease de autorización.
- **Comparable — mantener el estado del silenciamiento en Communications, que es dueño de los
  sockets.** Servers tiene que seguir siendo la autoridad de permisos y Communications
  recibe solo una señal de invalidación ("Contexto"). Los
  [estándares de ingeniería](../../../discordia-infra/docs/engineering-standards.md#security-and-errors)
  mantienen la autorización en el servicio que es dueño del recurso.

El código fuente cambió desde que se escribió este registro, sin cambiar la decisión:

- Servers ahora también escribe un evento en vivo `server.member.mute_updated` para el vencimiento
  natural cuando se crea el silenciamiento, programado para el vencimiento y publicado por
  el worker de outbox existente
  ([`live_events.py`](../../app/modules/community/live_events.py)). Es una
  señal para el cliente; el acceso se sigue restaurando mediante la consulta anterior, y no se emite ningún
  evento `servers.permissions_changed.v1` en el vencimiento.
- Communications ahora vincula `servers.permissions_changed.v1` en la cola de
  revocación de cada instancia (`app/integrations/rabbitmq.py` en `discordia-communications`),
  así que la revalidación de DIS-217 mencionada en "Consecuencias" existe.
