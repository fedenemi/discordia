> Traducción al español de [`0022-independent-video-sources.md`](0022-independent-video-sources.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0022: Reservar carriles independientes para cámara y pantalla

## Contexto

Las llamadas empezaron como conexiones WebRTC solo de audio, y ahora los participantes
necesitan video de cámara y de pantalla que se pueda encender y apagar de forma
independiente y usar al mismo tiempo. Cambiar de fuente en medio de una llamada
normalmente implicaría renegociar, lo que arriesga ofertas que colisionen entre peers.
Los receptores también necesitan saber si una cámara o una pantalla está encendida
intencionalmente, algo que un receiver reservado, el mute de RTP o un frame congelado no
pueden expresar. Web y Android nativo deben seguir el mismo contrato entre peers, y una
oferta o respuesta debe mantenerse dentro del límite existente de 16,384 caracteres.

## Decisión

Se mantienen el audio del micrófono, la cámara y la pantalla como fuentes WebRTC
separadas. El ID de participante menor sigue siendo el que hace la oferta inicial.
Reserva los transceivers de audio, cámara y pantalla en ese orden; quien responde adopta
los transceivers negociados y fija su dirección en `sendrecv` antes de responder, sin
solicitar captura. `negotiatedVoiceVideoSlots` encuentra los MIDs asignados. La
titularidad del peer provee la identidad temporal del participante; los IDs de cuenta y
de sesión de login nunca identifican un track.

Se usan `replaceTrack(videoTrack)` y `replaceTrack(null)` sobre un sender de video ya
establecido. No se cambia el micrófono ni se detiene un transceiver para alternar el
video. La cámara y la pantalla pueden coexistir. No se soporta renegociación continua:
una falla del envoltorio de codec detiene esa fuente y deja intacta la llamada de audio.

Se reserva un data channel ordenado y confiable `discordia.video-state.v1` en la oferta
inicial. Lleva booleanos absolutos `{camera, screen}`, inicialmente en false. Se envía
el estado actual al abrirse/cambiar; se oculta el video remoto ante apagado, estado
malformado o pérdida del canal. Un receiver reservado o un frame congelado no prueban
que la cámara esté encendida. Este contrato entre peers no agrega ningún comando de
Gateway ni de Communications.

`VoiceVideoSource` de Shared es dueño de una captura explícita solo de video y serializa
la publicación. Detener libera la captura de inmediato; cerrar bloquea los resultados
tardíos del dispositivo. Las plataformas son dueñas de los permisos, los contenedores
nativos, la publicación al peer actual y las vistas. Se verifica `sender.track` después
del reemplazo: WebRTC nativo 124.0.8 puede resolver después de una falla interna sin
cambiar su track.

## Motivo y consecuencias

Mantener al dueño existente de la oferta inicial y reservar los carriles evita un
protocolo de colisiones para los cambios ordinarios de cámara/pantalla. Se rechazó
reservar en ambos lados: una verificación con un navegador real dejó sin asociar los
slots de video de quien responde. Se rechazó usar solo el mute de RTP para indicar
apagado porque no puede expresar la intención del usuario. Un canal ordenado entre peers
provee ese estado de visualización sin un evento de backend.

El costo son dos carriles de video inicialmente vacíos y un pequeño canal SCTP por peer.
Este contrato no agrega audio del sistema, grabación, un SFU ni configuración de
STUN/TURN. Una negociación heredada solo de audio sigue siendo usable para audio y no
tiene slots de video; los deploys mixtos deben volver a unirse con clientes compatibles
antes de habilitar el video.

La verificación con navegador intercambió audio y video sintéticos en ambas direcciones
con una única oferta, recibió el estado explícito de cámara apagada y preservó la entrega
de audio/pantalla. Su oferta/respuesta tuvieron unos 10.6k/10.2k caracteres, dentro del
límite existente de 16,384. Las interfaces nativas están verificadas por tipos y
testeadas con fixtures; el SDP, la captura y la aceptación audible entre clientes en
Android siguen siendo requisitos separados.

Ver el [contrato compartido](../voice-video-contract.md),
la [llamada inicial de Web](0011-web-voice-client-es.md) y
la [titularidad de la llamada en Android](0012-android-voice-client-es.md).

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro;
la decisión anterior no cambia._ Las opciones siguientes se toman de este ADR o de un
documento enlazado; esta sección solo las reúne.

- **Registrada — reservar los carriles en ambos lados.** Una verificación con un
  navegador real dejó sin asociar los slots de video de quien responde.
- **Registrada — solo el mute de RTP para indicar "apagado".** No puede expresar la
  intención del usuario.
- **Registrada — un evento de backend para el estado de visualización.** Lo provee un
  data channel ordenado entre peers; no se agrega ningún comando de Gateway ni de
  Communications.
- **Registrada — renegociación continua para los cambios de cámara y pantalla.** Los
  carriles reservados evitan un protocolo de colisiones; no se soporta renegociación
  continua.
- **Registrada — alternar el video cambiando el micrófono o deteniendo un
  transceiver.** En su lugar se usa `replaceTrack` sobre el sender de video establecido.
- **Registrada — un único carril de video compartido por cámara y pantalla.** La cámara
  y la pantalla pueden coexistir, así que cada una tiene su propio carril.
- **Registrada como fuera de alcance — un SFU, audio del sistema, grabación o
  configuración de STUN/TURN.** Este contrato no agrega ninguno de ellos.
