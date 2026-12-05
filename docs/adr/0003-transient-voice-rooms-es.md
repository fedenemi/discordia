> Traducción al español de [`0003-transient-voice-rooms.md`](0003-transient-voice-rooms.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0003: Salas de voz transitorias

## Contexto

Los canales de voz necesitan salas cuyos participantes puedan encontrarse entre
sí e intercambiar señales WebRTC; la media en sí viaja peer-to-peer según
[ADR 0001](0001-peer-to-peer-webrtc-es.md), donde siete es el tamaño de grupo
previsto. Communications corre como más de un proceso, y cada socket lo mantiene
uno solo de ellos. La admisión depende de la decisión `connect_voice` de
Servers, que puede cambiar o dejar de estar disponible mientras alguien está en
una sala. La pertenencia a una sala es de corta duración, y los peers tienen que
poder distinguirse sin exponer el ID privado de la sesión de login.

## Decisión

Reutilizar la conexión autenticada `/ws`, la decisión `connect_voice` de Servers
y RabbitMQ. La voz usa rutas `voice.<channel>` separadas de las de texto y no
guarda historial de salas en MongoDB. Cada socket ocupa una sala; las pestañas y
los dispositivos son participantes independientes. Un nuevo ingreso recibe un ID
de participante temporal, nunca el ID privado de la sesión de login. Volver a
unirse a la sala actual conserva ese ID; cambiar de sala lo reemplaza e invalida
las señales viejas. Autorizar el destino antes de salir de la sala actual.

Cada proceso anuncia el roster de su sala local cuando alguien entra o sale,
incluido un cambio de sala, una desconexión o una revocación de acceso. También
anuncia el roster cada cinco segundos. Un ingreso les pide a los otros procesos
sus rosters. Un roster remoto expira después de quince segundos sin
actualización; los números de secuencia rechazan snapshots más viejos.
`voice_joined` confirma la admisión local, no el descubrimiento completo de
todos los participantes. Chequear el permiso al unirse, al señalizar y
periódicamente. Si Servers no puede responder, retirar la admisión a la voz sin
terminar la sesión de login. El logout usa el consumer de revocación de sesiones
existente.

## Motivo

Un diccionario local no puede encontrar sockets que mantiene otro proceso. Un
almacenamiento compartido o un líder de sala agregarían coordinación a estas
llamadas chicas. Los rosters transitorios reutilizan RabbitMQ. El administrador
de conexiones de texto no puede cumplir esta función directamente: requiere
secuencias persistidas y reproducción de historial.

## Consecuencias

El siguiente roster repara una actualización de presencia perdida. Las señales
perdidas nunca se reproducen; los clientes tienen que volver a unirse y negociar
de nuevo. Una falla de transporte retira la admisión local. Los otros procesos
quitan a los participantes de un proceso caído recién cuando expira el lease y
en su siguiente pasada de mantenimiento. Los chequeos de permisos son
secuenciales y tienen timeouts, así que pueden demorar esa pasada.

Los clientes tienen que cerrar las conexiones WebRTC cuando termina la
participación. El backend ni transporta ni termina directamente el audio
peer-to-peer. No reservamos siete lugares entre procesos; siete sigue siendo el
tamaño de grupo previsto en ADR 0001. Los observadores externos ahora reutilizan
estos rosters según [ADR 0004](0004-authorized-voice-observers-es.md).
Las declaraciones de micrófono ahora usan los snapshots existentes según
[ADR 0005](0005-own-microphone-state-es.md); el control de audio del cliente
sigue siendo aparte. No se requieren nuevas dependencias, migraciones ni
secretos.

El [protocolo de voz](../voice-protocol.md) define los comandos, los errores y
los límites.

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro; la decisión de arriba no cambia._

**Registrada** marca una opción que este registro o un documento vinculado ya
rechaza; el motivo se toma de ahí. **Comparable** marca una opción técnicamente
comparable descartada por la restricción citada; el repositorio no registra que
se haya evaluado cuando se tomó la decisión.

- **Registrada — un diccionario local de participantes por proceso.** No puede
  encontrar sockets que mantiene otro proceso ("Motivo").
- **Registrada — almacenamiento compartido para los rosters, o un líder de
  sala.** Cualquiera de los dos agrega coordinación a llamadas chicas; los
  rosters transitorios reutilizan RabbitMQ ("Motivo").
- **Registrada — reutilizar el administrador de conexiones de texto.** Requiere
  secuencias persistidas y reproducción de historial, que la voz no tiene
  ("Motivo").
- **Registrada — guardar el historial de salas en MongoDB o reproducir señales
  perdidas.** El estado de la sala es transitorio; el siguiente roster repara
  una actualización de presencia perdida y los clientes vuelven a unirse y
  negocian de nuevo después de una señal perdida.
- **Registrada — el ID de la sesión de login como identificador del peer.** Un
  ingreso recibe un ID de participante temporal y nunca el ID privado de la
  sesión.
- **Registrada — reservar siete lugares entre procesos.** Los lugares no se
  reservan; siete sigue siendo el tamaño de grupo previsto de
  [ADR 0001](0001-peer-to-peer-webrtc-es.md), que registra que ningún código lo
  hace cumplir.
- **Comparable — un servidor de media que mantenga el estado de la sala.**
  [ADR 0001](0001-peer-to-peer-webrtc-es.md) rechaza LiveKit y una SFU
  autoalojada, así que la pertenencia a la sala tiene que coordinarla el propio
  Communications.

El código fuente cambió desde que se escribió este registro, sin modificar la
decisión: la pasada de mantenimiento de cinco segundos ya no le consulta a
Servers sobre permisos. Los cambios de permisos ahora llegan como
`servers.permissions_changed.v1` y cada ingreso y cada señal siguen chequeando
el acceso actual
([protocolo de voz](../voice-protocol.md#cross-instance-lifecycle)).
