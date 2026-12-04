> Traducción al español de [`0007-platform-status-ownership-and-polling.md`](0007-platform-status-ownership-and-polling.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# Ownership del estado de la plataforma y actualizaciones

Estado: aceptada; la elección de polling fue reemplazada por el
[ADR 0008](0008-payload-dispatch-live-updates-es.md) y se quitó de Web y
Android en DIS-391, que además agregó el evento en vivo `platform.status.changed`.
El ownership de Users se mantiene. La página de estado de Backoffice no cambia hasta DIS-392.

## Contexto

El staff de la plataforma necesita declarar incidentes, cada uno con un título, una descripción, un tipo y una lista de
servicios afectados, y Web y Android necesitan mostrarlos. El
[contrato](../contracts/platform-status-v1.md) define el estado como estado declarado,
no como el resultado de sondeos de salud. La capacidad necesita un servicio dueño y una forma
de que los clientes se enteren de los cambios. El [ADR 0001](0001-consolidate-service-boundaries-es.md)
evita nuevos servicios sin una necesidad de escalado o de ownership, y la autorización del staff
ya vive en Users.

## Decisión

Mantener los incidentes declarados por el staff en un módulo separado de Users y en su base de datos PostgreSQL.
Reutilizar las sesiones actuales y la autorización del staff. Backoffice escribe; Web y Android
leen a través del Gateway. No agregar otro servicio para esta capacidad pequeña.

Los clientes hacen polling al hacer login, al volver al primer plano y cada 30 segundos después de una lectura completada.
No se agrega ningún evento de RabbitMQ: los anuncios infrecuentes toleran esta demora. El chat en vivo sigue
necesitando fan-out por el broker porque los sockets conectados pertenecen a procesos distintos.

## Alternativas descartadas

Esta sección se agregó el 2026-12-04, después de la decisión. Enumera las opciones técnicamente
comparables y por qué se prefiere la decisión de arriba bajo restricciones que el
repositorio documenta. No es el registro de una discusión mantenida cuando se tomó la decisión,
salvo donde cita el texto de la Decisión.

- **Un servicio de estado dedicado con su propia base de datos.** Agregaría un deploy, una
  base de datos y un upstream en el Gateway para una sola capacidad pequeña, algo que el
  [ADR 0001](0001-consolidate-service-boundaries-es.md) rechaza cuando no hay necesidad de escalado
  ni de ownership. Mantendría los incidentes legibles mientras Users está caído, pero no
  mientras el Gateway está caído, así que tampoco sería una página de caídas independiente.
- **Servers o Notifications como dueño.** Los incidentes abarcan toda la plataforma y los
  escribe el staff de la plataforma. Users es dueño del estado global del staff
  ([arquitectura del sistema](../system-architecture-es.md)); Servers es dueño de los datos con alcance de comunidad,
  y Notifications es dueño del estado y la entrega de notificaciones. Cualquiera de los dos tendría un
  hecho fuera de su ownership, con la misma dependencia del Gateway.
- **Estado calculado a partir de sondeos de salud.** Un sondeo informa si un endpoint respondió
  desde donde corrió el sondeo. Un incidente es un título, una descripción, un tipo
  y una lista de servicios afectados escritos por el staff, y el [contrato](../contracts/platform-status-v1.md)
  define el estado como estado declarado. No se incluyen sugerencias basadas en sondeos.
- **Enviar los cambios por RabbitMQ y el WebSocket existente en lugar de hacer polling.** La
  Decisión registra el motivo por el que no se eligió en su momento: los anuncios infrecuentes toleran una
  demora de 30 segundos. El [ADR 0008](0008-payload-dispatch-live-updates-es.md) adoptó después
  esta opción para todas las actualizaciones en vivo, como indica la línea de estado de arriba.

## Consecuencias

Users es, deliberadamente, dueño de una capacidad operativa pequeña más allá de la identidad. Su falla,
o una falla del Gateway, también impide leer el estado; esta no es una página de caídas independiente.
“Operativo” significa que no hay ningún incidente declarado, no que los sondeos de salud pasen. Las lecturas fallidas
muestran datos no disponibles/desactualizados. La degradación tiene prioridad sobre el mantenimiento.

Los UUID de publicación hacen que los reintentos explícitos sean seguros. Se conservan el contenido y el autor originales;
la resolución conserva el primer resolutor/momento. No se incluyen edición, borrado ni sugerencias
automáticas basadas en sondeos. Ver el [contrato](../contracts/platform-status-v1.md).
