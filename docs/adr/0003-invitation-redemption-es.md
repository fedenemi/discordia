> Traducción al español de [`0003-invitation-redemption.md`](0003-invitation-redemption.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# Canje de invitaciones y eventos de membresía

Estado: aceptada. Servers es dueño de la incorporación; la pantalla de llegada del cliente sigue siendo trabajo aparte.

## Contexto

Un link de invitación de las [decisiones sobre invitaciones](0001-server-invitations-es.md)
tiene que convertirse en algún momento en una membresía. El canje compite con la revocación,
el vencimiento, los límites de uso y los bans, así que la validez tiene que decidirse sobre el estado actual en
un orden de locks fijo. El bearer es un secreto y no debe ayudar a nadie a descubrir un
servidor, aunque sea inválido. Los clientes pueden reintentar un join, y Notifications
tiene que enterarse de la nueva membresía sin que el join dependa de que RabbitMQ
esté disponible.

## Decisión

`POST /api/v1/servers/invitations/redeem` acepta el bearer de la invitación en el
body del request autenticado. Gateway verifica la sesión de login actual de Users y
aporta la identidad del usuario. Servers valida el bearer canónico, busca su
hash y después toma los locks **servidor antes que invitación**. Verifica la validez actual de la invitación
y el ban activo en el servidor después de tomar los locks. Un intento inválido, agotado, vencido, revocado,
desconocido, malformado o baneado recibe el mismo `404 Invitation unavailable`.
El bearer, el hash de búsqueda y la identidad del servidor no aparecen en los errores.

Un miembro existente recibe el ID de su membresía actual con `200`, sin consumir un
uso ni emitir un evento de cambio. La invitación igual tiene que estar activa, y un ban
igual deniega el request. Un join nuevo recibe `201`; Servers asigna su rol
predeterminado actual e incrementa el conteo de usos de la invitación. Toda la membresía, el rol, el conteo
de usos, el `access_version` del servidor y la intención de outbox `servers.membership_changed.v1`
se commitean en una sola transacción. Los bodies de request malformados también usan el error seguro para que
la validación del framework no pueda repetir un bearer. La respuesta expone solo el ID del servidor, el ID de la membresía
y si esta llamada produjo el join.

La respuesta no espera a Notifications. Servers es autoritativo de inmediato
para la membresía y el acceso a canales. Su worker de outbox existente publica el
evento de membresía commiteado en RabbitMQ con un ID de evento estable, y el consumer
durable existente de Notifications aplica el alcance de lectura versionado. Una caída del broker deja
la fila de outbox pendiente; una caída del proceso alrededor de la publicación puede reenviarla. Un broker
configurado igual tiene que estar alcanzable cuando arranca el proceso de Servers. Los consumers tienen que
deduplicar o rechazar versiones viejas. Varias instancias de Servers comparten los locks de PostgreSQL
y reclaman filas de outbox con `SKIP LOCKED`.

## Por qué estas decisiones

- Verificar el bearer antes del lock del servidor es necesario para encontrar su servidor;
  verificarlo de nuevo después de ambos locks evita decisiones viejas sobre vencimiento, revocación y
  usos. El orden común también hace que el último uso tenga un único ganador.
- El estado de ban se verifica antes que la membresía existente para que una fila conservada o que cambia
  concurrentemente no pueda saltear la moderación. Los escritores de bans tienen que tomar el mismo lock
  del servidor. Un join ordenado antes de una revocación puede seguir siendo miembro; un join ordenado
  después de una revocación commiteada falla.
- Devolver una membresía existente sin gastar un uso hace que los reintentos sean seguros
  mientras el link sigue activo. Exigir un link válido evita que un bearer agotado o
  revocado se convierta en una forma de descubrir un servidor.
- RabbitMQ sirve para el estado eventual de notificaciones aguas abajo, no para la decisión inmediata
  del join. Una dependencia sincrónica del broker podría rechazar un join válido durante una
  caída o confirmar un evento antes de que la transacción de la base de datos haga commit.

No hay migración de esquema ni dependencias nuevas. La unicidad actual de la membresía,
la FK del rol predeterminado, el índice de bans activos, la versión de acceso y el outbox soportan este flujo.
La ruta `/invite` del cliente tiene que capturar y limpiar el fragmento, manejar el login y
enviar el bearer en el body; ese comportamiento del cliente no está implementado acá.

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro; la decisión anterior no cambia._

**Registrada** marca una opción que este registro o un documento enlazado ya rechaza;
el motivo se toma de ahí. **Comparable** marca una opción técnicamente comparable
descartada por la restricción citada; el repositorio no registra que se haya
evaluado cuando se tomó la decisión.

- **Registrada — hacer que el join dependa de RabbitMQ.** Una dependencia sincrónica del broker
  podría rechazar un join válido durante una caída, o confirmar un evento
  antes de que la transacción de la base de datos haga commit. El broker lleva el estado eventual
  aguas abajo, no la decisión del join ("Por qué estas decisiones").
- **Registrada — esperar a Notifications antes de responder.** Servers es
  autoritativo de inmediato para la membresía y el acceso a canales; la fila de outbox
  commiteada llega a Notifications después ("Decisión").
- **Registrada — responder a un miembro existente sin exigir un link válido, o
  gastar un uso en la repetición.** Devolver la membresía actual sin
  gastar un uso mantiene seguros los reintentos. Seguir exigiendo un link activo evita que un
  bearer agotado o revocado se convierta en una forma de descubrir un servidor.
- **Registrada — verificar la membresía existente antes que el ban.** Una fila de membresía conservada o
  que cambia concurrentemente podría entonces saltear la moderación, así que el ban
  se verifica primero y los escritores de bans toman el mismo lock del servidor.
- **Registrada — validar el bearer solo antes de tomar los locks.** La primera
  verificación hace falta para encontrar el servidor; repetirla después de ambos locks evita
  decisiones sobre vencimiento, revocación o conteo de usos viejos, y el orden común de locks
  le da al último uso un único ganador.
- **Comparable — un error distinto para cada causa de falla (vencida, revocada,
  agotada, baneado).** La decisión devuelve el mismo `404 Invitation
  unavailable` para todas y deja el bearer, su hash y la identidad del servidor
  fuera de los errores; la preocupación declarada del registro es que un bearer no debe
  revelar un servidor.

## Consecuencias

- Todo intento fallido devuelve el mismo `404 Invitation unavailable`, así que un
  cliente no puede distinguir un link vencido de uno revocado, agotado o baneado.
- Un reintento de un miembro existente devuelve `200` con la membresía actual y
  no gasta ningún uso, pero solo mientras el link siga activo.
- El alcance de lectura de Notifications sigue al join de forma eventual. Una caída del broker deja
  la fila de outbox pendiente, y una caída del proceso alrededor de la publicación puede reenviarla, así que
  los consumers tienen que deduplicar o rechazar versiones viejas.
- Un broker configurado tiene que estar alcanzable cuando arranca el proceso de Servers.
- No se agrega ninguna migración de esquema ni dependencia. La ruta `/invite` del cliente que
  captura el fragmento y envía el bearer no está implementada acá.
