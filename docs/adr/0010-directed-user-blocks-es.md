> Traducción al español de [`0010-directed-user-blocks.md`](0010-directed-user-blocks.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0010: Bloqueos dirigidos entre usuarios y decisiones de contacto privado

- Estado: aceptada
- Fecha: 2026-10-19

## Contexto

El titular de una cuenta necesita una forma de impedir que una cuenta específica lo contacte
de forma privada, mediante mensajes directos y llamadas privadas. Esa preferencia es
entre dos cuentas, así que es un dato de identidad, pero se aplica en
Communications, que es dueño del historial de mensajes, el estado de las llamadas y las demás reglas
de admisión. La regla tiene que aplicarse de forma consistente a mensajes y llamadas, sobrevivir a
requests repetidos o concurrentes, y no debe decirle a la otra cuenta quién
la bloqueó.

## Decisión

Users persiste cada bloqueo como el par dirigido `(blocker_user_id,
blocked_user_id)`. Si A bloquea a B, se rechaza un intento de contacto privado de B hacia A;
de A hacia B no se rechaza por esa relación. Una clave primaria compuesta provee idempotencia
durable para requests repetidos y concurrentes, y una restricción check rechaza
los autobloqueos. Ambas cuentas quedan referenciadas en lugar de copiar datos de perfil.

Los llamadores autenticados por Gateway pueden crear, eliminar, inspeccionar y paginar solo las relaciones
de las que son dueños. Los comandos de bloqueo y desbloqueo devuelven respuestas `204` vacías y son idempotentes.
El listado está acotado y se basa en cursor. Ninguna operación borra conversaciones existentes,
termina llamadas, cambia perfiles ni revela quién bloqueó a otra cuenta.

Communications le pregunta a Users de forma sincrónica si un iniciador puede contactar de forma privada a un
destinatario. La respuesta exclusiva para servicios contiene solo `allowed`; no devuelve una
fila de bloqueo ni la identidad del actor. El endpoint usa una credencial separada de la del ingreso por
Gateway. Communications debe aplicar un resultado de rechazo antes de aceptar un nuevo mensaje
directo o una llamada privada, mientras conserva la responsabilidad sobre el historial de mensajes, el estado de las llamadas
y sus demás reglas de admisión.

## Alternativas y consecuencias

Se rechazó guardar los bloqueos en Communications porque la preferencia entre cuentas
pertenece a la identidad y debe aplicarse de forma consistente en mensajes y llamadas. Se rechazó copiar la
relación en cada subsistema de comunicación porque réplicas independientes
podrían divergir después de una entrega parcial. Una decisión sincrónica de Users provee una única
autoridad actual; la contrapartida es que Communications debe fallar cerrado o devolver un
error de dependencia cuando Users no puede responder.

Publicar eventos de bloqueo sigue siendo una posible optimización posterior, pero este issue no introduce
ningún cache ni evento. Un cache así necesitaría una semántica explícita de frescura, invalidación
y failover antes de poder autorizar contactos.

La tabla empieza vacía y no necesita backfill. Su creación toma bloqueos comunes de catálogo y de
claves foráneas, pero no reescribe `users`. El acceso en ejecución se limita a select,
insert y delete. El downgrade elimina todas las decisiones de bloqueo persistidas y es intencionalmente
destructivo de datos; un rollback en producción debería restaurar el código conservando el esquema
nuevo, salvo que la pérdida se haya aceptado explícitamente.

## Compatibilidad y despliegue

Todas las operaciones HTTP son aditivas bajo los namespaces existentes de la versión uno. Deployá la
migración `0002_user_blocks` antes que la aplicación de Users porque la readiness requiere
esa revisión y esa tabla. Los clientes públicos existentes no se ven afectados. Configurá la misma
credencial interna en Users y en su consumer autorizado de Communications antes de
habilitar la aplicación de la regla; nunca expongas el endpoint privado a través de Gateway como una ruta
para clientes. Deployá la aplicación de la regla en Communications solo después de que el endpoint de decisión de Users sea
alcanzable, y luego verificá el bloqueo, el reintento, la recarga, el desbloqueo y ambas direcciones de contacto.
