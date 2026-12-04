> Traducción al español de [`0007-two-factor-authentication-edge-policy.md`](0007-two-factor-authentication-edge-policy.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0007: Exponer la finalización del challenge TOTP con una política de borde acotada

- Estado: aceptada
- Fecha: 2026-10-22
- Issue: DIS-330
- Depende de: Users [ADR 0013](../../../discordia-users/docs/adr/0013-totp-challenges-and-recovery-codes-es.md)

## Contexto

Users es dueño del enrolamiento TOTP, los códigos de recuperación, los challenges del login con contraseña, los límites
persistentes de intentos y la creación final de la sesión. Los clientes llegan a esas operaciones a través
del Gateway. La administración de la cuenta ya tiene una sesión válida, mientras que la finalización del challenge
ocurre antes de que Users haya creado la nueva sesión.

La excepción pública no debe exponer rutas de administración vecinas. El login con contraseña ahora
puede devolver una sesión común o un challenge de primer factor, y la finalización del challenge
consume estado de un solo uso antes de crear una sesión. Por lo tanto, ambas mutaciones
necesitan un comportamiento explícito de cuerpo, abuso, credenciales y reintentos en el borde.

## Decisión

El Gateway mantiene todos los métodos bajo `/api/v1/users/me/two-factor` protegidos por la validación normal
de access token y de sesión actual. Hace público solo el par exacto de método/ruta
`POST /api/v1/users/sessions/two-factor`. Los otros métodos, los segmentos de ruta extra
y las rutas cercanas de Users siguen protegidos; `OPTIONS` conserva el comportamiento global de CORS
existente.

El login con contraseña existente `POST /api/v1/users/sessions` sigue siendo público y el Gateway
reenvía su respuesta de sesión `201` o de challenge `202` sin interpretarla.
El login con contraseña y la finalización del challenge comparten un servicio dedicado de Users con
`retries: 0`: cualquiera de las dos operaciones puede hacer commit de estado de autenticación de un solo uso antes de que su
respuesta se pierda.

Cada ruta conserva el límite normal de 120 solicitudes del servicio y agrega un límite de 10 solicitudes por
minuto por IP más un límite de 8 KiB para el cuerpo. El Gateway quita el `Authorization` del cliente,
los headers de identidad reservados y una credencial de backend provista por el cliente antes de inyectar
su credencial de Users solo de runtime. No parsea, valida, transforma ni loguea la
contraseña, el challenge, el código TOTP, el código de recuperación, el secreto de aprovisionamiento ni las
credenciales de sesión devueltas.

Users sigue siendo la autoridad sobre la forma del challenge, el vencimiento, la vinculación con la versión de seguridad,
los intentos fallidos, la repetición de TOTP, el consumo atómico de códigos de recuperación y la creación de sesiones.
Un servicio Users no disponible produce una falla de upstream; el Gateway no la convierte
en un rechazo de credencial ni reintenta la solicitud.

## Alternativas rechazadas

- **Exponer un prefijo de ruta:** una ruta futura de administración o de sesión podría volverse pública
  sin una revisión explícita.
- **Mantener el login con contraseña en el servicio genérico de Users con reintentos:** puede crear
  una sesión o un challenge de un solo uso, así que una respuesta perdida hace insegura la repetición.
- **Validar los payloads del segundo factor en el Gateway:** duplica la política de Users y
  hace que otro componente maneje secretos de autenticación.
- **Usar solo el contador local de Kong:** se reinicia al reiniciar, no se comparte entre réplicas
  y no puede reemplazar el límite persistente de intentos por challenge de Users.
- **Devolver un error de credencial cuando Users no está disponible:** el borde no puede saber
  si el código era incorrecto o si se perdió la respuesta commiteada.

## Consecuencias

- Los clientes que comparten IP comparten la cuota de cada ruta, y los contadores locales se reinician cuando Kong
  se reinicia.
- Los cuerpos de más de 8 KiB fallan antes de que Users haga la validación a nivel de campos.
- Una falla de transporte puede dejar al cliente en la incertidumbre, pero el Gateway no puede crear una
  sesión duplicada repitiendo automáticamente la solicitud.
- No se introduce ninguna variable de entorno, dependencia, migración de base de datos ni servicio
  adicional.

## Verificación

Los tests de política en Lua cubren la coincidencia exacta de la ruta pública, las rutas de administración protegidas,
el reemplazo de headers de confianza y las rutas vecinas. El ejecutor de contratos del Gateway construye
el contrato real de Users de DIS-329 y el Gateway, y luego cubre el enrolamiento, la preservación del challenge
de contraseña, la finalización con TOTP y con código de recuperación, la repetición, la creación de una sola sesión,
los límites de tamaño de solicitud y por IP, la indisponibilidad de Users y la ausencia de valores sensibles en los
logs de los servicios.
