> Traducción al español de [`0002-confirmed-user-suspension.md`](0002-confirmed-user-suspension.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0002: Selección explícita de la cuenta y suspensión confirmada

- Estado: aceptada
- Fecha: 2026-10-19

## Contexto

El staff necesita suspender cuentas antes de que esté disponible el directorio paginado de usuarios,
que es un trabajo aparte. La sesión, el cliente del Gateway y el contrato de suspensión de Users ya existen.

## Decisión

- Aceptar un UUID completo, normalizarlo y mostrar ese ID exacto en un paso de
  confirmación aparte. Cancel no envía nada; el envío bloquea el objetivo y los controles.
  Mantener esta acción en `features/users` para que el directorio de usuarios pueda proveer la selección más adelante.
- Usar el cliente autenticado compartido para un
  `POST /api/v1/users/admin/{id}/suspensions` sin cuerpo. Users autoriza al staff y es dueño de la
  transición atómica de estado, auditoría y credenciales. Sin credenciales privilegiadas en el cliente.
- Mostrar la suspensión confirmada solo después de la respuesta de éxito vacía. Esto también cubre
  una cuenta ya suspendida. Es el resultado de un comando, no una vista continuamente en vivo.
- Preservar la única renovación/repetición del cliente compartido después de `401 invalid_session`:
  el Gateway rechazó esa solicitud antes de la operación. Un 403 no renueva ni hace logout.
- Nunca repetir automáticamente un resultado de red incierto. Conservar el ID revisado,
  explicar que el comando pudo haber tenido éxito y exigir otra confirmación
  explícita. Abortar el trabajo del cliente no puede deshacer un commit en el servidor.

## Alternativas y consecuencias

Implementar acá un directorio con búsqueda duplicaría trabajo que tiene su propio dueño.
La selección por UUID mantiene esta acción independiente, pero el staff tiene que obtener y verificar el
ID en otro lado; no confirma el nombre ni el email de una persona. Un estado optimista
parecería más rápido pero podría anunciar falsamente una suspensión después de una solicitud rechazada.

La interfaz confirma la suspensión de la cuenta y la revocación de las sesiones, no el cierre
instantáneo de cada WebSocket. Las decisiones existentes del backend siguen en el
[ADR de sesión](../../../discordia-users/docs/adr/0002-session-validation-refresh-and-revocation-es.md) de Users
y en el [ADR de sesión](0001-browser-staff-session-es.md) del Backoffice.
