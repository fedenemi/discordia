> Traducción al español de [`0004-authorized-voice-observers.md`](0004-authorized-voice-observers.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0004: Observadores de voz autorizados

- Estado: aceptada
- Fecha: 2026-10-03

## Contexto

Las personas que están fuera de una sala de voz necesitan ver quién está en ella
sin unirse a la sala ni obtener acceso a la media.
[ADR 0003](0003-transient-voice-rooms-es.md) ya mantiene rosters transitorios de
las salas entre los procesos de Communications, y su descubrimiento es eventual.
Ver un canal se rige por el permiso `view_channels` de Servers, que es distinto
de `connect_voice`. Los nombres pertenecen a Users, así que una vista de
presencia no debe convertirse en otro owner de los datos de perfil.

## Decisión

Reutilizar `/ws` y las salas de voz transitorias existentes. Un socket puede
observar hasta 50 canales de voz con `voice_watch` / `voice_unwatch`, con
independencia de unirse a una sala. Servers tiene que otorgar `view_channels` y
confirmar el servidor solicitado y el tipo de voz; observar nunca otorga
`connect_voice` ni crea un participante.

Enviar un roster `voice_presence` completo al empezar a observar y en los
cambios posteriores de la sala. Cada evento reemplaza la lista anterior de ese
canal, incluida una lista vacía después de la última salida. Volver a chequear
la visibilidad antes de cada entrega a un observador y durante el mantenimiento
existente. Perder la visibilidad retira la observación; el logout, la pérdida
de la membresía, el borrado del canal, la desconexión y la falla del broker la
limpian.

Los observadores comparten el binding de RabbitMQ de la sala y el
descubrimiento de rosters remotos. Mantener viva una sala mientras queden
participantes u observadores. Los sockets observadores nunca reciben SDP/ICE.
Devolver solo IDs de participante/usuario; Users resuelve los nombres actuales.

## Alternativa y consecuencias

Un almacenamiento de presencia separado o un servicio nuevo duplicarían al owner
del roster. Que el cliente consulte periódicamente agregaría solicitudes
repetidas sin reparar el orden distribuido. Los reemplazos completos toleran
snapshots duplicados de forma más simple que los deltas de entrada/salida. El
descubrimiento sigue siendo eventual: una lista inicial vacía no prueba que
todas las instancias remotas hayan respondido. Los leases existentes reparan
las salidas perdidas.

No se agrega polling del cliente, historial, migración, dependencia ni variable
de entorno. El límite de observación por socket acota las suscripciones, no el
tamaño global distribuido de la sala. Todavía hace falta la revalidación
periódica con Servers porque los cambios de rol no tienen un contrato de
eventos; una falla del proveedor retira la observación sin terminar la sesión
de login.
