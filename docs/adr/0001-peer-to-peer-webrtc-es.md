> Traducción al español de [`0001-peer-to-peer-webrtc.md`](0001-peer-to-peer-webrtc.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0001: Usar WebRTC peer-to-peer

## Contexto

Las llamadas de voz van a tener como máximo siete participantes. Operar LiveKit
agregaría otro servicio y otro deploy para una escala que no esperamos.

## Decisión

Usar WebRTC peer-to-peer. Communications se encarga de la autenticación, los
permisos y la señalización sobre WebSockets. El audio y el video viajan
directamente entre los clientes.

## Alternativas

LiveKit y una SFU autoalojada se rechazaron por la infraestructura adicional y
el costo operativo que implican.

## Consecuencias

El sistema es más simple, pero las llamadas en malla (mesh) no escalan bien. Los
clientes en Internet pueden seguir necesitando STUN/TURN para tener una
conectividad confiable.

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro; la decisión de arriba no cambia._

Esta sección amplía la "Alternativas" de una sola oración de arriba y compara
cada opción con lo que hace el código hoy. **Registrada** marca una opción que
este registro o un documento vinculado ya rechaza. **Comparable** marca una
opción técnicamente comparable descartada por la restricción citada; el
repositorio no registra que se haya evaluado cuando se tomó la decisión. No
existe en los repositorios ninguna medición de calidad de llamada ni de carga,
así que acá no se cita ninguna.

### Qué hace el código hoy

- **Señalización y autorización.** Communications retransmite ofertas,
  respuestas y candidatos ICE de `voice_signal` sobre la conexión autenticada
  `/ws` y le pide a Servers la decisión de acceso al unirse y en cada señal
  ([protocolo de voz](../voice-protocol.md), `VoiceRooms.join` y
  `VoiceRooms.signal` en
  [`voice.py`](../../app/modules/realtime/voice.py)). Nunca transporta media.
- **Malla.** Cada par de participantes tiene una conexión peer y el
  participante con el ID más chico envía la oferta (`VoiceRoomPeers` en
  `packages/shared/src/voice/voiceRoomPeers.ts` de `discordia-app`). Con _n_
  participantes, cada cliente mantiene _n_ − 1 conexiones y la sala mantiene
  _n_(_n_ − 1)/2: seis por cliente y 21 en total con siete. Las mismas
  conexiones transportan el video de cámara y de pantalla. Las llamadas privadas
  ([ADR 0006](0006-private-call-coordination-es.md)) usan una conexión entre
  dos endpoints seleccionados.
- **Control de media.** El backend no puede detener media que los peers ya
  negociaron. Quitar a un participante impide más señalización y les pide a los
  peers que cierren ([protocolo de voz](../voice-protocol.md#cross-instance-lifecycle)).

### Opciones comparadas

| Opción | Etiqueta | Qué le agregaría al sistema actual | Por qué no es la decisión |
| --- | --- | --- | --- |
| Malla peer-to-peer (elegida) | — | Nada: reutiliza `/ws`, RabbitMQ y las APIs WebRTC de la plataforma. | Elegida para la escala declarada de como máximo siete participantes. |
| LiveKit, autoalojado | Registrada | Otro servicio y otro deploy que reenvía media. | "Contexto" y "Alternativas" lo rechazan por el costo de infraestructura y de operación a una escala que el equipo no espera. |
| LiveKit como servicio gestionado | Registrada | Una cuenta y un secreto del proveedor, emisión de tokens en Communications y el SDK del proveedor en Web y Android. | El registro rechaza LiveKit sin distinguir entre alojado y autoalojado. También aplica la regla de dependencias de abajo. |
| Daily, Agora (servicios gestionados) | Comparable | Lo mismo que LiveKit gestionado: una cuenta externa, un secreto de servidor y un SDK del proveedor en ambos clientes en lugar del código peer actual. | No consta que se haya evaluado. Los [estándares de ingeniería](../../../discordia-infra/docs/engineering-standards.md#services-and-boundaries) admiten una dependencia externa solo cuando la propiedad, el costo operativo y el comportamiento ante fallas la justifican, y la escala registrada es de siete participantes. |
| SFU propia (por ejemplo mediasoup) | Registrada como "una SFU autoalojada" | Un proceso de servidor de media para deployar y operar. mediasoup es una biblioteca de Node.js, mientras que Communications es un servicio Python, así que sería un servicio nuevo en otro runtime. | Rechazada en "Alternativas" por el costo de infraestructura y de operación. |

Lo que darían las opciones descartadas y la malla no: cada cliente enviaría su
media una sola vez a un servidor en lugar de una vez por peer, y el servidor
podría dejar de reenviar la media de un participante quitado o silenciado. La
malla acepta ambos costos; ver "Consecuencias" arriba y la nota sobre control de
media.

### STUN y TURN tal como están implementados

- Ambos clientes arman su configuración ICE a partir de un único parser
  compartido (`packages/shared/src/voice/iceServers.ts` en `discordia-app`). El
  valor por defecto es un único servidor STUN público,
  `stun:stun.l.google.com:19302`, y ningún relay TURN.
- Un build puede reemplazar la lista con un arreglo JSON en `VITE_ICE_SERVERS`
  (Web) o `EXPO_PUBLIC_ICE_SERVERS` (Android). Los dos archivos de entorno de
  ejemplo dejan la variable vacía. Un valor ausente, mal formado o vacío vuelve
  al valor STUN por defecto en su totalidad.
- El valor queda embebido en el bundle del cliente, así que una credencial TURN
  puesta ahí es pública; la documentación del parser exige una restringida, solo
  de relay. Communications no sirve configuración ICE ni emite credenciales TURN.
- Solo con STUN, dos peers detrás de NATs estrictos pueden no lograr
  conectarse; el código fuente del cliente y `apps/web/docs/backend-integration.md`
  lo indican. Los repositorios no registran si algún build deployado configura
  un relay TURN.
- **Comparable — un relay TURN operado por el equipo (por ejemplo coturn), o
  credenciales TURN de corta duración emitidas por Communications.** No consta
  que se haya evaluado. Cualquiera de las dos agrega un servicio o un endpoint y
  un secreto que el sistema hoy no tiene; la variable de build es el único
  mecanismo de relay en el código.

### Límite de participantes

- Siete es el tamaño de grupo previsto ("Contexto";
  [ADR 0003](0003-transient-voice-rooms-es.md) lo repite y aclara que los lugares
  no se reservan entre procesos).
- Ningún código lo hace cumplir. `VoiceRooms.join` admite a un participante
  solo según la decisión de acceso, sin chequear el tamaño de la sala, y el
  cliente compartido abre una conexión por cada entrada del roster.
- Los límites que sí están codificados acotan la señalización, no el tamaño de
  la sala: 50 canales observados por socket (`MAX_WATCHED_CHANNELS`), SDP de
  como máximo 16.384 caracteres y candidatos ICE de como máximo 4.096
  (`voice_schemas.py`), un heartbeat de presencia de cinco segundos con
  expiración a los quince segundos, y un timeout de escritura en el socket de
  dos segundos.
- Lo que en la práctica acota una sala es, por lo tanto, el dispositivo y el
  ancho de banda de subida de cada cliente, a través de la cantidad de
  conexiones por peer de arriba. Los repositorios no tienen ninguna medición de
  ese límite.
