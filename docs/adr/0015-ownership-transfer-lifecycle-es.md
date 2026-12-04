> Traducción al español de [`0015-ownership-transfer-lifecycle.md`](0015-ownership-transfer-lifecycle.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0015: Conservar la auditoría de transferencias de propiedad por encarnación de la membresía

_Nota de numeración: este registro era `0008-ownership-transfer-lifecycle.md` hasta el 2026-12-04. Se renumeró porque `0008-server-deletion-events.md` ya usaba el 0008; el contenido no cambia._

Estado: aceptada. Servers es dueño de la propiedad de los servidores, las membresías actuales, las asignaciones
de roles, la auditoría de transferencias y la intención de invalidación de permisos. Gateway
aporta la identidad autenticada en el borde público; no decide la autoridad sobre
transferencias. Ningún otro servicio lee la base de datos de Servers ni decide quién es dueño de una
comunidad.

## Contexto

Cambiar el owner de un servidor cambia un bypass de permisos y puede degradar los roles
explícitos del owner saliente. Por eso una propuesta no puede identificar solo a un usuario estable:
ese usuario podría salir y después volver a unirse con una encarnación de la membresía distinta.
La operación también necesita auditoría conservada, una regla de reintento exacta, privacidad para una
propuesta pendiente y un resultado claro cuando un ban o la remoción de una membresía compiten con
la aceptación.

Servers ya tiene la persistencia de `OwnershipTransfer`, una barrera de mutación
a nivel de servidor, `Server.access_version` y el contrato de outbox durable
`servers.permissions_changed.v1`. La decisión tiene que reutilizar esos
límites en lugar de introducir un protocolo de IDs de request, un tipo de evento nuevo, un
diff de permisos miembro por miembro o una transacción entre servicios.

## Decisión

Guardar los IDs de usuario de origen y destino para la auditoría y ligar al destinatario propuesto a
`target_membership_id`. Una propuesta es válida solo mientras el owner actual del servidor
siga coincidiendo con su origen y la membresía objetivo exacta siga perteneciendo al
usuario objetivo conservado. Un usuario que sale y vuelve a unirse no hereda una propuesta
anterior. El historial de transferencias se mantiene después de que se quita una membresía objetivo, pero una
propuesta pendiente para esa membresía pasa a `cancelled`.

Solo el owner actual puede crear una propuesta hacia otra membresía actual en
el mismo servidor activo. La fila del servidor se bloquea antes que las filas de participantes y de
transferencias. Bajo esa barrera, una propuesta pendiente exacta se repite, otro objetivo
válido entra en conflicto y el estado pendiente viejo se cancela antes de crear una propuesta
nueva. Solo el owner actual y la membresía objetivo exacta pueden leer una propuesta
pendiente; una lectura de una pendiente después de la salida del objetivo sigue siendo un 404
que no revela nada. La resolución primero identifica al usuario objetivo conservado. Cuando la
membresía objetivo pendiente de ese usuario desapareció, Servers cancela la auditoría conservada y
devuelve su 409 de ciclo de vida antes de exigir una membresía actual. En otro caso, una aceptación
o un rechazo exitosos requieren la membresía objetivo actual exacta. Un actor
distinto del objetivo conservado, y una transferencia inexistente o de otro servidor, siguen siendo
404 que no revelan nada en lugar de exponer datos de membresía o de auditoría.

Una aceptación cambia de forma atómica `Server.owner_membership_id`, conserva la
membresía saliente, quita sus roles explícitos por encima de la posición cero de la jerarquía,
asegura su asignación del rol base, preserva las asignaciones del owner entrante,
registra el estado terminal de la auditoría, incrementa `Server.access_version` una vez y
escribe una intención de outbox `servers.permissions_changed.v1` existente. El rechazo
y la cancelación registran solo su estado de auditoría. No cambian el owner, las
asignaciones, la versión ni el outbox. Repetir la misma decisión terminal devuelve
la auditoría conservada; la decisión opuesta entra en conflicto.

Los bans del servidor cancelan cualquier transferencia pendiente dirigida a la membresía quitada en la
misma transacción, antes de la eliminación. Un flujo posterior de salida de membresía tiene que
reutilizar este límite de cancelación de la propiedad después de tomar la misma barrera del servidor.
La resolución posterior del objetivo conservado recibe el 409 de ciclo de vida; una lectura de una pendiente
después de la salida sigue siendo 404. No hay ningún comando de cancelación manual ni un
listado público del historial de transferencias.

```mermaid
sequenceDiagram
    actor Client
    participant Gateway
    participant Servers
    participant DB as Servers PostgreSQL
    participant Worker as Existing outbox worker
    participant Broker as RabbitMQ

    Client->>Gateway: propose or resolve transfer
    Gateway->>Servers: trusted current user identity
    Servers->>DB: lock server, recheck memberships and transfer
    alt accepted
        Servers->>DB: owner change, role cleanup, audit, version and outbox intent
        DB-->>Servers: commit
        Servers-->>Gateway: retained accepted audit
        Gateway-->>Client: 200 after commit
        Worker->>DB: claim committed intent later
        Worker->>Broker: publish permissions_changed at least once
    else rejected or cancelled
        Servers->>DB: terminal audit only
        DB-->>Servers: commit
        Servers-->>Gateway: retained terminal audit or lifecycle conflict
    end
    Note over Servers,Broker: HTTP success confirms the Servers transaction, not publication or consumer completion.
```

## Consecuencias

- La encarnación de la membresía es un límite de seguridad y de ciclo de vida. Los clientes tienen que usar
  el `owner_membership_id` actual o la membresía objetivo solo como datos de presentación o
  de request; cada mutación vuelve a verificar el estado actual después de tomar el lock.
- La barrera que empieza por el servidor serializa las decisiones de transferencia con los bans, los joins y los
  escritores de roles. La restricción de pendientes de la base de datos sigue siendo la última guarda si
  requests concurrentes llegan a la persistencia.
- El evento de permisos existente y estable tiene alcance de servidor y contiene solo
  `server_id`, `access_version`, `actor_id` y `changed_at`. Es una
  señal de invalidación, no un snapshot de la propiedad ni de los roles. Ver el
  [ADR 0006](0006-role-access-versioning-es.md).
- La publicación del outbox es al menos una vez después del commit. Una caída del broker puede dejar
  la intención pendiente, y un reintento puede repetir su ID de evento estable. La API no
  promete el desalojo de sesiones activas, la actualización del cliente ni la finalización aguas abajo.
- Esta decisión no agrega ninguna migración, variable de entorno de runtime, dependencia,
  cambio de rutas en Gateway, nuevo consumer del broker ni API de cancelación manual/historial.

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro; la decisión anterior no cambia._

**Registrada** marca una opción que este registro o un documento enlazado ya rechaza;
el motivo se toma de ahí. No se agrega acá ninguna opción comparable fuera del
registro.

- **Registrada — identificar al destinatario propuesto solo por ID de usuario.** Ese usuario
  podría salir y volver a unirse con una encarnación de la membresía distinta, así que la
  propuesta queda ligada a `target_membership_id` y una reincorporación no la hereda
  ("Contexto").
- **Registrada — un protocolo de IDs de request, un tipo de evento nuevo, un diff de permisos
  miembro por miembro o una transacción entre servicios.** La decisión tiene que reutilizar la
  persistencia existente de `OwnershipTransfer`, la barrera del servidor, `access_version` y el
  contrato de outbox `servers.permissions_changed.v1` ("Contexto").
- **Registrada — un payload de evento que nombre al owner viejo y al nuevo o que describa
  la limpieza de roles.** El evento lleva solo `server_id`, `access_version`,
  `actor_id` y `changed_at`; es una señal de invalidación y los receptores
  vuelven a consultar a Servers ("Consecuencias" y el
  [ADR 0006](0006-role-access-versioning-es.md)).
- **Registrada — errores distintos que revelen una propuesta a otros miembros.** Un
  actor distinto del objetivo conservado, y una transferencia inexistente o de otro servidor,
  reciben el mismo 404 que no revela nada, para que no se expongan datos de membresía ni de auditoría
  ("Decisión").
- **Registrada — un comando de cancelación manual y un listado público del historial de
  transferencias.** No existe ninguno de los dos. Una propuesta pendiente termina por aceptación, rechazo o
  cancelación cuando se quita su membresía objetivo o su estado queda viejo
  ("Decisión").
