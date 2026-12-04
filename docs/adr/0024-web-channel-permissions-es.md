> Traducción al español de [`0024-web-channel-permissions.md`](0024-web-channel-permissions.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# Edición de permisos de canal en Web

Estado: aceptada.

## Contexto

Los administradores necesitan establecer excepciones por canal para un rol: heredar la
regla normal, permitir o denegar. Servers es dueño de los permisos efectivos, y la
[decisión de Shared](0032-channel-role-overrides-client-es.md) es dueña de la semántica de
guardado y recuperación del editor, así que Web tiene que decidir dónde vive el editor y
cómo un borrador, su confirmación y un guardado incierto sobreviven a la UI de
administración. La navegación informa una capacidad de administrar permisos, pero esa
capacidad o el login lógico pueden cambiar mientras hay un borrador abierto.

## Decisión y motivo

Se pone el editor en Administración → Canales, junto a la organización de canales. Se
ofrece un selector de canal y rol que usa UUIDs, paginación explícita de roles y
opciones de radio nativas para herencia, permitir y denegar. Un editor global de roles
con casillas de verificación no puede representar esta excepción local de tres estados.
Servers es dueño de los permisos efectivos.

Se usan el adaptador y el editor existentes de Shared. Se mantiene montado cuando se
cierra la administración o se abre otra sección. Desmontarlo al cerrar podría olvidar un
guardado incierto y hacer que un reintento inseguro parezca una edición nueva. El estado
sucio/de recuperación bloquea el cambio del par seleccionado hasta que un descarte o una
lectura/adopción lo resuelva.

Se separan el descarte local, el restablecimiento de la herencia y el guardado
confirmado. Cancelar una revisión no envía nada; restablecer reglas guardadas necesita un
guardado versionado ordinario. Se usa una confirmación en línea en lugar de un segundo
modal: las reglas seleccionadas siguen visibles y la navegación ordinaria con teclado
llega a la confirmación y a la cancelación.

Una capacidad de navegación positiva ofrece el editor, nunca autoridad para guardar. Se
retira el estado protegido cuando cambia esa capacidad o el login lógico. La renovación
del token preserva el borrador del mismo login. Una denegación del backend igual quita
el formulario cuando la navegación todavía no se puso al día.

## Consecuencias

Los conflictos y las respuestas perdidas requieren una lectura nueva y una adopción
explícita antes de otro guardado. Un guardado exitoso y un refresco fallido de la
navegación siguen siendo distintos. Solo se pueden seleccionar los canales visibles
actualmente. La presentación de Android es separada. No se introduce ninguna dependencia,
contrato, variable de entorno ni migración nueva.

La [decisión de Shared](0032-channel-role-overrides-client-es.md) es dueña de la semántica
de guardado/recuperación; la [guía](../channel-role-overrides.md) explica los controles.

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro;
la decisión anterior no cambia._ Las opciones **registradas** ya están rechazadas en
este ADR o en un documento enlazado. Las opciones **comparables** quedan descartadas por
las restricciones citadas; el repositorio no registra que se hayan evaluado cuando se
tomó la decisión.

- **Registrada — un editor global de roles con casillas de verificación.** No puede
  representar la excepción local de tres estados (heredar, permitir, denegar).
- **Registrada — desmontar el editor cuando se cierra la administración.** Podría
  olvidar un guardado incierto y hacer que un reintento inseguro parezca una edición
  nueva.
- **Registrada — un segundo modal para la confirmación.** La confirmación en línea
  mantiene visibles las reglas seleccionadas y alcanzables con la navegación ordinaria
  con teclado.
- **Registrada — tratar la capacidad de navegación como autoridad para guardar.** Solo
  ofrece el editor; Servers es dueño de los permisos efectivos y una denegación del
  backend igual quita el formulario.
- **Registrada — cambiar el par seleccionado mientras un borrador o una recuperación
  siguen sin resolver.** El estado lo bloquea hasta un descarte o una lectura/adopción.
- **Comparable — un adaptador o estado de editor específico de Web.** Web usa el
  adaptador y el editor existentes de Shared, cuya semántica de guardado y recuperación
  registra el [ADR 0032](0032-channel-role-overrides-client-es.md).
