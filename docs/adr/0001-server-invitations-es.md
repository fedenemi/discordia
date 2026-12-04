> Traducción al español de [`0001-server-invitations.md`](0001-server-invitations.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# Invitaciones a servidores: decisiones y flujo de requests

Estado: aceptada. Servers es dueño de estas reglas; Users y Gateway aportan la identidad actual.

## Contexto

Los miembros necesitan un link compartible que le permita a otra persona intentar unirse a un servidor.
Ese link es una capacidad bearer: quien lo tenga puede intentar unirse, así que debe
resistir que lo adivinen, no debe poder recuperarse desde el almacenamiento y debe dejar de funcionar
cuando vence, se queda sin usos o se revoca. Una sesión de login válida solo
identifica a quien llama; no dice nada sobre quién puede crear, listar o revocar las
invitaciones de un servidor. La revocación y el canje pueden competir, así que ambos necesitan un
orden definido frente al mismo estado actual de la base de datos.

## Decisión

Servers es dueño de las invitaciones y decide cada request a partir de sus propios datos de membresía y
roles, nunca solo a partir del estado de login. El owner y los miembros con
`administrator` gestionan todas las invitaciones de un servidor; los miembros con
`create_invites` crean invitaciones y gestionan las propias. Una invitación es un
bearer aleatorio de 32 bytes, que se devuelve una sola vez en el fragmento de la URL y se guarda solo como un
hash SHA-256. Las secciones siguientes dan los detalles.

## Autenticación no es permiso

Gateway verifica el JWT de acceso y le pregunta a Users si su sesión de login sigue siendo
válida. Servers verifica la credencial de ingreso de Gateway antes de confiar en su header de usuario.
Después Servers lee la membresía y los grants de roles desde su propia base de datos. Ni el estado global
de staff ni un ID de usuario en un payload del cliente otorgan autoridad sobre invitaciones.

Una **sesión de login** es un registro de Users que dura hasta siete días. Una **sesión de base de datos**
es un recurso transaccional de vida corta para una sola operación. Una **invitación** es una
capacidad compartible para intentar unirse; no inicia la sesión de nadie.

Ver las decisiones de Users sobre [autenticación](../../../discordia-users/docs/adr/0001-authentication-and-session-identity-es.md)
y [ciclo de vida de la sesión](../../../discordia-users/docs/adr/0002-session-validation-refresh-and-revocation-es.md)
para claves de firma, rotación de refresh, almacenamiento y verificaciones inmediatas de logout.

## Política de permisos

| Quien llama actualmente | Crear | Listar y revocar |
| --- | --- | --- |
| Owner del servidor o miembro con `administrator` | Sí | Todas las invitaciones de ese servidor |
| Miembro con `create_invites` | Sí | Sus propias invitaciones |
| Cualquier otra persona | No | No |

El rol Member predeterminado ya otorga `create_invites`. La propiedad sigue a la
membresía actual del owner, no a quien creó originalmente el servidor. Evitamos inventar un nuevo
permiso `manage_invites` e impedimos que los miembros comunes revoquen los links
de otros. Cada request vuelve a verificar la autoridad; quien creó una invitación y se va pierde el acceso de gestión.
Las invitaciones existentes siguen siendo usables hasta su propio vencimiento, agotamiento o revocación;
el logout o la salida de quien la creó no las revoca por sí mismos.

## Decisiones sobre el link y el almacenamiento

- Generar 32 bytes criptográficamente aleatorios; codificarlos como 43 caracteres Base64URL.
- Guardar solo el SHA-256 de los **bytes decodificados**, protegido por la restricción de unicidad existente.
  Los tokens aleatorios resisten que los adivinen; las contraseñas necesitan un hash más lento porque las eligen personas.
- Devolver `INVITATIONS_LANDING_URL#token=<bearer>` una sola vez, después del commit. No hace falta un JWT:
  el vencimiento, la cantidad de usos y la revocación requieren igual el estado actual de la base de datos.
- Usar el HTTPS configurado, nunca el header Host del request. Se permite HTTP para el desarrollo
  en loopback o para el opt-in exacto de pruebas locales `INVITATIONS_ALLOWED_LAN_IPV4`.
  Infra descubre a quién pertenece el host; Servers valida el host exacto y prohíbe
  el opt-in en producción. Las credenciales, las queries y los fragmentos existentes siguen rechazándose.
- Un fragmento no se envía en el request HTTP inicial al frontend. Igual es un secreto:
  el futuro cliente debe quitarlo de la barra de direcciones después de capturarlo, evitar analytics/logs,
  conservarlo solo lo necesario durante el login y enviar el canje en el body de un request.
- La creación devuelve `Cache-Control: no-store`; los listados exponen metadatos, nunca el bearer ni el hash.
  Una respuesta perdida no puede reproducirse a partir de un hash. Reintentar crea otro link; se lista
  y se revoca el que no se usa. Aceptamos ese costo en lugar de guardar secretos recuperables.

## API pública

Todas las rutas están bajo `/api/v1/servers/{server_id}/invitations` y requieren autenticación de Gateway.

| Método | Entrada | Éxito |
| --- | --- | --- |
| POST | `{ "expires_at": null, "max_uses": null }`; ambos campos opcionales | 201 con los metadatos de `invitation` y un `invite_url` de un solo uso |
| GET | `limit` 1–100, 50 por defecto; `cursor` opcional con el UUID de una invitación | 200 con `invitations` y `next_cursor` que puede ser null |
| DELETE `/{invitation_id}` | Sin body | 204, incluso para una fila accesible ya revocada |

Un vencimiento explícito requiere zona horaria y debe ser posterior al momento verificado después de
tomar el lock. En el instante exacto del vencimiento el link ya está vencido. Un límite de usos es un entero estricto
de 1 a 2.147.483.647. Null significa ilimitado; cero es inválido.

Activa significa que `revoked_at` es null, que el vencimiento no existe o está en el futuro y que quedan usos.
La paginación ordena por `(created_at, id)` usando el índice existente. La fila del cursor puede
estar vencida o revocada, pero quien llama todavía tiene que poder gestionarla. Las páginas son lecturas actuales,
no un snapshot congelado. La autorización se vuelve a verificar en cada página; las lecturas en curso
no se cancelan retroactivamente. Una entrada inválida da 422; los recursos o permisos inaccesibles
comparten el 404. Si falta la configuración del link, solo POST devuelve 503.

## Recorrido de la transacción

```text
create: Gateway identity → lock server → check current authority
        → check expiry → generate secret → insert hash → commit → reveal link
revoke: Gateway identity → lock server → check current authority
        → lock invitation → set first revoked_at → commit → 204
```

El servicio de aplicación es dueño de estos pasos y del momento del commit; su repositorio es dueño del SQL.
La dependencia del request cierra la sesión de base de datos y hace rollback del trabajo sin terminar.
No publiques un link ni confirmes una revocación antes de que el commit tenga éxito.

El canje usa el mismo orden de locks **servidor, después invitación**, verifica la
validez actual después de tomar los locks y commitea juntos el conteo de usos y la membresía. Un join ordenado
primero puede tener éxito; una revocación ordenada primero bloquea el join. La revocación nunca quita
miembros existentes. Los futuros escritores de roles, propiedad, membresía y bans deben cooperar
con el lock del servidor para que la autorización de mutaciones siga ordenada.

RabbitMQ no aporta valor a esta decisión sincrónica sobre una sola base de datos. Una cola solo podría
demorar la revocación. Unirse registra un evento de membresía separado para Notifications;
ver la [decisión sobre el canje](0003-invitation-redemption-es.md).

## Verificación y límites

La política y los tests con PostgreSQL real cubren cambios de permisos, aislamiento de alcance,
vencimiento, límites, paginación, rollback y ambos órdenes de revocación/canje. La
prueba de canje anterior, solo para tests, establece el orden de locks; el endpoint real de join
y sus tests de ban, membresía y eventos están documentados en la
[decisión sobre el canje](0003-invitation-redemption-es.md). Las pantallas de llegada de los clientes siguen
siendo trabajo aparte.

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro; la decisión anterior no cambia._

**Registrada** marca una opción que este registro o un documento enlazado ya rechaza;
el motivo se toma de ahí. **Comparable** marca una opción técnicamente comparable
descartada por la restricción citada; el repositorio no registra que se haya
evaluado cuando se tomó la decisión.

- **Registrada — un JWT firmado como link de invitación.** El vencimiento, la cantidad de usos y
  la revocación necesitan el estado actual de la base de datos en cada intento, así que un token
  autocontenido no agrega nada ("Decisiones sobre el link y el almacenamiento").
- **Registrada — guardar el bearer en una forma recuperable para poder reproducir una respuesta
  de creación perdida.** Solo se guarda el SHA-256 de los bytes decodificados. Un
  reintento crea otro link, y el que no se usa se lista y se revoca. El
  registro acepta ese costo en lugar de conservar secretos recuperables.
- **Registrada — un hash lento de contraseñas para el token.** El token son 32 bytes
  aleatorios, que resisten que los adivinen; los hashes más lentos existen para secretos que eligen
  las personas.
- **Registrada — un nuevo permiso `manage_invites`.** La creación reutiliza
  `create_invites`. El listado y la revocación se limitan por la autoridad de owner o de `administrator`,
  o si no a los propios links de quien llama, así que los miembros comunes no pueden revocar
  las invitaciones de otros ("Política de permisos").
- **Registrada — armar el link a partir del header `Host` del request.** El link usa
  el `INVITATIONS_LANDING_URL` configurado. Se acepta HTTP solo para loopback o
  el opt-in exacto de pruebas locales, que está prohibido en producción.
- **Registrada — revocar a través de RabbitMQ.** La revocación es una decisión sincrónica
  en una sola base de datos; una cola solo podría demorarla ("Recorrido de la transacción").
- **Comparable — llevar el bearer en el path de la URL o en el query string.** El
  registro lo pone en el fragmento porque un fragmento no se envía en el request HTTP inicial
  al frontend, y exige el canje en el body de un request sin captura en
  analytics ni logs. Un valor en el path o en la query llegaría al origen web en
  la primera carga.

## Consecuencias

- El bearer se revela una sola vez, después del commit. Una respuesta de creación perdida no puede
  reproducirse; quien llama crea otro link y revoca el que no se usa.
- Las invitaciones sobreviven al logout y a la salida de quien las creó; solo el vencimiento,
  el agotamiento o la revocación las terminan. Quien las creó y se va pierde el acceso
  de gestión porque cada request vuelve a verificar la autoridad actual.
- La revocación nunca quita a los miembros que ya se unieron; un join ordenado antes de la
  revocación puede tener éxito.
- Los futuros escritores de roles, propiedad, membresía y bans deben tomar el mismo lock
  del servidor para que la autorización de mutaciones siga ordenada.
- Sin configuración del link solo POST queda no disponible (`503`); el listado y la
  revocación siguen funcionando. Las pantallas de llegada de los clientes siguen siendo trabajo aparte.
