> Traducción al español de [`0031-android-channel-permissions.md`](0031-android-channel-permissions.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# Edición de permisos de canal en Android

Estado: aceptada.

Numeración: este registro fue `0023-android-channel-permissions.md` hasta el 2026-12-04.
Pasó a ser 0031 porque el número 0023 ya lo ocupaba el
[registro de la cámara de Web](0023-web-camera-es.md), más antiguo; la decisión no cambia.

## Contexto

Los administradores de Android necesitan los mismos overrides de rol por canal que Web,
editados a través del editor y el adaptador de Gateway de Shared, cuyas revisiones y
recuperación están definidas por la [decisión de Shared](0032-channel-role-overrides-client-es.md).
En Android, los controles viven en un Sheet nativo que Atrás, Cerrar y la navegación de
administración pueden ocultar, lo que no debe borrar un guardado incierto. La
administración de permisos de canal y la eliminación de canales son poderes separados,
con owners y actores habilitados distintos. El consentimiento dado para un borrador no
debe trasladarse a una opción, un destino o un login que cambiaron.

## Decisión y motivo

- Se reutilizan el editor y el adaptador de Gateway de Shared. Android presenta las
  opciones; Servers evalúa el acceso. Reimplementar la política en controles nativos
  crearía un segundo reglamento.
- Se abre desde la administración de Canales usando la indicación de administración de
  permisos, independiente de la eliminación de canales. Estos poderes tienen owners y
  actores habilitados distintos.
- Se mantiene el owner del editor fuera del Sheet nativo y montado después del primer
  uso. Atrás/Cerrar y la navegación de administración ocultan la presentación; desmontar
  al cerrar borraría un guardado incierto e invitaría a una repetición accidental.
- Se mantiene fija la selección mientras existe un borrador o un guardado sin resolver.
  El descarte o la adopción explícitos preceden a elegir otro destino, lo que evita la
  pérdida silenciosa de trabajo.
- Se separa la revisión de la confirmación y se liga el consentimiento al borrador
  actual. Una opción, un destino o un login que cambiaron no pueden reutilizar el
  consentimiento para otro reemplazo.
- Se muestran solo las opciones de radio aplicables a texto/voz. Tres estados distinguen
  la herencia ordinaria de una restricción explícita; una casilla de verificación no
  puede expresar eso.

## Consecuencias

Cerrar no es deshacer. Restaurar la herencia es una edición del borrador hasta que se
confirma. Los conflictos y las respuestas perdidas requieren una lectura nueva y una
adopción explícita. Renovar un token preserva el borrador del login lógico; el logout o
el reemplazo del login lo retiran. Los borradores viven en memoria. Un proceso nuevo
restaura la sesión ordinaria y lee las reglas guardadas; no restaura ediciones sin
guardar. No se necesita ningún contrato de backend, dependencia, migración ni variable
de aplicación nueva. La integración con el test renderer nativo no establece la
aceptación en un dispositivo instalado.

La [decisión de Shared](0032-channel-role-overrides-client-es.md) es dueña de las
revisiones y la recuperación; la [guía del cliente](../channel-role-overrides.md) es
dueña del recorrido y de los comandos de verificación.

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro;
la decisión anterior no cambia._ Las opciones siguientes se toman de este ADR o de un
documento enlazado; esta sección solo las reúne.

- **Registrada — reimplementar la política en controles nativos.** Crearía un segundo
  reglamento; Android reutiliza el editor y el adaptador de Gateway de Shared.
- **Registrada — ligar la entrada a la autoridad de eliminación de canales.** Los dos
  poderes tienen owners y actores habilitados distintos.
- **Registrada — un owner del editor dentro del Sheet, desmontado al cerrar.** Borraría
  un guardado incierto e invitaría a una repetición accidental.
- **Registrada — elegir otro destino mientras existe un borrador o un guardado sin
  resolver.** Perdería trabajo en silencio; primero va el descarte o la adopción
  explícitos.
- **Registrada — una única confirmación reutilizada entre cambios.** El consentimiento
  está ligado al borrador actual, así que una opción, un destino o un login que
  cambiaron no pueden reutilizarlo.
- **Registrada — una casilla de verificación por permiso.** No puede distinguir la
  herencia ordinaria de una restricción explícita.
