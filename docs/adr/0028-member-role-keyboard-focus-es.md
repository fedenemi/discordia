> Traducción al español de [`0028-member-role-keyboard-focus.md`](0028-member-role-keyboard-focus.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# Foco del teclado durante los cambios de rol de miembros

> **Nota de estado (DIS-395).** La implementación de cliente que describe esta decisión
> se reemplazó cuando se reconstruyeron ambas UI; los archivos y componentes nombrados
> aquí ya no existen. La decisión se conserva como historial. El comportamiento actual
> está en los documentos de [Web](../../apps/web/docs/architecture-es.md) y
> [Android](../../apps/mobile/docs/architecture-es.md).

Estado: aceptada.

## Contexto

En el directorio de Miembros en línea, asignar o quitar un rol deshabilita los controles
mientras el cambio está pendiente; estos controles deshabilitados son las protecciones
de mutación existentes. Un botón deshabilitado puede perder el foco del navegador, y
quitar un rol elimina su botón por completo, así que los usuarios de teclado pueden
perder su lugar. Escape tiene significados que compiten entre sí: cerrar un selector de
roles abierto, contraer un miembro o cerrar el modal independiente que se conserva.

## Decisión

Se mantiene el directorio de Miembros en línea actual. Antes de asignar o quitar un rol,
se pone el foco en su sección estable **Roles del miembro**. Un botón deshabilitado puede
perder el foco del navegador, y un rol quitado puede eliminar su botón por completo.
Escape contrae el miembro ya resuelto y pone el foco en su nombre; mientras la escritura
o su lectura de seguimiento están pendientes, no hace ninguna de las dos cosas. Un
selector de roles abierto consume Escape primero.

El modal independiente que se conserva restaura el foco en su superficie cuando una
transición del estado pendiente deja el foco fuera de él o sobre un control
deshabilitado. Un foco utilizable que ya está adentro se queda donde está. Escape cierra
solo cuando todo está resuelto, y la entrada restaura el foco.

## Por qué y consecuencias

Mantener los controles deshabilitados preserva las protecciones de mutación existentes.
Reemplazarlos solo con `aria-disabled` requeriría reconstruir la protección contra la
activación. Un destino de foco estable maneja directamente tanto los botones
deshabilitados como los quitados.

El contenido en línea mantiene la navegación ordinaria con Tab; solo el modal atrapa
Tab/Shift+Tab. Ningún callback de finalización pone el foco en un miembro viejo después
de la navegación. El foco nunca envía solicitudes, no reintenta una escritura ni cambia
el ciclo de vida de login y membresía de Shared. No cambia ninguna dependencia, contrato
de backend, variable de entorno ni migración.

La [guía de roles](../roles-ui.md#member-role-keyboard-verification) describe la
regresión en un navegador real y sus límites.

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro;
la decisión anterior no cambia._ Las opciones siguientes se toman de este ADR o de un
documento enlazado; esta sección solo las reúne.

- **Registrada — `aria-disabled` en lugar de controles deshabilitados.** Requeriría
  reconstruir la protección contra la activación; los controles deshabilitados preservan
  las protecciones de mutación existentes.
- **Registrada — dejar el foco en el botón que inició el cambio.** Un botón deshabilitado
  puede perder el foco del navegador, y un rol quitado elimina su botón; la sección
  estable **Roles del miembro** maneja ambos casos.
- **Registrada — un callback de finalización que vuelva a poner el foco en el
  miembro.** Ninguno pone el foco en un miembro viejo después de la navegación.
- **Registrada — atrapar Tab en el directorio en línea.** El contenido en línea mantiene
  la navegación ordinaria con Tab; solo el modal atrapa Tab y Shift+Tab.
