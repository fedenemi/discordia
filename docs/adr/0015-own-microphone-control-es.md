> Traducción al español de [`0015-own-microphone-control.md`](0015-own-microphone-control.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0015: Mantener las elecciones de audio locales separadas de su anuncio

## Contexto

Un participante controla dos elecciones de audio locales: silenciar su micrófono saliente
y ensordecer, que silencia a todos los que escucha. Ambas tienen que aplicarse localmente
en el acto, y los demás participantes deberían verlas en las tarjetas, las vistas previas y las filas de la barra lateral.
El anuncio viaja por el comando `voice_set_microphone` existente y su
ACK, que pueden fallar, hacer timeout o ser superados por una elección más nueva. El servidor rechaza
una declaración de ensordecido pero con el micrófono activo, `can_speak=false` tiene que seguir prohibiendo reactivar el micrófono,
y los servicios y clientes más antiguos solo entienden el silencio del micrófono.

## Decisión

Shared es dueño de un único par absoluto: `muted` (micrófono saliente) y `deafened`
(silenciar a todos). Web lo aplica a la captura y a la reproducción de inmediato, y después
lo anuncia usando el comando `voice_set_microphone` existente y su ACK. Activar
el ensordecimiento también silencia el micrófono; desactivarlo restaura la reproducción pero mantiene el micrófono silenciado; una
reactivación explícita permitida del micrófono desactiva ambos. El servidor rechaza las declaraciones de ensordecido/con micrófono activo.

Se reutilizan la única solicitud pendiente de `VoiceMicrophone`, el plazo de diez segundos y el reintento.
Se hacen coincidir la solicitud, el participante, el usuario, el canal y ambos valores antes de aceptar un ACK.
Se conserva el par local más nuevo mientras se espera el comando anterior; después de su ACK,
error o timeout, se anuncia ese par más nuevo. Los anuncios fallidos nunca habilitan
la captura ni la reproducción. Un `deafened` ausente en las respuestas más antiguas significa false y
nunca puede confirmar una declaración true. Shared omite false en los comandos de solo silencio del micrófono hacia
un servicio más antiguo; el par explícito de unión de Web requiere el backend actualizado.

Un oyente puede silenciar la reproducción sin ser dueño de una pista de micrófono. El
`can_speak=false` actual sigue prohibiendo reactivar el micrófono; la restauración del permiso nunca inicia
la captura. Un resultado de captura pendiente no puede aplicar una reactivación del micrófono superada por el silencio.
Las actualizaciones de la capacidad de hablar no confirman falsamente un comando de silencio pendiente.

El dueño de la llamada en Web sobrevive a la navegación entre canales/servidores. La salida explícita o el
reemplazo retiran el trabajo pendiente y restablecen el ensordecimiento. Reintentar la misma llamada fallida
conserva su elección local y la declara en un participante nuevo; los callbacks anteriores
no pueden restaurar la anterior. El logout/desmontaje del espacio de trabajo libera los medios y el estado.
Android conserva sus controles y su ciclo de vida existentes de solo silencio del micrófono.

Las tarjetas remotas, las vistas previas antes de unirse y las filas de la barra lateral consumen el roster
validado existente: auriculares cuando está ensordecido, si no micrófono cuando está silenciado, si no ninguno.
No se necesita ninguna observación extra, búsqueda de perfil ni permiso de medios para la observación.
El participante local usa las elecciones inmediatas mientras el anuncio está pendiente.

## Alternativas y consecuencias

Dos comandos independientes podrían exponer un par inconsistente. Un flag de reproducción
separado en React dejaría las reglas de acuse y de ciclo de vida repartidas entre dueños.
Un único controlador existente mantiene visibles esas reglas sin otro protocolo.
Esperar un ACK seguiría transmitiendo después de que la persona pidió silencio;
revertir ante un fallo podría habilitar el audio en contra de su elección. La contrapartida es
que otras personas pueden ver brevemente un estado desactualizado. El reintento informa esta incertidumbre.

El badge es una declaración, no una prueba de silencio físico. Communications maneja
la identidad/acceso y retransmite los rosters; los medios siguen siendo peer-to-peer. El ACK significa aceptación
del servidor local, no entrega a cada par. Los snapshots secuenciados existentes reparan las pérdidas.

Deployá ambas instancias compatibles de Communications antes de este build de Web. Antes de un
rollback del backend, retirá las declaraciones nuevas de Web, incluidas las pestañas viejas abiertas; drená y
reemplazá ambas instancias juntas. Los clientes viejos de solo silencio del micrófono siguen soportados. No se introduce ninguna
dependencia, variable de entorno ni migración nueva.

Ver [el flujo mantenido y la verificación](../voice-microphone.md) y la
[decisión del backend](../../../discordia-communications/docs/adr/0005-own-microphone-state-es.md).
