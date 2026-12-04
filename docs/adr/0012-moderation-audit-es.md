> Traducción al español de [`0012-moderation-audit.md`](0012-moderation-audit.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# Registro de auditoría de moderación

Estado: aceptada e implementada.

## Contexto

Los moderadores silencian y banean miembros y eliminan mensajes, y un servidor necesita un
registro confiable de quién le hizo qué a quién. Esa evidencia tiene que coincidir con lo que realmente
se commiteó y tiene que sobrevivir a la remoción de la membresía que provoca un ban. Los silenciamientos y
los bans viven en Servers, mientras que las eliminaciones de mensajes ocurren en Communications, que
es dueño de los mensajes y cuya base de datos Servers no debe consultar. El registro en sí
expone el historial de moderación, así que leerlo requiere autorización actual y no debe
filtrar el contenido de los mensajes ni las entradas de otro servidor.

## Decisión y motivo

- Guardar entradas de auditoría inmutables y con alcance de servidor en Servers, porque Servers es dueño de
  la autoridad de moderación, los silenciamientos, los bans y la política de autorización del catálogo.
- Escribir las entradas de silenciamiento y ban en la misma transacción de PostgreSQL que su
  transición autoritativa. Una escritura asincrónica separada podría perder evidencia o
  registrar una operación que hizo rollback.
- Tratar la revocación como otra entrada en lugar de editar el historial. El vencimiento natural es
  evaluación de estado, no una acción de un moderador.
- Preservar directamente los UUIDs de usuario en lugar de las filas de membresía. La remoción de la membresía es
  parte del comportamiento del ban y no debe borrar la identidad del actor ni del objetivo.
- Ingerir las eliminaciones de mensajes hechas por moderadores desde Communications mediante un evento estricto,
  sin contenido y versionado. Communications sigue siendo dueño de los mensajes y de
  la autoría; Servers no consulta su base de datos.
- Usar entrega al-menos-una-vez con el ID de outbox de Communications como identidad de origen
  única. Los duplicados exactos son inofensivos y la reutilización en conflicto se rechaza.
- Mantener opaco el cursor público y resolver su anchor de timestamp/UUID solo después de la
  autorización actual. Esto evita que cursores ajenos revelen entradas y
  da páginas deterministas, de la más nueva a la más vieja, cuando los timestamps empatan.
- Exponer solo IDs estables. Los nombres siguen siendo propiedad de Users, y el contenido de los mensajes, los motivos,
  las credenciales y los detalles del broker quedan fuera de la respuesta de auditoría.
- Hacer backfill solo de los hechos que se pueden reconstruir de forma segura a partir de las filas conservadas de silenciamientos y bans.
  Las eliminaciones de mensajes históricas no tienen una identidad de moderador conservada y no pueden
  recrearse honestamente.
- Eliminar las entradas con la limpieza terminal existente del servidor. DIS-70 no
  introduce un archivo global de staff ni una segunda autoridad de moderación.

Las reglas exactas de HTTP, eventos, paginación, rollout y privacidad están definidas por el
[contrato de auditoría de moderación v1](../contracts/moderation-audit-v1.md). La funcionalidad agrega
una migración de PostgreSQL y una cola de trabajo de RabbitMQ, sin ninguna variable de entorno
ni dependencia de runtime nuevas. El rollback es solo hacia adelante una vez que existe historial.

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro; la decisión anterior no cambia._

**Registrada** marca una opción que este registro o un documento enlazado ya rechaza;
el motivo se toma de ahí. **Comparable** marca una opción técnicamente comparable
descartada por la restricción citada; el repositorio no registra que se haya
evaluado cuando se tomó la decisión.

- **Registrada — escribir las entradas de silenciamiento y ban de forma asincrónica.** Una escritura separada
  podría perder evidencia o registrar una operación que hizo rollback, así que la entrada
  comparte la transacción de su transición.
- **Registrada — editar una entrada cuando se revoca una sanción.** La revocación es
  otra entrada; el vencimiento natural es evaluación de estado, no una acción de un moderador.
- **Registrada — referenciar filas de membresía.** Un ban quita la membresía, y
  eso no debe borrar la identidad del actor ni del objetivo, así que se guardan los UUIDs de usuario.
- **Registrada — que Servers lea las eliminaciones de mensajes desde la base de datos de
  Communications.** Communications es dueño de los mensajes y de la autoría; en cambio, Servers ingiere un
  evento estricto, sin contenido y versionado.
- **Registrada — hacer backfill de las eliminaciones de mensajes históricas.** No tienen una identidad
  de moderador conservada y no pueden recrearse honestamente.
- **Registrada — un cursor resuelto antes de la autorización.** El anchor del cursor
  opaco se resuelve solo después de la verificación de autorización actual, así que un cursor
  ajeno no puede revelar entradas.
- **Registrada — nombres, contenido de mensajes o motivos en la respuesta.** Los nombres pertenecen
  a Users; solo se exponen IDs estables.
- **Registrada — un archivo global de staff o una segunda autoridad de moderación.** La
  funcionalidad no introduce ninguno de los dos; las entradas se eliminan con la limpieza terminal
  del servidor.
- **Comparable — un servicio de auditoría separado, o que el registro sea propiedad de Communications.**
  Servers es dueño de la autoridad de moderación, los silenciamientos, los bans y la política de autorización,
  y los
  [estándares de ingeniería](../../../discordia-infra/docs/engineering-standards.md#services-and-boundaries)
  permiten un servicio nuevo solo cuando la propiedad y el costo operativo lo justifican.

## Consecuencias

- Un silenciamiento o un ban y su entrada de auditoría se commitean o hacen rollback juntos; el historial es
  de solo agregado, y la revocación agrega una entrada en lugar de editar una.
- Las eliminaciones de mensajes llegan mediante un evento sin contenido con entrega
  al-menos-una-vez; la identidad de origen hace inofensivos los duplicados exactos y rechaza
  la reutilización en conflicto.
- Las respuestas exponen solo IDs estables. Los nombres siguen siendo propiedad de Users, y el contenido
  de los mensajes y los motivos no están disponibles desde el registro.
- El backfill cubre solo los silenciamientos y bans conservados. Las eliminaciones de mensajes
  históricas no aparecen porque no se conservó la identidad de su moderador.
- La funcionalidad agrega una migración y una cola de trabajo de RabbitMQ. El rollback es
  solo hacia adelante una vez que existe historial, y las entradas desaparecen con la limpieza
  terminal del servidor.
