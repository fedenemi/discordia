> Traducción al español de [`0004-browser-websocket-authentication.md`](0004-browser-websocket-authentication.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0004: Autenticar los handshakes de WebSocket del navegador

- Estado: aceptada
- Fecha: 2026-09-24
- Issue: DIS-199

## Contexto

El Gateway ya valida un Bearer access token y le consulta a Users el estado actual de la
sesión durante cada handshake de `/ws`. El constructor estándar `WebSocket` del navegador
no puede definir `Authorization`, así que Web no puede usar ese camino existente.
El constructor sí puede ofrecer subprotocolos. Cuando lo hace, el navegador exige que el
servidor seleccione uno de los valores ofrecidos en su respuesta `101`.

## Decisión

Web pasa exactamente dos valores de protocolo ordenados a `new WebSocket(gatewayUrl, ...)`:

1. `discordia.auth.v1`, un nombre de protocolo público y fijo.
2. `discordia.jwt.<access-token>`, donde el token es el access JWT existente de
   Users, no un refresh token ni una nueva credencial de vida larga.

Los valores viajan en `Sec-WebSocket-Protocol` en `GET /ws`, nunca en la URL.
El Gateway rechaza una lista mal formada o una solicitud que además provea `Authorization`.
Aplica los mismos chequeos de firma del JWT, de claims y de sesión actual en Users que
el camino Bearer existente. Antes de hacer de proxy, quita todos los headers de subprotocolo e
identidad del cliente. Communications recibe solo la identidad confirmada por el Gateway.
Solo una respuesta `101` reenviada con éxito selecciona `discordia.auth.v1`; el
valor que lleva la credencial nunca se devuelve ni se reenvía.

Los clientes nativos pueden seguir usando el handshake Bearer existente sin solicitar
estos protocolos. El acceso de dominio sigue siendo responsabilidad de Communications. Un cliente
Web refresca su access token de vida corta mediante el flujo de sesión HTTP existente
antes de una nueva conexión; el Gateway no vuelve a validar un socket ya abierto.

## Alternativas consideradas

- Un token en la URL se filtra a los logs de solicitudes comunes y viola el contrato
  del cliente.
- Las cookies de refresh ambientales convertirían el handshake en una solicitud cross-origin
  con problemas de CSRF y de política de origen; además, las credenciales de refresh pertenecen solo
  a Users.
- Un ticket de un solo uso requiere una nueva ruta de emisión y un almacén de tickets compartido aunque
  el access JWT actual ya prueba la posesión y vence rápido.
- Devolver el protocolo que lleva la credencial pondría el JWT en la respuesta
  y lo expondría a registro adicional de headers. El valor fijo ofrecido satisface la
  negociación del navegador sin hacerlo.

## Consecuencias y verificación

El JWT aparece en un header de la solicitud en el Gateway, así que los proxies aguas arriba y
las herramientas de observabilidad no deben registrar `Sec-WebSocket-Protocol`. El Gateway en sí
nunca lo loguea. Se requiere TLS fuera del desarrollo en loopback. Un navegador recibe
solo un evento de error/cierre ante un handshake rechazado; no puede leer el cuerpo 401/503,
así que verifica el estado de la sesión por HTTP antes de reintentar o hacer logout.

Los tests unitarios cubren handshakes aceptados, mal formados y ambiguos, la eliminación de
headers y la negociación de protocolo constante. El test de integración aislado
verifica handshakes con formato de navegador a través del Gateway hasta Communications, incluidas
sesiones revocadas/vencidas y headers de identidad falsificados. Un smoke check en navegador
también tiene que confirmar que el constructor `WebSocket` acepta el protocolo seleccionado.
