> Traducción al español de [`0020-web-voice-activity.md`](0020-web-voice-activity.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0020: Medir la actividad de voz de Web en el navegador

## Contexto

Los participantes de una llamada deberían ver quién está hablando, indicado con un anillo
verde en las tarjetas y en las filas de la barra lateral. La llamada de Web ya tiene el
stream de micrófono autorizado y cada stream WebRTC recibido, y el navegador puede
analizarlos con Web Audio. La actividad debe seguir los cambios de captura, como el
silenciamiento, la revocación del permiso para hablar y los tracks terminados, y su
análisis debe liberarse cuando termina la llamada, pero no por la mera navegación. Los
niveles de sonido crudos parpadean entre palabras.

## Decisión

Se reutilizan el micrófono autorizado de la llamada y los streams WebRTC recibidos para
medir la energía de audio localmente, indexada por ID de participante temporal. Una
llamada es dueña de un único contexto de Web Audio. Cada captura de micrófono aceptada se
conecta al medidor, incluida la captura después de que vuelve el permiso para hablar;
una captura revocada desconecta su análisis.

Se mantienen el muestreo existente de 80 ms, los umbrales RMS de 0.02 para empezar y
0.01 para seguir activo, y la liberación de 250 ms. Los tracks deshabilitados,
silenciados o terminados se saltean esa liberación y pasan a inactivos en la muestra
siguiente. El desmontaje de la llamada desconecta los nodos, cierra el contexto y quita
los listeners de muestreo y de gestos. La navegación por sí sola no termina la llamada.

Las tarjetas y las filas de la barra lateral exponen la actividad de habla en sus
nombres accesibles, además del anillo verde existente. Las vistas previas de
observadores no tienen medios recibidos para medir.

## Motivo y consecuencias

Medir los streams existentes evita una captura extra, la grabación/almacenamiento de
audio y un nuevo contrato de backend de eventos de habla. Difundir cada cambio del
medidor agregaría tráfico de red por información que cada navegador receptor ya puede
derivar. La identidad del participante mantiene independientes las pestañas separadas
de la misma cuenta.

Los umbrales y una liberación corta reducen el parpadeo entre palabras. Esto detecta
sonido, incluido el ruido, en lugar de reconocer habla; no es una decisión de moderación
ni de autorización. Un Web Audio no soportado o suspendido puede dejar el anillo apagado
mientras la conexión de voz sigue siendo usable. Los navegadores no tienen por qué
mostrar tiempos idénticos. La sala sigue siendo dueña de detener los tracks,
independientemente de la limpieza del análisis.

Las [decisiones existentes de admisión y sesión](0011-web-voice-client-es.md) y la
[señalización de salas entre instancias](../../../discordia-communications/docs/adr/0003-transient-voice-rooms-es.md)
siguen siendo los contratos que lo rodean. Ver [comportamiento y verificación](../web-voice-activity.md).

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro;
la decisión anterior no cambia._ Las opciones **registradas** ya están rechazadas en
este ADR o en un documento enlazado. Las opciones **comparables** quedan descartadas por
las restricciones citadas; el repositorio no registra que se hayan evaluado cuando se
tomó la decisión.

- **Registrada — un contrato de backend de eventos de habla, o difundir cada cambio del
  medidor.** Agregaría tráfico de red por información que cada navegador receptor ya
  puede derivar.
- **Registrada — una captura extra, o grabar y almacenar audio.** Medir los streams
  existentes de la llamada evita ambas cosas.
- **Registrada — indexar la actividad por cuenta.** La identidad del participante
  mantiene independientes las pestañas separadas de la misma cuenta.
- **Registrada — tratar el indicador como reconocimiento de habla, moderación o
  autorización.** Detecta sonido, incluido el ruido.
- **Comparable — un único umbral sin tiempo de liberación.** Dos umbrales y una
  liberación de 250 ms reducen el parpadeo entre palabras.
- **Comparable — hacer polling de estadísticas WebRTC, como hace Android.**
  El [ADR 0021](0021-android-voice-activity-es.md) usa estadísticas porque React Native no
  tiene un contexto de Web Audio, y registra que su polling de 200 ms puede perder sonidos
  muy cortos. El navegador tiene Web Audio, que esta decisión muestrea cada 80 ms.
