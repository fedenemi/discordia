> Traducción al español de [`0017-server-departure-confirmation.md`](0017-server-departure-confirmation.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0017: Confirmar una membresía y reconciliar la salida antes de la navegación

## Contexto

Salir de un servidor elimina la membresía de la persona en Servers, que vuelve a
verificar la autorización y la titularidad cuando llega el DELETE; una indicación de
owner solo puede explicar la restricción de antemano. Servers reconoce intencionalmente
un DELETE dirigido a un ID de membresía obsoleto, así que un `204` no prueba que la
persona esté ausente ahora: puede haber vuelto a unirse de forma concurrente. Una
escritura fallida o una respuesta perdida deja el resultado incierto. Una vez
confirmada la salida, la entrada de la lista de ese servidor, la ruta, el alcance de
notificaciones, el chat, la presencia y la llamada de voz de Web deben retirarse sin
alterar el login ni los otros servidores.

## Decisión

Web y Android comparten el transporte de membresía y el estado de confirmación. Se lee
la membresía actual a través de Gateway antes de ofrecer la confirmación; el DELETE
apunta a ese ID de membresía exacto. La indicación de owner explica la restricción,
mientras que Servers vuelve a verificar la autorización y la titularidad al momento de
la escritura.

Después del 204, se lee la membresía otra vez. Solo una ausencia autoritativa retira el
servidor de la navegación. Una membresía de reemplazo requiere una confirmación nueva.
Una escritura o una lectura de seguimiento fallida preserva el contexto y ofrece una
verificación de membresía de solo lectura; nunca se repite automáticamente el DELETE
ni se redirige a una membresía de reemplazo.

La operación pertenece a la identidad estable de usuario/sesión y al servidor
seleccionado. La renovación del token la preserva; otro login, otro servidor o el
desmontaje abortan su E/S y retiran sus callbacks. Las solicitudes tienen un límite de
15 segundos, incluida la decodificación de la respuesta.

## Motivo y consecuencias

Ocultar el servidor de forma optimista confundiría una respuesta incierta con un
éxito. Tratar el 204 como prueba de ausencia actual también ocultaría una reincorporación
concurrente: Servers reconoce intencionalmente solicitudes dirigidas a IDs de membresía
obsoletos. La lectura extra cuesta un viaje de ida y vuelta, pero mantiene esta
distinción visible y testeable.

Ante una ausencia confirmada, se retiran las páginas pendientes de la lista, se refresca
desde la página uno, se limpian la ruta seleccionada y el canal recordado, y se quita el
alcance de notificaciones. Los owners montados de chat, navegación y presencia limpian al
desmontarse. Web además debe salir de su llamada de voz persistente correspondiente;
la voz de Android ya sigue el foco de la ruta. El login y los recursos que pertenecen a
otros servidores conservan sus tiempos de vida existentes.

Esta limpieza local no confirma la entrega del broker ni el cierre del socket remoto.
Se reutilizan el contrato existente de membresía de servidores y los owners de recursos;
no se agrega ningún endpoint, dependencia, configuración, esquema ni cola de reintentos
en segundo plano.

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro;
la decisión anterior no cambia._ Las opciones **registradas** ya están rechazadas en
este ADR o en un documento enlazado. Las opciones **comparables** quedan descartadas por
las restricciones citadas; el repositorio no registra que se hayan evaluado cuando se
tomó la decisión.

- **Registrada — ocultar el servidor de forma optimista.** Confundiría una respuesta
  incierta con un éxito.
- **Registrada — tratar el `204` como prueba de ausencia actual.** Ocultaría una
  reincorporación concurrente, porque Servers reconoce solicitudes dirigidas a IDs de
  membresía obsoletos; la lectura extra cuesta un viaje de ida y vuelta.
- **Registrada — repetir automáticamente el DELETE o redirigirlo a una membresía de
  reemplazo.** Ninguna de las dos cosas ocurre; una membresía de reemplazo requiere una
  confirmación nueva.
- **Registrada — una cola de reintentos en segundo plano.** No se agrega ninguna; una
  escritura o una lectura de seguimiento fallida preserva el contexto y ofrece una
  verificación de membresía de solo lectura.
- **Comparable — eliminar "mi membresía de este servidor" sin leerla antes.** El DELETE
  apunta al ID de membresía exacto leído antes de la confirmación, que es lo que permite
  distinguir una membresía de reemplazo de la confirmada.
