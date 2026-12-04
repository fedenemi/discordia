> Traducción al español de [`0006-private-call-coordination.md`](0006-private-call-coordination.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0006: Estado de control compartido para las llamadas privadas

## Contexto

Dos usuarios en una conversación de mensajes directos necesitan llamadas uno a
uno. Un destinatario puede tener varias pestañas o dispositivos, y exactamente
uno de ellos tiene que terminar con la llamada aceptada, mientras que cada
usuario participa en como máximo una llamada a la vez. Esos sockets pueden
estar en manos de distintos procesos de Communications. Users sigue siendo la
autoridad para las sesiones y las decisiones de contacto. La media sigue siendo
peer-to-peer según [ADR 0001](0001-peer-to-peer-webrtc-es.md), así que solo el
estado de control (timbre, aceptación, rechazo, cancelación y corte) necesita
coordinación.

## Decisión

Reutilizar `/ws` de Gateway, las decisiones de contacto de Users, MongoDB y
RabbitMQ. Mantener un documento de llamada privada que contiene a ambos
participantes, los endpoints de socket seleccionados, el estado, la revisión y
los plazos. Un índice multikey único cubre a ambos usuarios solo mientras la
llamada está sonando o activa. Las escrituras condicionales resuelven la
aceptación, el rechazo, la cancelación y el corte entre procesos.

Hacer sonar cada socket admitido del destinatario; la primera aceptación
selecciona uno. Cada usuario puede tener una llamada privada en curso. El socket
de quien llama se selecciona al iniciar. Las otras pestañas observan el estado
pero no pueden negociar ni cortar una llamada activa. El estado ocupado por una
llamada privada no reserva salas de voz de servidores.

El timbre termina después de 30 segundos, incluso cuando el destinatario está
desconectado. Cada endpoint seleccionado tiene un lease de proceso independiente
de 15 segundos que se renueva cada cinco segundos, después de una confirmación
acotada del broker de un hint de estado sin contenido. Una conexión AMQP abierta
por sí sola no puede probar que el broker está respondiendo.
La desconexión o la revocación de la sesión termina su llamada. Un proceso
caído deja de renovar; otro proceso lo hace expirar. La reconexión crea otro
endpoint y nunca transfiere la propiedad automáticamente.
La pérdida de la membresía en una comunidad conserva los sockets solo privados porque las llamadas usan
autorización de MD/contacto. Un socket que despacha comandos de comunidad
conserva la política existente de expulsión de comunidad; marcarlo antes de las esperas de admisión, aunque la admisión esté pendiente.

Publicar hints de control en `call.user.<user UUID>` usando el exchange de
tiempo real existente. Cada proceso interesado es dueño de su propia cola
transitoria. Ante los hints y en la reconciliación de cinco segundos, leer de
MongoDB el estado autorizado actual. Enviar
SDP/ICE de forma transitoria solo entre los endpoints seleccionados; nunca
guardarlo ni reproducirlo. Retener la metadata de las llamadas terminadas por
al menos 24 horas y después dejar que TTL la elimine. Los IDs de intento de
inicio retenidos recuperan el mismo resultado; una entrada de conversación
distinta genera un conflicto.

## Por qué

Los rosters existentes de las salas de voz son eventualmente consistentes. Dos
locks locales podrían aceptar ambos dispositivos distintos o admitir llamadas
superpuestas. Un único documento de base de datos da la decisión atómica
necesaria sin transacciones de reserva separadas. Un nuevo líder o un protocolo
de solicitud/respuesta por el broker agregaría coordinación de failover cuando
el servicio ya es dueño de MongoDB. Un registro global de usuarios conectados es
innecesario: el timeout fijo del timbre también cubre a un destinatario
desconectado.

## Consecuencias

Se requieren una migración aditiva y permisos de runtime acotados a la
colección. La readiness necesita `listIndexes` sobre esta colección para
verificar el filtro parcial de unicidad exacto; el nombre de un índice por sí
solo no puede probar la regla de reserva.
El commit del estado y la publicación transitoria están separados: un ACK
prueba el cambio de estado, no la entrega. Las lecturas periódicas reparan la
pérdida de control sin un outbox nuevo. La observación de plazos puede esperar a
la siguiente pasada de mantenimiento sana. Los relojes tienen que estar
sincronizados entre procesos. Después de que expira la retención de la
metadata, un ID de intento viejo no debe reintentarse automáticamente.

Users sigue siendo la autoridad de sesiones y bloqueos. Chequear la membresía al
MD en los comandos y en la entrega, y el permiso de contacto en la dirección
original al iniciar y al aceptar. Bloquear no termina una llamada activa. El
logout llega a los sockets existentes a través de la revocación asíncrona. Los
clientes tienen que cerrar la media WebRTC al terminar o al perder el socket;
el backend no puede detener físicamente el audio peer ya negociado.
La decisión de contacto de Users es una lectura en un momento dado, no una
transacción atómica con la escritura de admisión posterior en MongoDB.

El [contrato de wire](../private-calls.md) define los comandos, los errores y el
despliegue.

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro; la decisión de arriba no cambia._

**Registrada** marca una opción que este registro o un documento vinculado ya
rechaza; el motivo se toma de ahí. **Comparable** marca una opción técnicamente
comparable descartada por la restricción citada; el repositorio no registra que
se haya evaluado cuando se tomó la decisión.

- **Registrada — reutilizar los rosters de las salas de voz.** Son
  eventualmente consistentes, lo que no permite resolver quién aceptó una
  llamada ("Por qué").
- **Registrada — un lock dentro de cada proceso.** Dos locks locales podrían
  aceptar ambos dispositivos distintos o admitir llamadas superpuestas ("Por
  qué").
- **Registrada — transacciones de reserva separadas.** Un único documento de
  base de datos con escrituras condicionales da la decisión atómica sin ellas.
- **Registrada — un líder, o un protocolo de solicitud/respuesta por el
  broker.** Cualquiera de los dos agrega coordinación de failover cuando el
  servicio ya es dueño de MongoDB ("Por qué").
- **Registrada — un registro global de usuarios conectados.** El timeout fijo
  de 30 segundos del timbre ya cubre a un destinatario desconectado.
- **Registrada — tratar una conexión AMQP abierta como prueba de que está
  viva.** No puede probar que el broker está respondiendo, así que el lease se
  renueva solo después de una confirmación acotada del broker.
- **Registrada — guardar o reproducir SDP e ICE.** Viajan de forma transitoria
  solo entre los dos endpoints seleccionados.
- **Registrada — un outbox nuevo para los hints de control.** Los hints no
  tienen contenido; las lecturas periódicas del estado actual reparan un hint
  perdido ("Consecuencias").
- **Registrada — mover automáticamente una llamada activa a un socket
  reconectado.** Una reconexión crea otro endpoint y nunca transfiere la
  propiedad.
- **Comparable — un servidor de media o un servicio de llamadas gestionado para
  las llamadas privadas.** [ADR 0001](0001-peer-to-peer-webrtc-es.md) mantiene
  la media peer-to-peer, así que acá solo el estado de control necesita
  coordinación.
