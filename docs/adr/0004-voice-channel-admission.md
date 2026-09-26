# ADR 0004: Autorizar la entrada a voz en Servers

## Motivo

Una sesión válida identifica al usuario, pero no le concede acceso a cualquier
canal. Servers ya conoce los canales, miembros y roles; Communications necesita
una respuesta actual antes de admitir a alguien a una sala.

## Decisión

Reutilizamos `POST /internal/v1/channel-access-decisions` con
`permission: "connect_voice"` y la credencial de servicio existente.

- El usuario debe ser miembro actual y el canal debe ser de tipo `voice`.
- Un miembro ordinario necesita `view_channels` y `connect_voice`, aunque los
  obtenga de roles distintos. Saber el ID de un canal oculto no permite entrar.
- Propietario y administrador no necesitan esos permisos explícitos, pero
  tampoco pueden entrar por voz a un canal de texto. `speak` es otro permiso:
  poder entrar no decide si se puede transmitir audio.
- Servers deriva el servidor desde el canal. Si el pedido incluye `server_id`,
  también debe coincidir. Una sola consulta lee membresía, roles, canal y versión.
- El éxito conserva los campos existentes, con `text_channel: false`. Todo
  recurso inexistente o no autorizado devuelve `404 {"allowed": false}`;
  `Cache-Control: no-store` evita reutilizar decisiones caducadas.

## Alternativas y coste

No copiamos permisos en Communications: esa copia podría quedar desactualizada.
Tampoco usamos RabbitMQ para decidir la entrada: hace falta una respuesta HTTP
inmediata. El coste es esperar a Servers; si la consulta falla, no se debe admitir.

`access_version` describe el estado consultado, no es un pase permanente. Un cambio
posterior puede retirar el acceso; esta consulta no reserva permisos ni expulsa
participantes. Communications se ocupa del ciclo de vida de la sala.

No cambian tablas, credenciales ni variables. El contrato es aditivo: primero se
despliega Servers; una versión anterior rechazará `connect_voice` y el consumidor
debe tratar ese fallo como acceso denegado.

La operación de unión, presencia y señalización pertenece a Communications;
este contrato aporta la decisión previa de autorización.
