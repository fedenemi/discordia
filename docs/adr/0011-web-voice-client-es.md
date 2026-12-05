> Traducción al español de [`0011-web-voice-client.md`](0011-web-voice-client.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0011: Ciclo de vida de la conexión de voz en el navegador

## Contexto

Web necesita participar en canales de voz desde el navegador: autenticar un socket `/ws`
de Gateway, ser admitido en la sala según la decisión `connect_voice` de Servers, e
intercambiar ofertas WebRTC e ICE con cada uno de los demás participantes. El navegador no puede
adjuntar un header `Authorization` a un `WebSocket`, y una sesión de login válida por sí sola
no otorga acceso a ningún canal. Dos pares podrían enviar ofertas al mismo tiempo, las señales
pueden llegar antes de tiempo o repetidas, y el audio tiene que seguir funcionando mientras la persona navega
pero detenerse por completo cuando termina la llamada. El backend retransmite la señalización pero no
transporta ni detiene directamente el audio.

## Decisión

Web usa el access token existente en memoria para abrir `/ws` de Gateway con los dos
subprotocolos especificados por el ADR 0004 de Gateway. Refresca un token vencido o a punto de
vencer mediante el flujo de sesión HTTP existente antes de un nuevo handshake.
El evento `connected` del socket significa readiness del transporte; Web envía `voice_join`
y espera `voice_joined` antes de considerar que se unió a la sala. Servers sigue siendo
la autoridad para `connect_voice`.

Una persona inicia la voz de forma explícita. Web se une a una sala antes de pedir acceso al micrófono cuando se permite hablar,
y crea una conexión WebRTC por cada participante remoto. El ID temporal de
participante más chico envía la oferta; el otro responde. El ICE recibido antes de la
descripción remota espera en la cola de ese par, y los IDs de solicitud de señal repetidos se ignoran
durante la participación actual. Un roster reemplaza al roster anterior, incluso cuando
el descubrimiento entre instancias todavía se está poniendo al día.

El espacio de trabajo de Web con sesión iniciada es dueño de un intento de voz y de su reproducción, independientemente
de la pantalla de canal seleccionada. Navegar por canales o servidores y abrir el Perfil
conservan la llamada. Unirse explícitamente a otro canal de voz retira el
intento actual y detiene su audio antes de pedir la captura/admisión para el nuevo.
Ambas barras laterales muestran la llamada actual con acciones para volver y colgar.

El desmontaje del espacio de trabajo/sesión, colgar explícitamente, el cierre del socket, la admisión denegada,
la pérdida de la admisión a la sala o una conexión fallida con un par cierran todas las conexiones con pares
y detienen las pistas locales del micrófono. Reintentar abre un nuevo socket y vuelve a negociar; el SDP y el ICE anteriores no se
reproducen de nuevo. El audio remoto sigue disponible mediante los controles de audio visibles del navegador
si el autoplay está bloqueado.
Una señal ICE rechazada porque su destino acaba de irse no cierra la sala del
participante restante; el roster quita a ese par.

## Motivo y consecuencias

El navegador no puede adjuntar un header `Authorization` a un `WebSocket`, y una
sesión de login válida por sí sola no otorga acceso a ningún canal. Los IDs temporales de participante mantienen
la negociación de voz separada de los IDs privados de sesión de login. La asignación determinista de quién
hace la oferta evita ofertas simultáneas sin agregar otro comando de señalización.
Cerrar solo `/ws` dejaría funcionando el audio de los pares ya conectados.

La configuración inicial de pares no tiene servidores STUN/TURN. Dos procesos locales de Chrome
con micrófonos sintéticos intercambiaron paquetes de audio en ambas direcciones,
y salir detuvo la pista y la conexión con el par. La reproducción audible en
dispositivos físicos sigue sin verificarse. Esta configuración evita elegir un proveedor o exponer una
credencial en el build del cliente. La conectividad a través de redes restrictivas sigue sin probarse; agregá
una configuración STUN/TURN aprobada solo cuando un test real demuestre la necesidad.
El backend no transporta ni detiene directamente el audio. Ver el
[contrato de salas](../../../discordia-communications/docs/voice-protocol.md) y la
[decisión de salas transitorias](../../../discordia-communications/docs/adr/0003-transient-voice-rooms-es.md) de Communications.

El [contrato de escucha](../../../discordia-infra/docs/contracts/voice-listening-v1.md)
ahora separa la participación del habla. Si el rol niega el habla, se une sin captura;
la pérdida de la capacidad detiene las pistas salientes y conserva la reproducción. La restauración queda
silenciada hasta una acción explícita. El audio nativo y el de producción siguen siendo evidencia separada.

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro; la decisión
de arriba no cambia._ Las opciones de abajo se toman de este ADR o de un documento enlazado; esta
sección solo las reúne.

- **Registrada — un header `Authorization` en el socket del navegador.** El
  `WebSocket` del navegador no puede adjuntar uno.
- **Registrada en el [ADR 0004 de Gateway](../../../discordia-gateway/docs/adr/0004-browser-websocket-authentication-es.md)
  — un token en la URL, cookies de refresco ambientales o un ticket de un solo uso.** Ese registro
  los rechaza: un token en la URL se filtra a los logs de solicitudes, las cookies plantean dudas de CSRF y de
  origen, y un ticket necesita una nueva ruta de emisión y un almacenamiento compartido.
- **Registrada — tratar una sesión de login válida, o `connected`, como admisión a la sala.** Una
  sesión por sí sola no otorga acceso a ningún canal; Web espera `voice_joined` y Servers sigue siendo
  la autoridad para `connect_voice`.
- **Registrada — identificar a los pares por ID de sesión de login.** Los IDs temporales de participante mantienen
  la negociación de voz separada de los IDs privados de sesión de login.
- **Registrada — otro comando de señalización para resolver ofertas simultáneas.** La asignación
  determinista de quién hace la oferta (ofrece el ID de participante más chico) lo evita.
- **Registrada — cerrar solo `/ws` al salir.** El audio de los pares ya conectados
  seguiría funcionando.
- **Registrada — configurar un proveedor STUN/TURN en esta decisión.** El registro evita
  elegir un proveedor o exponer una credencial en el build del cliente hasta que un test real
  muestre la necesidad. El código actual cambió este punto desde entonces:
  `packages/shared/src/voice/iceServers.ts` usa por defecto un servidor STUN público y
  acepta una lista en tiempo de build (`VITE_ICE_SERVERS`); por defecto no se configura ningún relay TURN.
- **Registrada en el [ADR 0001 de Communications](../../../discordia-communications/docs/adr/0001-peer-to-peer-webrtc-es.md)
  — un servidor de medios (LiveKit o una SFU autoalojada).** Ese registro lo rechaza por su
  costo de infraestructura y operativo; acá el backend no transporta ni detiene el audio.
