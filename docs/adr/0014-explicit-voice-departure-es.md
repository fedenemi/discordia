> Traducción al español de [`0014-explicit-voice-departure.md`](0014-explicit-voice-departure.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0014: La salida explícita de la voz detiene los medios locales de inmediato

## Contexto

Las personas necesitan salir de una llamada de voz, o cancelar una unión pendiente, sin
navegar a otro lado. Salir involucra los medios locales (conexiones con pares, captura del micrófono y
reproducción) además del roster de la sala que mantiene Communications, y la red
puede fallar entre ambas cosas. Los medios WebRTC ya establecidos no se detienen cuando se cierra su socket.
El trabajo pendiente de captura, refresco, roster o SDP del intento del que se salió todavía
puede completarse después.

## Decisión

Web y Android ofrecen una salida explícita sin navegar a otro lado, además de la cancelación
mientras se une. Un intento del que se salió es terminal; volver a unirse crea uno nuevo.
Se cierran las conexiones con pares y se detiene la captura del micrófono antes de notificar al backend.
Web además detiene las pistas recibidas y desacopla la reproducción; Android libera la captura nativa.

Se envía el `voice_leave` existente cuando el participante y el socket abierto están disponibles,
y después se cierra el socket de voz dedicado de ese intento. La limpieza por desconexión es la alternativa
si el comando no llega. La confirmación visible describe el apagado del audio
local, no la eliminación confirmada en cada observador remoto.

## Motivo y consecuencias

Esperar `voice_left` mantendría el micrófono activo durante una falla de red.
Cerrar solo el socket dejaría funcionando los medios WebRTC ya establecidos. Mantener abierto el
socket de voz después de una salida explícita es innecesario para estos clientes: la mensajería,
la observación de voz y los feeds de no leídos son dueños de sockets separados.

El login sigue activo: un participante de voz temporal no es la sesión de login.
Los rosters remotos convergen mediante los anuncios y leases existentes de Communications;
la salida del último participante deja el roster vacío, sin eliminar el canal.
Los observadores pueden mantener vivos los recursos de sala del broker aunque no quede ningún participante.

El trabajo pendiente de captura, refresco, roster y SDP tiene que verificar la propiedad del intento/par
antes de continuar; los callbacks tardíos no pueden restaurar los medios ni sobrescribir una UI más nueva.
No se introduce ningún protocolo de acuse nuevo, cola de reintentos, endpoint, dependencia, configuración
ni migración. Reintentar negocia una participación nueva y nunca reproduce de nuevo
el SDP/ICE anterior. Ver el [protocolo de salas](../../../discordia-communications/docs/voice-protocol.md)
y la [verificación](../voice-departure.md).

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro; la decisión
de arriba no cambia._ Las opciones de abajo se toman de este ADR o de un documento enlazado; esta
sección solo las reúne.

- **Registrada — esperar `voice_left` antes de detener los medios.** Mantendría el
  micrófono activo durante una falla de red.
- **Registrada — cerrar solo el socket.** Los medios WebRTC ya establecidos seguirían funcionando.
- **Registrada — mantener abierto el socket de voz después de una salida explícita.** Es
  innecesario para estos clientes: la mensajería, la observación de voz y los feeds de no leídos son dueños de
  sockets separados.
- **Registrada — un protocolo de acuse nuevo o una cola de reintentos para salir.** No se
  introduce ninguno; la limpieza por desconexión es la alternativa, y la confirmación visible describe
  solo el apagado del audio local.
- **Registrada — reutilizar un intento del que se salió para volver a unirse.** Un intento del que se salió es terminal;
  reintentar negocia una participación nueva y nunca reproduce de nuevo el SDP o ICE anterior, así que los callbacks
  tardíos no pueden restaurar los medios.
