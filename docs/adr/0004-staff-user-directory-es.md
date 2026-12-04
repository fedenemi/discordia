> Traducción al español de [`0004-staff-user-directory.md`](0004-staff-user-directory.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0004: Directorio de usuarios en vivo para el staff y suspensión confirmada

- Estado: aceptada
- Fecha: 2026-10-20

## Contexto

Users ya es dueño del descubrimiento y la suspensión de cuentas por parte del staff. Su listado acepta
un único prefijo literal de email o nombre, un estado de cuenta opcional y un cursor de continuación.
Las páginas son lecturas actuales: cambiar el nombre o el estado de un ancla puede invalidar un cursor.

## Decisión

- Enviar explícitamente un único campo de búsqueda más el estado. Usar la sesión compartida existente,
  la ruta protegida y el cliente del Gateway; Users autoriza cada solicitud. Validar solo
  la proyección de cuenta consumida antes de renderizar. Sin dependencias agregadas.
- Solicitar 50 filas con Next/Previous. Conservar el historial de cursores, volver a consultar las páginas anteriores
  y reiniciar ante cambios de filtros. Un número de página local describe la navegación, no un
  total ni un snapshot congelado. Una continuación fallida ofrece un reinicio explícito en la primera página.
- Ocultar las filas apenas cambia la consulta aplicada. Abortar las lecturas reemplazadas/desmontadas
  e ignorar las respuestas tardías para que los filtros viejos no puedan sobrescribir los resultados actuales.
- Reutilizar la suspensión confirmada con el UUID seleccionado y el snapshot de nombre/email.
  Bloquear la selección del directorio hasta la cancelación o la finalización. Solo un éxito confirmado
  reinicia la búsqueda aplicada desde la página uno; no actualizar de forma optimista el estado de la cuenta.
- Ofrecer un refresco manual para los cambios externos, incluida la reactivación. Mantener las lecturas
  independientes de los eventos de mutación y preservar el comportamiento compartido ante 401/403 y comandos
  inciertos. Las filas suspendidas ofrecen la reactivación confirmada correspondiente bajo las mismas
  reglas; consultá [Arquitectura](../architecture.md#user-reactivation).

## Alternativas y consecuencias

El filtrado del lado del cliente buscaría solo en una página parcial. Los filtros separados de email/nombre,
los saltos aleatorios de página y los totales prometerían un contrato de backend que no existe.
Las actualizaciones optimistas de filas se perderían los cambios en la pertenencia al filtro y en la validez del cursor.
Volver a consultar cuesta otra solicitud acotada, pero Users sigue siendo la fuente de verdad.
No hay consulta periódica, suscripción en vivo ni garantía de snapshot entre páginas.

Las decisiones de sesión y de suspensión siguen en el [ADR 0001](0001-browser-staff-session-es.md)
y en el [ADR 0002](0002-confirmed-user-suspension-es.md). El contrato autoritativo del listado
está en [Users](../../../discordia-users/README.md#administrative-user-listing).
