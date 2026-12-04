> Traducción al español de [`0003-password-recovery-edge-policy.md`](0003-password-recovery-edge-policy.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0003: Exponer la recuperación de contraseña con una política de borde acotada

- Estado: aceptada
- Fecha: 2026-09-23
- Issue: DIS-164

## Contexto

Users es dueño de la emisión de la recuperación de contraseña y del consumo del reseteo, pero los clientes pueden llamar
a las APIs del backend solo a través del Gateway. La recuperación tiene que funcionar antes de que un cliente tenga una sesión,
mientras el borde sigue impidiendo la identidad falsificada, el tráfico anónimo ilimitado y los
cuerpos de solicitud demasiado grandes que llevan secretos.

## Decisión

El Gateway expone solo estos contratos exactos sin autenticación:

- `POST /api/v1/users/password-recovery-requests`
- `POST /api/v1/users/password-resets`

El plugin global de sesión sigue quitando los headers públicos `Authorization`, de identidad de Discordia
y de credencial de backend. Después agrega la credencial de backend de confianza del Gateway pero
saltea la validación del JWT y de la sesión actual para estos pares exactos de método/ruta. Las rutas
casi coincidentes y los otros métodos siguen protegidos.

Las solicitudes de recuperación se limitan a cinco solicitudes por minuto por IP de cliente con la
política `local` de un solo nodo de Kong. El Gateway no inspecciona los valores de email ni los usa como claves de
rate limit. Users mantiene su propio límite de emisión por cuenta, así que los dos
controles protegen fronteras distintas sin exponer si una cuenta existe.

Ambas rutas aceptan cuerpos de solicitud de como máximo 8 KiB. Por lo demás, el Gateway reenvía sin cambios el
status, el cuerpo y los headers de cache de Users. El rechazo en el borde agrega solo la respuesta documentada
`429` de rate limit o la respuesta `413` de cuerpo demasiado grande. Los logs de acceso conservan sus
metadatos normales de la solicitud y nunca incluyen los cuerpos de las solicitudes.

## Alternativas rechazadas

- **Exigir una sesión:** impide que una persona que perdió el acceso lo recupere.
- **Hacer públicas todas las rutas `/api/v1/users`:** una excepción imprecisa podría saltear
  la exigencia de sesión en operaciones no relacionadas.
- **Hacer rate limiting por el email enviado:** requiere parsear cuerpos sensibles y permite que un
  atacante gaste la cuota de borde de otra cuenta.
- **Compartir contadores mediante un nuevo almacén de datos ahora:** el despliegue tiene un único Gateway;
  agregar coordinación antes de escalar horizontalmente sumaría infraestructura sin uso.

## Consecuencias

- Los usuarios que comparten IP comparten la cuota de cinco solicitudes.
- Los contadores locales se reinician con el Gateway y no se van a coordinar entre réplicas futuras;
  escalar horizontalmente requiere una decisión explícita de contadores compartidos.
- Users sigue siendo la autoridad del comportamiento seguro de `202`, `204`, `400`, `422` y `503`
  y de todas las reglas de contraseña/token/cuenta.

## Verificación

Tests de política enfocados cubren la coincidencia pública exacta y el reemplazo de headers. Los tests de
runtime a través del Gateway y Users reales cubren el reenvío de respuestas, los límites del borde, los límites
de cuerpo, los headers falsificados, CORS, HTTP nativo y una ruta protegida de Users no relacionada.
