> Traducción al español de [`0001-browser-staff-session.md`](0001-browser-staff-session.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0001: Sesión de staff en el navegador y cliente compartido del Gateway

- Estado: aceptada
- Fecha: 2026-10-19

## Contexto

El Backoffice necesita acceso de staff usando el contrato de sesión existente de Users/Gateway.
El navegador tiene que renovar credenciales de refresh de un solo uso sin crear rotaciones
en competencia, sin persistir credenciales legibles y sin confundir fallas de permisos con un logout.

## Decisión

- Mantener un tema de administración monocromático aparte: superficies negras, bordes grises, acciones
  blancas y fuentes del sistema. Los cambios de tema del cliente público no deben cambiar el estilo de los
  controles de staff. El header compartido del Backoffice pertenece a esta aplicación.
- Mantener en memoria el access token y la identidad devuelta por Users. Solicitar la entrega por cookie
  para las credenciales de refresh; recuperar la memoria mediante refresh después de una recarga. Nunca guardar
  tokens en Web Storage. HttpOnly impide leer la cookie de refresh, pero no
  vuelve segura a una aplicación con inyección de scripts.
- Usar un único store de sesión directo con la suscripción a store externo de React y `fetch`
  nativo. No se necesita ninguna dependencia de manejo de estado, segundo servidor de auth ni BFF para
  el contrato actual. El staff se lee de las respuestas validadas de login/refresh, nunca se
  decodifica del JWT ni se acepta desde el almacenamiento local.
- Negar el acceso a la UI a quienes no son staff y revocar la sesión recién creada/restaurada. Los dueños
  del backend igual tienen que autorizar cada operación administrativa; los guards de rutas son UX.
- Compartir una única promesa de refresh dentro de una pestaña y un Web Lock alrededor de cada mutación de cookies
  entre pestañas del mismo origen. Exigir almacenamiento del navegador y Web Locks sobre HTTPS o loopback
  local. No volver silenciosamente a rotaciones no coordinadas.
- Guardar solo un ID de sesión/marcador de cambio no secreto para limpiar pestañas desactualizadas después de un login,
  un logout o un refresh inválido. Las otras pestañas tienen que restaurar o iniciar sesión explícitamente. Este
  marcador nunca otorga acceso. Los chequeos de generación descartan las respuestas de auth reemplazadas.
- Las funcionalidades usan `src/lib/api/client.ts`. Refrescar poco antes del vencimiento del access token o una vez
  después de `401 invalid_session`, y luego repetir solo esa solicitud rechazada. Nunca repetir
  después de una falla de red, un 401 arbitrario o un 403. Rechazar cuerpos de solicitud en streaming y
  descartar resultados/reintentos cuando la sesión local cambia a otra identidad.
- Limitar las solicitudes HTTP a diez segundos, deshabilitar el cache y las redirecciones, y validar
  las respuestas de sesión en runtime. Mantener los mensajes del upstream fuera de los errores de la UI. Un segundo
  rechazo por sesión inválida limpia la auth local; los 403/503 y los errores de red no
  prueban que las credenciales sean inválidas. Un refresh fallido bloquea el panel hasta la recuperación;
  un logout fallido ofrece reintentar sin afirmar una revocación confirmada.

## Alternativas y consecuencias

Persistir los access tokens en localStorage simplificaría las recargas, pero extendería su
exposición a un almacenamiento legible por scripts. Un nuevo BFF podría mover los access tokens al servidor,
pero agrega un runtime y un contrato de cookies/CSRF sin un requisito actual.
El refresh no coordinado o los reintentos a ciegas entran en conflicto con la rotación de un solo uso de Users.

La cookie existente pertenece a un host/ruta, no a un puerto. Web y el Backoffice deberían
usar distintos hosts de loopback en local para no compartirla. Los Web Locks y los marcadores
de cambio no pueden coordinar orígenes distintos. Los despliegues HTTPS conservan la política de cookies
Secure/Partitioned de Users y la lista exacta de orígenes permitidos; la topología de hosts y la
compatibilidad con navegadores se tienen que verificar cuando se implemente el despliegue.

No se introduce ninguna API de backend, migración de base de datos, funcionalidad de administración de roles ni dependencia
nueva. El [ADR de sesión](../../../discordia-users/docs/adr/0002-session-validation-refresh-and-revocation-es.md) de Users
sigue siendo la autoridad sobre la rotación, el vencimiento absoluto, las cookies y la revocación.
