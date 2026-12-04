> Traducción al español de [`0029-session-restoration-after-outages.md`](0029-session-restoration-after-outages.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# Restauración de la sesión después de una caída

Estado: aceptada

## Contexto

Una recarga limpia el token de acceso guardado en memoria. Web restaura a través de su
cookie de refresh HttpOnly; Android usa su registro de refresh en SecureStore.
Anteriormente, un refresh fallido al iniciar descartaba los datos guardados incluso
cuando no se podía llegar al servidor. Web entonces dejaba de intentar con la cookie,
todavía válida, en las recargas siguientes.

## Decisión

- Se mantienen el login y las rutas protegidas detrás de la verificación de inicio.
- Un refresh exitoso restaura la sesión. Una credencial rechazada (`401` o `422` por
  solicitud malformada) limpia el registro guardado y permite el login.
- Las fallas de red, de servicio, de respuesta malformada y de almacenamiento dejan la
  validez como desconocida. Se conservan los datos guardados, se limpia la autenticación
  activa en memoria y se muestra un reintento explícito.
- Se reutiliza un único hook de inicio de Shared en ambas plataformas. La repetición de
  efectos de React observa la misma promesa; no debe emitir solicitudes de refresh de un
  solo uso duplicadas.
- No se reintenta automáticamente. Una respuesta perdida puede haber consumido el
  refresh token; si Users lo rechaza en el siguiente intento, la persona debe volver a
  iniciar sesión.

## Consecuencias

Una caída ya no destruye la recuperación al iniciar, pero no otorga acceso offline. No
hay período de gracia para el refresh token ni coordinación entre pestañas del
navegador. Web igual necesita su etiqueta de presentación guardada; limpiar esa etiqueta
requiere login. La renovación ordinaria dentro de la sesión y el logout explícito
conservan su comportamiento existente.

La alternativa rechazada fue tratar cada verificación fallida como logout: más simple,
pero confundía “no alcanzable” con “no autenticado”. HTTP sigue siendo el transporte de
la verificación de sesión; RabbitMQ sigue manejando la revocación asíncrona de los
sockets existentes.

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro;
la decisión anterior no cambia._ Las opciones **registradas** ya están rechazadas en
este ADR o en un documento enlazado. Las opciones **comparables** quedan descartadas por
las restricciones citadas; el repositorio no registra que se hayan evaluado cuando se
tomó la decisión.

- **Registrada — tratar cada verificación fallida como logout.** Más simple, pero
  confundía "no alcanzable" con "no autenticado" y descartaba datos que todavía eran
  válidos.
- **Registrada — reintentar automáticamente el refresh de inicio.** Una respuesta
  perdida puede haber consumido el refresh token de un solo uso; la persona elige
  **Reintentar**.
- **Registrada — abrir pantallas protegidas a partir de datos guardados durante una
  caída.** La decisión no otorga acceso offline; el login y las rutas protegidas siguen
  detrás de la verificación de inicio.
- **Registrada — una verificación de inicio por plataforma.** Un único hook de Shared
  sirve a ambas, y la repetición de efectos de React observa la misma promesa en lugar
  de emitir un segundo refresh.
- **Comparable — un período de gracia para el refresh token o coordinación entre
  pestañas del navegador.** Las consecuencias establecen que no existe ninguno de los
  dos. Un período de gracia cambiaría el contrato de refresh del que Users es dueño; la
  coordinación entre pestañas es trabajo de cliente que esta decisión no agrega.
