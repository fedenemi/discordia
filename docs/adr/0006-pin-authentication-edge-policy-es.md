> Traducción al español de [`0006-pin-authentication-edge-policy.md`](0006-pin-authentication-edge-policy.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0006: Exponer la autenticación con PIN de dispositivo con una política de borde acotada

- Estado: aceptada
- Fecha: 2026-10-20
- Issue: DIS-324
- Depende de: Users [ADR 0012](../../../discordia-users/docs/adr/0012-device-bound-pin-authentication-es.md)

## Contexto

Users es dueño del enrolamiento, la verificación, los contadores persistentes de fallas, el bloqueo del dispositivo y
la creación de sesiones para la autenticación con PIN. Android tiene que llegar a esas operaciones a través
del Gateway. El enrolamiento ya tiene un access token, mientras que el login tiene que funcionar antes de que la
instalación tenga una sesión actual.

La excepción pública no debe exponer operaciones vecinas de Users. Una solicitud de login
contiene dos credenciales y crea una sesión, así que el abuso anónimo, los cuerpos demasiado grandes,
el registro de credenciales en logs, la identidad falsificada y una repetición automática hacia el upstream necesitan un comportamiento
de borde explícito.

## Decisión

El Gateway mantiene `POST /api/v1/users/me/pin-credentials` protegido por la validación normal de access token
y de sesión actual. Hace público solo el par exacto de método/ruta
`POST /api/v1/users/sessions/pin`. Los otros métodos, los segmentos de ruta extra y las rutas cercanas
de Users siguen protegidos; `OPTIONS` conserva el comportamiento global de CORS existente.

El login público igual pasa por el plugin global de autenticación. El Gateway quita
el `Authorization` del cliente, los headers de identidad reservados y cualquier credencial de backend
provista por el cliente antes de inyectar su credencial de Users solo de runtime. No parsea ni
valida ninguno de los dos factores del PIN y no loguea los cuerpos de las solicitudes.

La ruta dedicada de login con PIN aplica el límite normal de 120 solicitudes del servicio más un
límite de 10 solicitudes por minuto por IP y un límite de 8 KiB para el cuerpo de la solicitud. Su servicio
upstream tiene `retries: 0`, porque una falla en la respuesta no prueba que Users no haya
hecho commit de la nueva sesión. El Gateway reenvía las respuestas de éxito, bloqueo, validación y
falla segura de Users sin convertirse en la fuente de la política de cuentas o dispositivos.

## Alternativas rechazadas

- **Exponer un prefijo de ruta:** una ruta agregada más adelante podría volverse pública sin revisión.
- **Validar el PIN en el Gateway:** duplica la política de credenciales y obligaría
  al Gateway a manejar un secreto propiedad de Users.
- **Usar solo el contador local de Kong:** se reinicia al reiniciar, no se comparte entre réplicas
  y no puede reemplazar el bloqueo duradero por dispositivo de Users.
- **Reintentar el login automáticamente:** Users pudo haber hecho commit de una sesión antes de que se perdiera una
  respuesta del upstream, así que la repetición podría crear una segunda sesión.
- **Agregar ahora almacenamiento distribuido de rate limit:** el despliegue aprobado todavía tiene una única
  instancia del Gateway; la coordinación queda diferida hasta escalar horizontalmente.

## Consecuencias

- Los clientes que comparten IP comparten la cuota de login con PIN, y los contadores locales se reinician cuando Kong
  se reinicia.
- Un servicio Users no disponible produce una falla de upstream en el Gateway sin debilitar la
  autenticación ni repetir la solicitud.
- Los logs del Gateway conservan los metadatos comunes de la solicitud pero nunca contienen el cuerpo de la solicitud,
  el PIN, la credencial del dispositivo ni las credenciales de sesión emitidas.
- No se agrega ninguna variable de entorno, dependencia, migración de base de datos ni servicio.

## Verificación

Los tests de política en Lua cubren la coincidencia exacta de la ruta pública y el reemplazo de headers de confianza. El
ejecutor de contratos del Gateway construye las revisiones reales de Gateway y Users, enrola mediante una
sesión autenticada, hace login sin access token y verifica las rutas protegidas vecinas,
los headers falsificados, los límites de tamaño de solicitud y de rate por IP, la indisponibilidad de Users, la cantidad
de sesiones y la ausencia de valores de credenciales en los logs de los servicios.
