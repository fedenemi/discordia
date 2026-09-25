# ADR 0008: Progreso de lectura en Web

## Decisión

Web propone la última secuencia **continua** que aparece dentro del área visible del canal, con la pestaña y la ventana activas. Espera a que cargue el primer historial; no toma un evento en vivo aislado como prueba de haber visto los anteriores. Notifications valida el acceso y la secuencia, guarda un avance que nunca retrocede y devuelve el progreso efectivo.

«Marcar todo como leído» no envía una secuencia elegida por Web: Notifications captura la actividad accesible de cada canal. Después de esa petición, Web vuelve a consultar las marcas incluso si hubo un fallo parcial. Una petición fallida se muestra y puede reintentarse; el cliente no borra marcas por su cuenta.

## Motivo y límite

Abrir un canal o recibir un mensaje en segundo plano no prueba que la persona lo vio. Marcar la secuencia máxima recibida podría borrar un hueco pendiente. La visibilidad del navegador es una señal práctica, no una confirmación humana de lectura.

La UI de mensajes aún usa una fixture: la integración real espera las credenciales WebSocket de DIS-199 y la confirmación de suscripción descrita en el ADR 0007. Las rutas de Notifications están desactivadas por defecto y sus proveedores de acceso/secuencia siguen pendientes. Las pruebas de esta decisión verifican la conducta del cliente, no la entrega integrada entre servicios.
