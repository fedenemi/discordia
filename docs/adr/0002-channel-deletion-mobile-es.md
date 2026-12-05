> Traducción al español de [`0002-channel-deletion-mobile.md`](0002-channel-deletion-mobile.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0002: Confirmación de eliminación de canales en Mobile

## Contexto

Mobile ofrece la misma eliminación de canales que Web: la acción depende del flag de
navegación de Servers y se confirma escribiendo el nombre exacto del canal. La alerta
del sistema de Android no puede recolectar ese campo de texto. Mobile no tiene una ruta de canal, y el
resultado de una eliminación puede ser incierto cuando falla la red. Igual que en Web, Servers
aísla (fence) el canal mientras Communications y Notifications purgan sus propios datos
de forma asíncrona.

## Decisión

Mobile muestra la eliminación solo cuando la respuesta actual de navegación de Servers incluye
`can_delete_channels`. Abre un `Modal` de React Native con un campo de texto para el
nombre exacto del canal. La alerta del sistema de Android no puede recolectar ese campo. El hook
compartido envía un único DELETE confirmado a través de Gateway; Servers sigue siendo la autoridad
para el permiso y la coincidencia del nombre.

Ante la respuesta de éxito correspondiente, Mobile quita el canal de la navegación visible
del servidor y la recarga. El detalle del servidor queda abierto porque Mobile
no tiene una ruta de canal. Si el resultado es incierto, el diálogo ofrece refrescar la
navegación y no repite automáticamente el DELETE. Un nuevo login vuelve a montar la pantalla
para que una confirmación o respuesta anterior no pueda afectar a otra sesión.

## Consecuencias

El diálogo nativo tiene que soportar el botón Atrás de Android, la cancelación, el progreso y los errores.
El mensaje de éxito dice que la limpieza está en curso: Servers aisló el canal,
mientras Communications y Notifications purgan sus propios datos de forma asíncrona.
El flag de permiso es una pista de presentación, nunca una autorización del lado del cliente.

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro; la decisión
de arriba no cambia._ Las opciones **registradas** ya están rechazadas en este ADR o en un documento
enlazado. Las opciones **comparables** quedan descartadas por las restricciones citadas; el repositorio
no registra que se hayan evaluado cuando se tomó la decisión.

- **Registrada — la alerta del sistema de Android.** No puede recolectar el campo con el nombre del canal que
  exige el contrato de confirmación, así que el diálogo es un `Modal` de React Native.
- **Registrada — autorización del lado del cliente a partir del flag.** El flag es una pista
  de presentación; Servers sigue siendo la autoridad para el permiso y la coincidencia del nombre.
  El [ADR 0001](0001-channel-deletion-ui-es.md) registra por qué el permiso no se deriva
  en el cliente.
- **Registrada — repetir automáticamente el DELETE después de un resultado incierto.** El diálogo
  ofrece en su lugar refrescar la navegación; el ADR 0001 registra que un reintento se encontraría con el
  `404` de un canal ya aislado.
- **Comparable — un cliente de eliminación específico de Mobile.** Un único DELETE confirmado pasa
  por el hook compartido y Gateway. La regla del repositorio en
  [AGENTS.md](../../AGENTS.md) mantiene las reglas de negocio en `packages/shared` y prohíbe
  duplicarlas en una plataforma.
