> Traducción al español de [`0005-registration-outcome-recovery.md`](0005-registration-outcome-recovery.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0005: Recuperar un resultado de registro incierto con un login

- Estado: aceptada
- Fecha: 2026-09-29
- Issue: DIS-264
- Depende de: Users [ADR 0003](../../../discordia-users/docs/adr/0003-account-registration-es.md)

## Contexto

Users hace commit de la cuenta, el perfil y la sesión inicial antes de devolver la respuesta `201`
de registro. La ruta pública atraviesa el Gateway, así que un timeout de lectura del Gateway
puede ocurrir después de ese commit pero antes de que un cliente reciba las credenciales de la sesión. Por
lo tanto, un `504` no indica si el registro falló o si tuvo éxito con una
respuesta perdida.

No es seguro repetir el registro solo porque se perdió una respuesta. La restricción de email
único de Users impide una segunda cuenta, pero otro `POST /api/v1/users` igual
transformaría el resultado incierto de la entrega en el contrato deliberado `409 email_in_use`.
Users además guarda solo el hash del refresh token, así que no puede reproducir las
credenciales de la sesión inicial sin introducir un almacenamiento sensible de respuestas.

## Decisión

El Gateway enruta el registro público exacto `POST /api/v1/users` a través de un servicio
dedicado `users-registration`. Usa un timeout de lectura de 15 segundos, conserva los timeouts de
conexión y escritura de cinco segundos y declara cero reintentos. Su límite existente de 10 por minuto
por IP y la política de ruta pública se mantienen. Esto es política de enrutamiento de borde;
el Gateway no determina si Users hizo commit de un registro que agotó el timeout.

El cliente del Gateway compartido entre Web y Mobile trata como resultado incierto solo un `504` exacto devuelto por esa
solicitud de registro. Realiza una única solicitud existente
`POST /api/v1/users/sessions` con el mismo email, la misma contraseña y el modo de entrega del refresh token
seleccionado. Acepta la recuperación solo después de validar una sesión nueva
completa. Nunca repite el registro.

Si ese login falla, no se puede parsear como una sesión o falta la entrega de refresh
requerida, el cliente informa `registration_uncertain` y no deja ninguna sesión local
activa. Le indica a la persona que intente el login antes de enviar el registro de nuevo. La
recuperación no se aplica a `500`, `502` ni `503`; preserva la semántica existente de registro
`409 email_in_use` y `422`.

## Alternativas rechazadas

- **Reintentar el registro en el Gateway o en el cliente:** una respuesta perdida no hace
  idempotente a una mutación. Repetirla puede ocultar el resultado real detrás de un resultado
  de duplicado y viola la regla de un solo intento de registro.
- **Persistir y repetir la respuesta original de la sesión:** retener una credencial de refresh
  utilizable para reenviarla amplía la frontera de almacenamiento de secretos y no corresponde al
  contrato de cuenta actual.
- **Convertir cualquier registro duplicado en login:** `409 email_in_use` es un
  resultado explícito del producto, no una prueba de que este llamador creó la cuenta.
- **Tratar cualquier `5xx` como un registro exitoso:** siguen siendo posibles fallas antes de que Users reciba
  la solicitud; el cliente tiene evidencia para recuperarse solo en esta frontera
  del `504` del Gateway.
- **Agregar ahora idempotencia persistente del registro:** introduciría un nuevo protocolo público
  y un nuevo ciclo de vida de almacenamiento cuando el contrato de login existente establece de forma segura
  una sesión nueva en el caso de la cuenta commiteada.

## Consecuencias

- Los esquemas públicos de registro y login, las rutas, los códigos de status y la propiedad de Users
  no cambian.
- Una cuenta recuperada puede tener dos sesiones persistidas distintas: la sesión inicial
  cuyas credenciales nunca se entregaron y la sesión creada por el único login de
  recuperación. Ni el Gateway ni el cliente pueden recuperar la credencial inicial.
- El navegador usa la entrega existente por cookie y el cliente nativo usa la
  entrega existente en el cuerpo de la respuesta. Las credenciales quedan en el flujo normal de sesión y
  no deben entrar en los logs.
- No se necesita ninguna variable de entorno, dependencia, migración ni nuevo servicio backend.
- Hacer rollback de la política de timeout del Gateway restaura el comportamiento de timeout anterior pero
  no cambia la regla de recuperación del cliente. Hacer rollback del cliente restaura la falla
  genérica anterior después de un `504`; no altera datos ya commiteados por Users.

## Verificación

El ejecutor de contratos del Gateway construye los worktrees del issue, confirma un `201` a tiempo,
retiene un `201` commiteado más allá del plazo de 15 segundos para obtener un `504` y luego confirma
que un login devuelve una sesión utilizable. También verifica las cantidades esperadas de cuentas, perfiles y
sesiones, el `409` de duplicado preservado, las cantidades de solicitudes y la ausencia de
credenciales de las solicitudes y de tokens
emitidos en los logs del fixture y de los servicios. Los tests del cliente compartido cubren tanto la entrega
por cookie como en el cuerpo de la respuesta, las sesiones de recuperación mal formadas, las fallas distintas de `504` y el
resultado incierto tipado. Estos chequeos requieren una ejecución aparte; el ADR no
afirma que el CI o un deploy los hayan completado.
