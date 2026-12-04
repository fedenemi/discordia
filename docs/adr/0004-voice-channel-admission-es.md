> Traducción al español de [`0004-voice-channel-admission.md`](0004-voice-channel-admission.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0004: Autorizar la admisión a canales de voz en Servers

## Contexto

Una sesión válida identifica a un usuario, pero no otorga acceso a todos los canales.
Servers es dueño de los canales, la membresía y los roles. Communications necesita una
decisión actual antes de admitir al usuario en una sala de voz.

## Decisión

Reutilizar `POST /internal/v1/channel-access-decisions` con
`permission: "connect_voice"` y la credencial de servicio existente.

- El usuario tiene que ser miembro actual, y el canal tiene que ser `voice`.
- Un miembro común necesita tanto `view_channels` como `connect_voice`, posiblemente
  a través de roles distintos. Conocer el ID de un canal oculto no otorga la entrada.
- Los owners y los administradores no necesitan esos grants explícitos, pero no pueden entrar a un
  canal de texto como si fuera de voz. `speak` es aparte: la admisión no decide si
  el usuario puede transmitir audio.
- Servers deriva el servidor a partir del canal. Si el request incluye
  `server_id`, tiene que coincidir. Una sola consulta lee la membresía, los roles, el canal y la
  versión de acceso.
- El éxito mantiene los campos de respuesta existentes con `text_channel: false`.
  Los recursos inexistentes y no autorizados devuelven `404 {"allowed": false}`.
  `Cache-Control: no-store` evita que se reutilicen decisiones viejas.

## Alternativas y costo

Copiar los permisos en Communications podría dejarlos desactualizados. RabbitMQ no puede
dar la decisión inmediata que se necesita en la admisión. La llamada HTTP agrega una espera;
si falla, Communications tiene que denegar la admisión.

`access_version` describe el estado que leyó la consulta, no un pase permanente.
Un cambio posterior puede quitar el acceso. Esta decisión de solo lectura no reserva un
grant ni expulsa a un participante; Communications es dueño del ciclo de vida de la sala.

No cambian tablas, credenciales ni variables de entorno. El contrato es
aditivo: deployá Servers primero. Una versión anterior de Servers rechaza `connect_voice`,
y el consumidor tiene que tratar esa falla como una denegación.

Communications es dueño de la incorporación, la presencia y la señalización. Este contrato aporta
solo la decisión de autorización previa.

## Consecuencias

- La admisión a voz usa la misma decisión, propiedad de Servers, que el resto del acceso a canales,
  así que los permisos nunca se copian en Communications.
- Cada admisión espera una llamada HTTP; cuando esa llamada falla, Communications
  deniega la admisión.
- Una decisión exitosa es un snapshot, no un lease. Un cambio de permisos posterior
  no expulsa a un participante que ya se unió; el ciclo de vida de la sala sigue
  en manos de Communications.
- La admisión no decide `speak`; transmitir audio es una verificación aparte.
- Servers tiene que estar deployado antes de que los consumidores dependan de `connect_voice`, porque un
  Servers anterior lo rechaza y esa falla se trata como denegación.
