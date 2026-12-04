> Traducción al español de [`0002-server-deletion-purge.md`](0002-server-deletion-purge.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0002: Purga duradera de notificaciones ante la eliminación terminal de un servidor

- Estado: aceptada
- Fecha: 2026-10-13
- Issue: DIS-227
- Relacionadas: DIS-225, DIS-226, DIS-40

## Contexto

Servers es dueño del ciclo de vida de los servidores, los canales, los roles, las membresías y las invitaciones.
Notifications es dueño solo del estado derivado de actividad, lectura, alcance de membresía, eliminación de canales
y publicación de no leídos. Cuando el staff confirma una eliminación irreversible en Servers,
Notifications tiene que borrar todas esas proyecciones sin eliminar nada de las bases de datos de Servers ni de
Communications. La entrega de RabbitMQ es at-least-once, las instancias se pueden reiniciar,
y eventos de actividad o de membresía más viejos pueden llegar después del evento de eliminación.

Por lo tanto, un `DELETE WHERE server_id = ?` masivo no alcanza: sin una barrera terminal
duradero, un evento tardío puede recrear estado después de la limpieza y después de que Servers
aceptó una confirmación.

## Decisión

Notifications consume el sobre canónico `servers.server_deleted.v1` de DIS-225.
El payload contiene `server_id`, un `access_version` positivo, `requested_by_user_id`
y `requested_at`. El ID del sobre es la clave de idempotencia y de correlación. Antes de que
el listener confirme a RabbitMQ, una transacción de PostgreSQL inserta una fila permanente en
`server_deletions` con un ID de confirmación estable preasignado. Un replay exacto
se acepta; los datos inmutables cambiados para un servidor o ID de origen existente se rechazan
hacia la DLQ de eliminación de servidores.

El tombstone es a la vez estado de recuperación y la barrera terminal local. Nunca se
elimina y no existe ninguna transición de restauración.

```mermaid
sequenceDiagram
    participant S as Servers
    participant R as RabbitMQ
    participant N as Notifications
    participant D as Notifications PostgreSQL

    S->>R: servers.server_deleted.v1
    R->>N: canonical deletion envelope
    N->>D: server lock + insert terminal fence
    N-->>R: acknowledge only after commit
    loop bounded scheduled work
        N->>D: delete at most 100 rows in FK-safe order
    end
    N->>D: mark cleanup complete and ack pending
    N->>R: notifications.server_state_deleted.v1
    R-->>N: publisher confirm and routing result
    N->>D: mark stable ack published
```

## Concurrencia y orden de locks

Todo camino que crea o avanza estado adquiere
`pg_advisory_xact_lock(hashtextextended(server_id::text, 2))` antes de sus locks existentes
de membresía, canal, fila o admisión de no leídos. La ingesta y la limpieza de la eliminación de servidores
usan el mismo lock. Por lo tanto, el orden global es:

1. lock de eliminación de servidor;
2. locks de identidad/encarnación de membresía, cuando corresponde;
3. lock de actividad de canal o filas de proyección;
4. lock de admisión al outbox de no leídos, cuando una mutación emite una invalidación.

Si un escritor gana primero, su fila hace commit antes de la barrera y queda habilitada para
la purga. Si la eliminación gana primero, el escritor observa el tombstone y no realiza
ninguna mutación (o devuelve la clasificación existente de inexistente/eliminado para el progreso de lectura
en tiempo de solicitud). Esto evita que un mensaje tardío, una membresía, una eliminación de canal, una lectura de canal
o un lote de marcado de todo como leído resuciten estado. Los snapshots de no leídos de solo lectura también
toman el lock del servidor y rechazan una proyección bloqueada. Los nuevos recorridos de publicación de no leídos
excluyen los servidores bloqueados.

## Limpieza acotada y confirmación

El worker recorre las filas duraderas en estado `cleaning` en páginas keyset acotadas. Cada servidor
seleccionado corre en su propia transacción y elimina como máximo 100 filas de una etapa
antes de verificar si esa etapa está vacía. El orden de etapas seguro respecto de las claves foráneas es:

1. `channel_reads`;
2. `channel_deletion_acks`;
3. `channel_activity`;
4. `membership_read_scopes`;
5. `unread_publication_outbox`.

Las filas bloqueadas se saltean y siguen visibles para un reintento posterior. Un servidor que falla se
loguea y no impide que otro avance. Una vez que ninguna de las cinco tablas contiene
filas para el servidor, la transacción de la barrera registra `completed_at` y cambia su
estado de `cleaning` a `pending`.

El worker publica `notifications.server_state_deleted.v1` solo a partir de filas
completadas. Su payload es `server_id`, `source_event_id` y `completed_at`; su ID de evento
se asignó en la ingesta inicial. Un ACK del broker sin retorno por no enrutable cambia la
fila a `published`. Los nacks, los retornos, los timeouts y los errores de transporte la mantienen pendiente.
Un crash después de la confirmación del broker pero antes de la actualización de la base de datos puede volver a publicar el
mismo ID de evento, que es el contrato at-least-once previsto que espera Servers.

## Recuperación y despliegue

PostgreSQL es dueño de cada decisión de recuperación. Después de un reinicio, las filas `cleaning` retoman en
la primera etapa no vacía y las filas `pending` vuelven a publicar la misma confirmación.
Ningún cursor en memoria es autoritativo; solo aporta equidad en el recorrido.

Deployá la migración aditiva V3 antes del runtime de Notifications. El rol de runtime
recibe solo SELECT/INSERT/UPDATE/DELETE sobre `server_deletions`; el rol de migración
conserva la propiedad del esquema. El nuevo listener es crítico para la readiness, así que una instancia
no está lista hasta que estén presentes V3, ambos índices de eliminación de servidores y un consumer activo.
No hay nuevas variables de entorno ni feature flags. Como la eliminación es
irreversible, un rollback significa restaurar el binario anterior conservando V3 y
los tombstones duraderos; nunca significa eliminar barreras ni reconstruir proyecciones.

## Alternativas rechazadas

- Un evento de eliminación de canal por cada canal: escala con la cantidad de canales, duplica
  la orquestación en Servers y puede exponer una finalización parcial.
- Eliminación directa desde Servers en la base de datos de Notifications: viola la propiedad
  de los servicios y acopla credenciales y esquemas entre repositorios.
- Eliminar sin tombstone: eventos at-least-once tardíos pueden recrear actividad,
  alcances de membresía, lecturas o trabajo del outbox.
- Una única transacción sin límites: retiene locks en proporción al tamaño del servidor y encarece los reintentos.
- Quitar la barrera después de la confirmación: introduce silenciosamente un camino de restauración y
  vuelve a hacer inseguros los eventos demorados.
- Generar un ID de confirmación nuevo en cada reintento: impide la deduplicación
  determinística por parte de Servers.

## Consecuencias

- Un servidor eliminado nunca puede recuperar estado en Notifications: los eventos tardíos o repetidos
  se encuentran con la barrera permanente y no cambian nada.
- `server_deletions` crece en una fila por servidor eliminado y nunca se poda.
  Un rollback conserva la migración V3 y sus tombstones.
- Todo camino que crea estado toma primero el advisory lock por servidor, así que la eliminación
  se serializa brevemente con los escritores del mismo servidor.
- La limpieza es eventual: las filas desaparecen en lotes de como máximo 100 por etapa. Servers
  recibe la confirmación solo después de que las cinco tablas están vacías.
- La confirmación es at-least-once con un ID de evento estable, así que Servers tiene que
  deduplicar por ese ID.
- El listener de eliminación de servidores es crítico para la readiness: una instancia sin V3, los
  índices o un consumer activo no está lista.

## Verificación

- Los tests de contrato parsean y vuelven a serializar los fixtures compartidos de DIS-225 y rechazan
  versiones incorrectas, IDs/timestamps mal formados, la coerción de escalares y las claves duplicadas.
- La integración del flujo usa PostgreSQL y RabbitMQ reales para probar el replay exacto,
  el envío a dead-letter de conflictos, la limpieza solo del objetivo, la barrera de eventos tardíos y la confirmación correlacionada.
- La integración de reinicio prueba que una confirmación pendiente conserva su ID de evento y la correlación
  con el origen entre contextos de proceso.
- Las suites de migración, rol de runtime y readiness verifican las restricciones de V3, el mínimo
  privilegio, los índices requeridos y el listener activo.
