> Traducción al español de [`0011-channel-role-overrides.md`](0011-channel-role-overrides.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# Overrides de roles por canal

Estado: aceptada e implementada.

## Contexto

Los grants de roles se aplican a todo el servidor, pero una comunidad también necesita excepciones
que restrinjan o permitan un rol en un solo canal. Un miembro suele tener varios
roles, así que las reglas de canal en conflicto necesitan un ganador predecible. Cambiar esas
reglas es en sí una delegación: un gestor de roles limitado no debe usarlas para ganar ni
repartir poder. Cuando una regla quita acceso, los miembros con recursos de canal
abiertos en cualquier proceso de Communications también tienen que perderlos.

## Decisión y motivo

- Mantener separados los grants de roles del servidor y las excepciones por canal. Una restricción local
  no debe cambiar en silencio todos los demás canales.
- Usar heredar/permitir/denegar con precedencia según la jerarquía de roles. Gana el rol
  asignado más fuerte que tenga una decisión explícita; una regla ausente hereda al siguiente rol
  inferior, y la unión de grants del servidor es el valor por defecto solo cuando ningún rol decide.
  La posición cero se evalúa después de los roles positivos. Así, la jerarquía configurada del
  servidor resuelve de forma predecible tanto los conflictos restrictivos como los permisivos.
- Mantener el bypass de owner/admin y las reglas existentes de membresía, silenciamiento y tipo de canal.
  Las excepciones por canal no pueden fabricar autoridad de administrador en todo el servidor.
- Preservar el techo de delegación del gestor de roles, incluida la remoción de denegaciones.
  Una configuración aparentemente restrictiva puede convertirse en un grant al limpiarse.
  El reordenamiento verifica cada rol que se cruza, porque cambiar la precedencia puede tener el
  mismo efecto que cambiar una regla.
- Darles a los permisos de canal su propia revisión de edición persistente. Compartir las revisiones
  de metadatos haría que renombres no relacionados entren en conflicto; reiniciarla al eliminar
  permitiría que un formulario viejo sobrescriba una configuración posterior.
- Reutilizar el lock del servidor, la versión de acceso y el outbox transaccional. Mantienen
  consistentes la autorización, las ediciones concurrentes y la notificación guardada.
- Reutilizar los avisos por instancia de RabbitMQ y las decisiones nuevas de Servers. Cada
  proceso de Communications es dueño de sockets distintos; una cola de trabajo compartida dejaría sin aviso
  a algunos destinatarios. Un aviso no es autoridad de permisos y la entrega puede atrasarse.
- Quitar los recursos de canal cuando se pierde el acceso, manteniendo usable el login.
  La entrega de texto también tiene que volver a verificar el acceso; actualizar solo la navegación dejaría
  una suscripción vieja capaz de recibir contenido protegido.

El [contrato HTTP y de políticas](../contracts/channel-role-overrides-v1.md) exacto
define las seis capacidades de canal, las verificaciones de delegación, las revisiones y el rollout.
No hace falta ningún servicio, broker, variable de entorno ni dependencia nuevos. Servers
agrega una migración; el rollback nunca debe descartar en silencio restricciones activas.

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro; la decisión anterior no cambia._

**Registrada** marca una opción que este registro o un documento enlazado ya rechaza;
el motivo se toma de ahí. **Comparable** marca una opción técnicamente comparable
descartada por la restricción citada; el repositorio no registra que se haya
evaluado cuando se tomó la decisión.

- **Registrada — expresar una excepción por canal editando los grants del rol en el
  servidor.** Una restricción local cambiaría entonces en silencio todos los demás canales.
- **Registrada — compartir la revisión de metadatos del canal.** Los renombres no relacionados
  entrarían en conflicto con las ediciones de permisos.
- **Registrada — reiniciar la revisión de permisos cuando se elimina la última
  regla.** Un formulario viejo podría entonces sobrescribir una configuración posterior.
- **Registrada — una cola de trabajo compartida para el aviso de cambio.** Cada proceso de
  Communications es dueño de sockets distintos, así que una cola con consumidores en competencia dejaría sin aviso a algunos
  destinatarios.
- **Registrada — actualizar solo la navegación.** Una suscripción vieja podría seguir
  recibiendo contenido protegido, así que la entrega de texto también vuelve a verificar el acceso.
- **Registrada — un servicio, broker, variable de entorno o dependencia nuevos.**
  No hace falta ninguno; se reutilizan el lock del servidor, la versión de acceso y el outbox
  transaccional.
- **Comparable — reglas asociadas a miembros individuales.** Cada regla almacenada tiene
  como clave el canal, el rol y el permiso (`ChannelRoleOverride` en
  [`models.py`](../../app/modules/community/models.py)), y la precedencia viene
  de la jerarquía de roles. Una regla a nivel de miembro no tiene posición en esa
  jerarquía, así que necesitaría una segunda regla de precedencia y una segunda verificación
  de delegación.
- **Comparable — una unión plana de "la denegación siempre gana" o "el permiso siempre gana".** La
  decisión resuelve tanto los conflictos restrictivos como los permisivos según la jerarquía
  configurada; una regla plana ignoraría el orden que administran los gestores de roles.

## Consecuencias

- El acceso efectivo a un canal ahora depende del orden de los roles además de los grants, así que
  reordenar roles se verifica como un cambio de regla para cada rol que se cruza.
- Limpiar una regla restrictiva puede funcionar como un grant, así que quitar una denegación también
  está sujeto al techo de delegación del gestor de roles.
- Las excepciones por canal nunca crean autoridad de administrador en todo el servidor, y
  el bypass de owner/admin y las reglas de membresía, silenciamiento y tipo de canal siguen aplicándose.
- Los avisos de cambio pueden atrasarse; las decisiones nuevas de Servers siguen siendo la autoridad, y la
  entrega de texto tiene que volver a verificar el acceso en lugar de confiar en la navegación actualizada.
- Servers agrega una migración y ningún servicio, broker, variable de entorno ni
  dependencia nuevos; el rollback nunca debe descartar en silencio restricciones activas.
