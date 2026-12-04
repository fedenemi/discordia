> Traducción al español de [`0004-web-invitation-entry.md`](0004-web-invitation-entry.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# Entrada por invitación en Web

Estado: aceptada para DIS-128.

## Contexto

Las invitaciones llegan como un link existente `/invite#token=<bearer>`. El bearer es un secreto compartible que agrega a la persona a un servidor cuando se canjea, así que Web tiene que convertir la apertura del link en una unión deliberada. Puede que la persona todavía no haya iniciado sesión, que abra el link sin intención de unirse o que esté baneada, y Servers responde intencionalmente a un ban y a una invitación inutilizable con el mismo `404`. El canje cambia la membresía en el servidor, así que un timeout o una respuesta perdida pueden ocultar una unión ya confirmada. Los usuarios de Android también necesitan una forma de continuar desde el mismo link en la app.

## Decisión

Web acepta el link existente `/invite#token=<bearer>`, quita su fragmento del historial del navegador de inmediato y conserva el bearer solo en la pestaña montada. Abrir el link no une: la persona tiene que tener una sesión de login y confirmar. El login o el registro en esa pestaña vuelve a la confirmación. Una recarga o un nuevo login pierde el bearer pendiente; la persona puede volver a abrir el link original.

La página también ofrece un traspaso explícito a Android mediante el esquema existente `discordia`. Pasa el bearer solo después de que la persona elige abrir la app; el ciclo de vida nativo está registrado en [la decisión de Mobile](0005-mobile-invitation-entry-es.md).

El cliente compartido envía el bearer en el cuerpo de `POST /api/v1/servers/invitations/redeem` a través de Gateway con el access token actual. Verifica que el mismo login de Users siga activo cuando llega la respuesta. Tanto `201` como `200` abren el servidor devuelto; el detalle del servidor y la lista de miembros existentes obtienen los datos actuales de Servers. El cliente no almacena ni infiere la membresía localmente.

Servers da intencionalmente el mismo `404` para una invitación inutilizable y para un ban. Web muestra un único mensaje seguro de no disponibilidad, así que no puede identificar específicamente un ban. Un timeout o una respuesta perdida pueden venir después de una unión ya confirmada; Web informa la incertidumbre y ofrece la lista actual de servidores antes de otro intento. Cancelar una solicitud pendiente del navegador no deshace una membresía ya confirmada.

## Por qué

Persistir el bearer para que sobreviva a una recarga retendría un secreto compartible más allá de esta visita. Canjear automáticamente al cargar la página cambiaría la membresía con solo abrir un link. Las verificaciones de ban o de validez del lado del cliente duplicarían la política de Servers y podrían revelar información protegida. Esta ruta no agrega ninguna dependencia, esquema, configuración ni contrato de Gateway.

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro; la decisión
de arriba no cambia._ Las opciones **registradas** ya están rechazadas en este ADR o en un documento
enlazado. Las opciones **comparables** quedan descartadas por las restricciones citadas; el repositorio
no registra que se hayan evaluado cuando se tomó la decisión.

- **Registrada — persistir el bearer para que sobreviva a una recarga.** Retendría un
  secreto compartible más allá de esta visita; la persona puede volver a abrir el link original.
- **Registrada — canjear automáticamente cuando carga la página.** Cambiaría la
  membresía con solo abrir un link; se requieren una sesión de login y una confirmación
  explícita.
- **Registrada — verificaciones de ban o de validez en el cliente.** Duplicarían la política
  de Servers y podrían revelar información protegida; Servers responde a una invitación
  inutilizable y a un ban con el mismo `404`.
- **Comparable — llevar el bearer en el path o la query del link de entrada, o en
  la URL de canje.** El link usa el fragmento y el canje envía el bearer
  en el cuerpo de la solicitud. El [ADR 0003](0003-password-recovery-links-es.md) registra, para la
  prueba de recuperación, que un valor en el path o la query se incluye en la solicitud HTTP inicial.

## Consecuencias

- Abrir un link de invitación nunca une por sí solo: se requieren una sesión de login y una confirmación explícita en esa pestaña.
- Una recarga o un nuevo login pierde el bearer pendiente, así que la persona tiene que volver a abrir el link original; ese es el costo de no persistirlo.
- Web no puede distinguir un ban de una invitación inutilizable y muestra un único mensaje seguro de no disponibilidad.
- Después de un timeout o de una respuesta perdida, la unión puede estar ya confirmada. Web informa la incertidumbre y ofrece la lista actual de servidores; cancelar una solicitud pendiente del navegador no deshace la membresía.
- El cliente no almacena ni infiere la membresía localmente; el servidor abierto muestra los datos actuales de Servers.
- No se agrega ninguna dependencia, esquema, configuración ni contrato de Gateway.
