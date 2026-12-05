> Traducción al español de [`0025-private-call-clients.md`](0025-private-call-clients.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0025: Las llamadas privadas pertenecen al cliente con sesión iniciada

## Contexto

Dos personas pueden llamarse en privado, fuera de cualquier canal de voz de un servidor,
bajo el contrato de llamadas privadas de Communications. Una persona puede tener la
sesión iniciada en varias pestañas y dispositivos, y el backend reserva una llamada
privada activa por usuario entre todos ellos. La llamada tiene que sobrevivir a la
navegación y a la renovación del token, coordinarse con una llamada de voz de servidor en
el mismo cliente y detener los medios al colgar, al perder el transporte o en el logout.
Un socket que se reconecta obtiene un endpoint temporal nuevo, separado del ID privado de
la sesión de login, y los comandos cuyo resultado es incierto no pueden simplemente
repetirse.

## Decisión

Se mantiene un único owner de llamada de Shared y un socket de Gateway por cada login
lógico, por encima de la navegación. Refrescar un token de acceso lo preserva; el logout
o el reemplazo del login lo retira de forma sincrónica. El endpoint temporal de un
socket está separado del ID privado de la sesión de login. La reconexión lee el estado
de la llamada y nunca repite un mensaje de inicio, aceptación, SDP o ICE ni transfiere
la titularidad al endpoint nuevo.

Se usa el [contrato de llamadas privadas](../../../discordia-communications/docs/private-calls.md)
de Communications. Quien llama hace la oferta después de la aceptación; quien recibe la
llamada responde. Shared ordena SDP/ICE, valida los frames y aplica las revisiones de
estado. Web y Android son dueños de sus adaptadores reales de permisos, captura,
reproducción y limpieza. Los controladores de salas de servidor conservan su identidad
real de canal/servidor; no se disfraza una llamada privada como una sala.

El timbre entrante no solicita micrófono. Iniciar/aceptar explícitamente sale de la
llamada de servidor existente de este cliente en ejecución; unirse a la voz de un
servidor termina su llamada privada. Otra pestaña del navegador u otro dispositivo
mantiene su política de medios local independiente. El backend reserva por separado una
llamada privada activa por usuario entre dispositivos. Si la llamada nueva se rechaza,
volver a unirse a la sala anterior sigue siendo una acción explícita. Se mantiene esa
reserva de audio local mientras la aceptación está pendiente: una respuesta de timbre
demorada no deshace el consentimiento ni permite que unirse a un servidor deje corriendo
la captura privada.

Se crea el audio solo después de que se selecciona el socket que dio el consentimiento.
Se muestra la aceptación del backend por separado de la conexión real entre peers. Se
dan 30 segundos para el permiso/la conexión de audio; una falla requiere una llamada
explícita nueva. Silenciar deshabilita el audio saliente. Colgar, la terminación remota,
la pérdida del transporte y el logout cierran los tracks y los peers antes de esperar la
confirmación de red. Se libera la captura que se completa tarde.

Web conserva las llamadas durante la navegación y en pestañas ocultas; salir de la
página las cierra. La cámara/pantalla usan los carriles de video independientes
existentes después de la selección del endpoint. Android mantiene en segundo plano una
pantalla con consentimiento y el audio, con la cámara detenida; sin esa presentación, su
actividad debe seguir visible. Bloquear siempre cierra los medios. Se reutiliza la
visibilidad nativa para distinguir los diálogos de permisos del verdadero paso a segundo
plano; los APKs más viejos se detienen de forma conservadora al perder el AppState. Se
reutiliza el servicio en primer plano existente de compartir pantalla; no se introduce
ningún servicio nuevo, push, integración con llamadas del sistema, grabación ni
proveedor de STUN/TURN. Un timbre entrante no vencido puede responderse después de la
readmisión en primer plano; una llamada activa nunca se transfiere al endpoint de
reemplazo.

## Por qué y consecuencias

Una llamada en manos de una pantalla desaparecería al visitar Perfil u otro MD.
Reutilizar el socket de MD acoplaría las llamadas a su ciclo de vida de
visibilidad/recuperación; un socket separado cuesta un handshake extra, pero mantiene la
titularidad inspeccionable. La negociación compartida evita reglas de oferta/ICE
distintas en Web y Android sin importar WebRTC nativo en el navegador. Las plataformas
ya tienen las dependencias de WebRTC necesarias.

Hacer sonar todos los sockets le permite a la persona elegir un dispositivo; el backend
selecciona al ganador. Las verificaciones locales de la UI nunca reemplazan la
autorización de MD/contacto. Los comandos inciertos se reconcilian con lecturas, no se
repiten. Un ACK de señalización prueba la publicación, no el audio escuchado. Cerrar solo
el socket no puede detener los medios ya establecidos entre peers.

El audio en segundo plano de Android se limita a una presentación de pantalla activa y
explícita. La configuración vacía de servidores ICE coincide con la voz de servidor
existente: las redes restrictivas pueden necesitar más adelante una configuración de
TURN aprobada. No se requieren nuevas variables de entorno, permisos nativos,
dependencias ni migraciones de la App. El APK reconstruido y la aceptación audible entre
dispositivos siguen siendo separados de los tests de componentes y de las exportaciones
de JavaScript.

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro;
la decisión anterior no cambia._ Las opciones siguientes se toman de este ADR o de un
documento enlazado; esta sección solo las reúne.

- **Registrada — una llamada en manos de una pantalla.** Desaparecería al visitar Perfil
  u otro MD.
- **Registrada — reutilizar el socket de MD.** Acoplaría las llamadas al ciclo de vida de
  visibilidad y recuperación de ese socket; un socket separado cuesta un handshake extra.
- **Registrada — negociación escrita por plataforma.** Permitiría reglas de oferta e ICE
  distintas en Web y Android; Shared es dueño de la negociación sin importar WebRTC
  nativo en el navegador.
- **Registrada — presentar una llamada privada como una sala de servidor.** Los
  controladores de salas de servidor conservan su identidad real de canal y servidor.
- **Registrada — repetir inicio, aceptación, SDP o ICE después de reconectar, o
  transferir la llamada al endpoint nuevo.** La reconexión lee el estado de la llamada;
  los comandos inciertos se reconcilian con lecturas, no se repiten.
- **Registrada — hacer sonar un único dispositivo.** Hacer sonar todos los sockets le
  permite a la persona elegir un dispositivo, y el backend selecciona al ganador.
- **Registrada — solicitar el micrófono durante el timbre.** El timbre entrante no
  solicita ninguno; el audio se crea solo después de que se selecciona el socket que dio
  el consentimiento.
- **Registrada como no introducida — un nuevo servicio en segundo plano, push,
  integración con llamadas del sistema, grabación o un proveedor de STUN/TURN.** Se
  reutiliza el servicio en primer plano existente de compartir pantalla. En cuanto a los
  servidores ICE, el código fuente actual pasó desde entonces a un STUN público por
  defecto con un override en tiempo de build
  (`packages/shared/src/voice/iceServers.ts`).
