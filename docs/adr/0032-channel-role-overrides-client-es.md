> Traducción al español de [`0032-channel-role-overrides-client.md`](0032-channel-role-overrides-client.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# Editor compartido de permisos de canal

Estado: aceptada.

Numeración: este registro fue `0020-channel-role-overrides-client.md` hasta el
2026-12-04. Pasó a ser 0030 porque el número 0020 ya lo ocupaba el
[registro de actividad de voz de Web](0020-web-voice-activity-es.md), más antiguo; la
decisión no cambia. En la misma fecha pasó a ser 0032, porque 0030 ya se le había
asignado al [registro de vencimiento de la sesión](0030-session-expiry-during-use-es.md)
antes de esta renumeración.

## Contexto

Servers soporta overrides de rol por canal con tres estados (heredar, permitir y
denegar) y los evalúa bajo sus propias reglas de precedencia y delegación. Tanto Web
como Android los editan, así que el modelo, el transporte y las reglas de recuperación
no deben divergir por plataforma. Un guardado puede entrar en conflicto con la edición
de otro rol en el mismo canal o perder su respuesta, y la revisión de edición del canal
es un contador del servidor que puede superar el rango de enteros seguros de
JavaScript. Un borrador debe sobrevivir a la renovación del token y a un diálogo oculto,
pero no al logout ni a un cambio de alcance.

## Decisión

Se mantienen en Shared un único modelo, un adaptador de Gateway y un owner del editor.
Web y Android proveen los controles; Servers evalúa el acceso. Heredar, permitir y
denegar se mantienen distintos: un booleano sin marcar no puede representar a la vez
“usar la regla normal” y “prohibir aquí”.

Se envían los conjuntos completos de permitir/denegar con la revisión de edición del
canal observada. Las revisiones se mantienen como strings decimales porque los
contadores válidos del servidor pueden superar el rango de enteros seguros de
JavaScript. Editar otro rol en el canal puede invalidar este formulario; la revisión
propia del rol y la revisión de los metadatos del canal no tienen relación.

Se reutiliza el transporte autenticado de roles existente, incluidos su plazo, las
verificaciones de sesión y las escrituras de un solo intento. La herencia se restablece
con un PUT vacío; implementar un segundo cliente de DELETE no agregaría ningún
comportamiento a este editor.

Después de un conflicto o de un guardado incierto, se preserva el borrador, se vuelve a
leer y se exige una adopción explícita antes de otro guardado. Una repetición automática
podría sobrescribir una edición posterior. Descartar un borrador no es evidencia de que
una escritura incierta en el servidor se haya revertido. Un guardado reconocido sigue
siendo exitoso aunque falle el refresco posterior de la navegación.

El estado se organiza por servidor, canal, rol, adaptador y login lógico. La renovación
del token conserva el borrador; el logout o el reemplazo del alcance retiran las
solicitudes y los resultados tardíos. Se mantiene montado el owner mientras su diálogo
está oculto para que cerrarlo no borre la recuperación.

## Consecuencias

La recuperación necesita un paso de revisión explícito. Cancelar el trabajo local no
puede deshacer un commit remoto. El indicador de administración de la navegación es una
indicación de presentación, nunca una autorización. Los canales visibles pueden tener
huecos en sus posiciones guardadas después del filtrado por acceso. Esas posiciones se
preservan y se ordenan; renumerarlas tergiversaría el orden guardado. No cambia ningún
protocolo de login del cliente, dependencia, variable de entorno ni migración.

El [contrato de Servers](../../../discordia-servers/docs/contracts/channel-role-overrides-v1.md)
y el [ADR de la política](../../../discordia-servers/docs/adr/0011-channel-role-overrides-es.md)
son dueños de la precedencia, la delegación y la entrega de eventos. La
[guía del cliente](../channel-role-overrides.md) define la interfaz exportada y el camino
de verificación.

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro;
la decisión anterior no cambia._ Las opciones **registradas** ya están rechazadas en
este ADR o en un documento enlazado. Las opciones **comparables** quedan descartadas por
las restricciones citadas; el repositorio no registra que se hayan evaluado cuando se
tomó la decisión.

- **Registrada — un booleano por permiso.** Una casilla sin marcar no puede representar
  a la vez "usar la regla normal" y "prohibir aquí"; heredar, permitir y denegar se
  mantienen distintos.
- **Registrada — revisiones numéricas.** Los contadores válidos del servidor pueden
  superar el rango de enteros seguros de JavaScript, así que las revisiones se mantienen
  como strings decimales.
- **Registrada — un segundo cliente de DELETE para restablecer la herencia.** No
  agregaría ningún comportamiento a este editor; un PUT vacío la restablece.
- **Registrada — repetición automática después de un conflicto o de un guardado
  incierto.** Podría sobrescribir una edición posterior; el borrador se preserva, se
  vuelve a leer y se adopta explícitamente.
- **Registrada — desmontar el owner cuando su diálogo está oculto.** Cerrar borraría la
  recuperación.
- **Registrada — renumerar las posiciones guardadas de los canales después del filtrado
  por acceso.** Tergiversaría el orden guardado.
- **Comparable — un modelo y un adaptador por plataforma.** El modelo, el adaptador de
  Gateway y el owner del editor viven en Shared; Web y Android solo proveen los
  controles.
