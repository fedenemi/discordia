> Traducción al español de [`0009-voluntary-membership-departure.md`](0009-voluntary-membership-departure.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0009: Salir de una encarnación exacta de la membresía

Estado: aceptada.

## Contexto

Un miembro tiene que poder salir de un servidor por su cuenta. Un usuario puede salir y
volver a unirse después, y cada join crea una nueva encarnación de la membresía, así que un request
de salida demorado o reintentado no debe quitar la posterior. El owner actual primero tiene que
transferir la propiedad o eliminar el servidor. Los joins, bans, transferencias,
suspensiones y eliminaciones pueden ejecutarse concurrentemente en otros procesos. Después de la
salida, Communications y Notifications también tienen que dejar de atender la membresía
quitada, sin leer la base de datos de Servers.

## Decisión

`GET /api/v1/servers/{server_id}/membership` devuelve solo `server_id`, `membership_id`
e `is_owner` del usuario autenticado. La membresía inexistente y un servidor terminal o
desconocido comparten `404 Membership not found`. Esta lectura mínima de uno mismo sigue
disponible durante la suspensión; no otorga acceso a canales.

`DELETE /api/v1/servers/{server_id}/membership/{membership_id}` puede quitar solo
la encarnación actual exacta de ese usuario. Gateway aporta el usuario; no se acepta ningún body ni
afirmación de identidad del cliente como autoridad. Los objetivos desconocidos, ajenos, ya quitados
y terminales devuelven el mismo `204` vacío sin mutación. El objetivo propio del owner
actual devuelve `409 Transfer ownership or delete the server before
leaving`. La propiedad tiene que haber cambiado, no alcanza con que haya una propuesta pendiente.
El comando no otorga ninguna capacidad nueva de transferencia ni de eliminación del servidor. El éxito y los
errores esperados de identidad, validación y política usan `Cache-Control: no-store`.

Tomar el lock de la fila del servidor antes de leer la membresía y la propiedad actuales. En
una sola transacción, cancelar una transferencia pendiente dirigida a esa encarnación usando el
helper de propiedad existente, eliminar la membresía, incrementar `Server.access_version`
una vez y preparar una fila de outbox `servers.membership_changed.v1` con `present:
false`. Las asignaciones de roles y los silenciamientos se eliminan en cascada. El evento conserva el ID de la
membresía quitada, el ID del actor/usuario y la hora UTC del cambio. Los no-ops verificados no cambian ni la
versión ni el outbox. El commit precede al éxito HTTP; la limpieza de la sesión hace rollback de las
fallas. La suspensión no impide la salida. Los servidores terminales no pueden cambiar.

## Alternativas y consecuencias

- **ID exacto en lugar de un comando solo por usuario:** un reintento demorado no puede quitar una
  reincorporación posterior. El cliente primero necesita la lectura mínima de uno mismo; los contratos
  de navegación existentes y sus consumidores no necesitan cambios. Un join nuevo recibe un ID nuevo y
  no hereda los roles, silenciamientos, lecturas ni transferencia de la encarnación quitada.
- **Lock compartido en la base de datos en lugar de un lock de proceso:** los joins, bans, transferencias,
  suspensiones y eliminaciones pueden ejecutarse en otros procesos. El orden existente que empieza por el servidor
  serializa sus mutaciones. Si gana la aceptación de la transferencia, la salida ve
  al nuevo owner y falla. Si gana la salida, la propuesta se cancela. Si un join
  viene después de la salida, crea una nueva encarnación; si viene antes de la salida, el
  objetivo viejo igual puede quitarse. Las lecturas que ya están en curso no son leases.
- **Outbox existente en lugar de llamadas sincrónicas aguas abajo:** el acceso autoritativo
  y la intención de notificación se commitean juntos. La publicación puede fallar o repetirse;
  reutiliza el publisher actual y el ID de evento estable. No se introduce ninguna transacción distribuida,
  protocolo de receipts, dependencia, migración de esquema ni configuración nueva.
  Las invitaciones y el historial de mensajes conservan sus ciclos de vida independientes; salir
  no revoca invitaciones emitidas antes ni crea un ban.
- **Reutilizar el desalojo actual en lugar de agregar una limpieza selectiva de sockets:** cada
  instancia de Communications ya consume una copia durable de la pérdida de membresía.
  Su handler cierra todos los sockets del usuario, incluidos los de otras comunidades,
  sin revocar la sesión de login de Users. El usuario puede reconectarse donde todavía esté
  autorizado. Notifications consume su propia cola durable, desactiva el alcance
  viejo, quita sus lecturas e ignora versiones duplicadas o viejas. Ningún consumer
  es dueño de la decisión de membresía ni lee la base de datos de Servers.

Las decisiones nuevas de Servers deniegan el acceso después del commit de la salida. El desalojo
de sockets existente es asincrónico: el HTTP `204` no prueba la entrega del evento ni la limpieza.
El fan-out actual del chat no vuelve a verificar la membresía en cada evento saliente, así que la
entrega puede continuar mientras el evento de remoción está demorado. Una remoción demorada también
puede cerrar un socket abierto después de una reincorporación válida; no puede revocar esa nueva
membresía. Un desalojo inmediato o selectivo por servidor requeriría un cambio aparte en
Communications. Los consumers existentes tienen que estar deployados antes de usar esta API.
Hacer rollback de la imagen de Servers quita estos endpoints aditivos sin restaurar las
membresías de quienes salieron; los eventos pendientes siguen siendo compatibles con el publisher existente.

El flujo del servicio se mantiene en [Arquitectura](../architecture.md#voluntary-membership-departure).
