> Traducción al español de [`0021-android-voice-activity.md`](0021-android-voice-activity.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0021: Medir la actividad de voz de Android a partir de estadísticas RTP nativas

## Contexto

Los tiles de llamada de Android deberían mostrar el mismo indicador de habla que Web
([ADR 0020](0020-web-voice-activity-es.md)), pero React Native no tiene un contexto de Web
Audio de navegador. `react-native-webrtc` expone los reportes `getStats()` de sender y
receiver, que incluyen las mediciones de audio estándar de WebRTC. Cada lectura cruza el
bridge nativo, así que la frecuencia de polling tiene un costo. Cada participante
temporal necesita su propio medidor, y las lecturas deben detenerse cuando los tracks se
silencian, se reemplazan o se liberan.

## Decisión

Se usan las APIs `getStats()` de sender/receiver ya existentes en `react-native-webrtc`
124.0.8. Mobile selecciona el reporte `media-source` del audio local o el reporte
`inbound-rtp` del audio remoto que coincide con el ID del track actual. Cada participante
temporal tiene un medidor separado; un único sender mide nuestro micrófono aun cuando
varios peers lo reciben.

Se prefiere el RMS por intervalo a partir de las diferencias de los contadores de
energía/duración cuando están disponibles; si no, se usa `audioLevel`. Estas son las
[mediciones de audio estándar de WebRTC](https://www.w3.org/TR/webrtc-stats/#dom-rtcinboundrtpstreamstats-totalaudioenergy).
Los conteos de paquetes, la presencia y el permiso de micrófono no miden sonido.

Shared es dueño de la pequeña regla de tiempos de actividad: 0.02 para empezar, 0.01
para seguir activo y 250 ms de liberación, coincidiendo con los umbrales actuales de Web.
Mobile hace polling cada 200 ms con como máximo una lectura pendiente por endpoint. Las
lecturas inutilizables, en cache o fallidas limpian la actividad; una lectura trabada
limpia la indicación previa después de 600 ms. Los tiles tienen un borde verde, el texto
visible “Hablando” y un nombre accesible.

## Motivo y consecuencias

React Native no tiene un contexto de Web Audio de navegador. Leer las estadísticas RTP
existentes evita otra dependencia nativa, una captura de micrófono extra, la transferencia
de PCM a través del bridge, la grabación/almacenamiento de audio y un contrato de backend
de eventos de habla. El polling más lento reduce el tráfico del bridge nativo; puede
perder sonidos muy cortos. La liberación termina en el primer polling después de 250 ms,
así que los tiempos difieren de los de Web. Esto es energía sonora, incluido el ruido, en
lugar de reconocimiento de habla.

Las estadísticas no disponibles dejan el anillo apagado mientras el audio sigue siendo
usable. Un micrófono local sin sender hacia un peer no tiene una fuente RTP para medir.
Silenciar localmente oculta la actividad recibida solo en este dispositivo. Los
observadores no tienen audio para medir. No se espera que los dispositivos muestren
tiempos idénticos, y los umbrales todavía necesitan aceptación con audio nativo.

La llamada en primer plano es dueña del temporizador y de los vínculos con las fuentes.
Silenciar, perder el permiso, reemplazar el track y salir retiran la lectura
correspondiente; los resultados tardíos no pueden revivirla. El desmontaje existente de
la llamada detiene el análisis antes de liberar los medios nativos. No cambia ningún
contrato de sesión, Gateway, broker, entorno ni esquema.

Ver [titularidad de la voz en Android](0012-android-voice-client-es.md),
[señalización entre instancias](../../../discordia-communications/docs/adr/0003-transient-voice-rooms-es.md)
y [comportamiento y verificación](../android-voice-activity.md).

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro;
la decisión anterior no cambia._ Las opciones **registradas** ya están rechazadas en
este ADR o en un documento enlazado. Las opciones **comparables** quedan descartadas por
las restricciones citadas; el repositorio no registra que se hayan evaluado cuando se
tomó la decisión.

- **Registrada — análisis con Web Audio, como en Web.** React Native no tiene un
  contexto de Web Audio de navegador.
- **Registrada — otra dependencia nativa, una captura de micrófono extra, la
  transferencia de PCM a través del bridge, la grabación o un contrato de backend de
  eventos de habla.** Leer las estadísticas RTP existentes evita todo eso.
- **Registrada — conteos de paquetes, presencia o permiso de micrófono como
  indicador.** No miden sonido.
- **Registrada — hacer polling con la misma frecuencia con que Web muestrea.** El
  polling de 200 ms reduce el tráfico del bridge nativo, con el costo registrado de
  perder sonidos muy cortos ([ADR 0020](0020-web-voice-activity-es.md) muestrea cada
  80 ms).
- **Comparable — umbrales cuyo dueño sea Mobile.** Shared es dueño de la regla de
  tiempos para que los valores de inicio, mantenimiento y liberación coincidan con los
  de Web.
