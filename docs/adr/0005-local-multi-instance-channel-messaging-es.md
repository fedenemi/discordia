> Traducción al español de [`0005-local-multi-instance-channel-messaging.md`](0005-local-multi-instance-channel-messaging.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0005: Mensajería de canales local con múltiples instancias

- Estado: aceptada
- Fecha: 2026-09-18
- Issue: DIS-134

## Contexto

Communications persiste los mensajes de canal ordenados en MongoDB y es dueño de cada
WebSocket activo después de que Gateway autentica su upgrade HTTP. Un mapa de suscripciones
local al proceso puede entregar a los sockets de un proceso, pero no puede alcanzar a destinatarios conectados a
otro proceso. La plataforma local ya opera RabbitMQ para eventos de dominio y
necesita un camino multi-instancia inspeccionable sin introducir otra dependencia.

La autenticación, la autorización de canales, la persistencia y la distribución en vivo son
decisiones distintas. Mezclarlas pondría permisos de negocio en Kong,
convertiría a RabbitMQ en una base de datos de mensajes accidental o permitiría que una sesión válida eluda
la membresía actual del canal.

## Decisión

Correr dos procesos de Communications detrás de un upstream round-robin explícito de Kong. Ambos
comparten el replica set de MongoDB de Communications y el broker RabbitMQ.

Para cada canal activo en cada proceso, `RabbitMQFanoutAdapter` declara una cola
exclusiva de auto-borrado y la vincula a la routing key del canal en el exchange directo durable
`discordia.realtime`. Los mensajes publicados no son persistentes. Esto
hace que RabbitMQ copie un evento en vivo a cada proceso que tenga destinatarios locales actuales
sin retener tráfico de sockets cuando nadie está escuchando.

El orden de las operaciones es:

1. Gateway valida el JWT de acceso y la sesión actual de Users, elimina la identidad
   pública de la entrada y reenvía headers de identidad confiables.
2. Communications le pide a Servers el permiso actual del canal.
3. Communications commitea en MongoDB el mensaje, los identificadores estables, la secuencia del canal y el
   registro de outbox del evento de dominio.
4. El emisor recibe `message_ack` para ese resultado durable.
5. Communications publica ese mismo resultado persistido en el exchange de fan-out
   transitorio; cada proceso lo reenvía a sus sockets locales suscriptos.

Si el paso 5 falla, el mensaje sigue commiteado y el emisor recibe
`delivery_unavailable` después de su confirmación. Los destinatarios se recuperan con
`subscribe.after`; MongoDB —no RabbitMQ— es la fuente de reintentos e historial. Los clientes deben
deduplicar por la identidad persistida del mensaje y conservar la secuencia de canal más alta.

El fan-out de RabbitMQ es una dependencia de readiness cuando está configurado. La liveness del proceso sigue siendo
independiente. Cada proceso de Communications es dueño de sus recursos del broker y los cierra. El
publisher de eventos, el consumer de revocaciones y el adaptador de fan-out usan conexiones separadas para que
sus ciclos de vida y las fallas de sus canales no acoplen silenciosamente tres responsabilidades.

## Límite de autenticación y autorización

Kong autentica solo el handshake del WebSocket. Verifica RS256 y le pregunta a Users por
el estado actual de la sesión/cuenta sin cache. Una vez hecho el upgrade, Kong hace de proxy de bytes y
no puede volver a ejecutar esa política para los comandos. Por eso Communications autoriza las operaciones de suscripción
y envío contra Servers y consume eventos de revocación para desalojar los
sockets existentes. El fan-out nunca transporta credenciales ni otorga acceso; distribuye un evento
solo después de que la operación de envío fue autorizada y persistida.

Users publica las filas de outbox de revocación de sesiones commiteadas con entrega at-least-once.
Esto está separado a propósito de la corrección del logout sincrónico: el estado de sesión commiteado de Users
rechaza el tráfico nuevo de inmediato, mientras que el evento cierra las conexiones que
hicieron upgrade antes de ese commit. Cada instancia de Communications usa su propia cola de revocación estable y
durable, así que un evento espera si el consumer de esa instancia se desconecta;
compartir una cola balancearía la aplicación de forma incorrecta. Un evento de sesión cierra solo
los sockets que llevan su `session_id`, mientras que la pérdida de membresía cierra todas las sesiones del
usuario. El desalojo en Communications es idempotente.

El verificador aislado de Infra usa un fixture determinístico del contrato de Servers porque el
productor real se entrega por separado en DIS-150. El fixture no es un sustituto de la autorización
de producción y solo es alcanzable dentro del proyecto temporal de Compose.

## Alternativas rechazadas

- **Fan-out local al proceso:** no puede alcanzar sockets conectados a la otra instancia.
- **Change streams de MongoDB:** acoplarían la entrega a sockets a detalles internos de la persistencia y
  requerirían un contrato de resume token/fallas que este proyecto local no necesita.
- **Una nueva dependencia de Redis:** agrega otra superficie de credenciales, salud y operación
  cuando RabbitMQ ya provee la semántica requerida de copia a cada suscriptor.
- **Colas de fan-out durables por canal:** retienen eventos sin sockets destinatarios y
  duplican la responsabilidad de recuperación que ya tiene el historial ordenado en MongoDB.
- **Una única cola de revocación compartida:** enviaría cada evento a un solo consumer de
  Communications en competencia, aunque cualquiera de los procesos puede ser dueño de un socket afectado.
- **Autorización de dominio en el Gateway:** Kong no es dueño de la membresía ni de los permisos de canal
  y no puede inspeccionar comandos después del upgrade del WebSocket.
- **Verificaciones de sesión solo con el JWT:** el logout o la suspensión seguirían aceptándose hasta la expiración
  del token, lo que contradice el contrato de sesión actual.

## Consecuencias

- El stack local corre dos contenedores de Communications y RabbitMQ antes de ejercitar
  la mensajería a través del Gateway.
- Una caída de RabbitMQ saca a las instancias de Communications de readiness, pero no borra
  los mensajes aceptados ni hace que la liveness sea falsa.
- El fan-out en vivo es at-most-once y puede duplicarse ante resultados inciertos de publicación/red;
  la recuperación al reconectar y la deduplicación en el cliente son partes obligatorias del
  protocolo.
- Kong elige un upstream solo para el handshake; los WebSockets establecidos se quedan en
  el proceso elegido.
- La identidad, la topología, la capacidad y el deploy del broker en producción siguen siendo decisiones
  de deploy separadas. La reutilización local de una única credencial de desarrollo no es un modelo de
  mínimo privilegio para producción.

## Verificación

La aserción aislada `scripts/assert-multi-instance-channel-messaging.sh` crea
claves y almacenamiento temporales, levanta Users, Gateway, MongoDB, RabbitMQ y dos
procesos de Communications reales, y verifica la autenticación, el acceso denegado al canal, dos
bindings de fan-out específicos de cada proceso, los mensajes persistidos, la entrega a ambos clientes, un
mensaje realmente perdido mientras estaba desconectado, la recuperación ordenada basada en secuencia, el rechazo de nuevos
handshakes y el desalojo de sockets establecidos después del logout, y la falla de readiness
durante la interrupción del broker.
