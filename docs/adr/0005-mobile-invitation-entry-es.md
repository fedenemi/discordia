> Traducción al español de [`0005-mobile-invitation-entry.md`](0005-mobile-invitation-entry.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# Entrada por invitación en Mobile

Estado: aceptada para DIS-129.

## Contexto

Servers emite un único link de invitación HTTPS que abre la página de entrada de Web, pero los usuarios de Android tendrían que poder canjear una invitación en la app. Abrir la app desde un link necesita o bien el esquema `discordia` que Android ya tiene registrado, o bien Android App Links verificados, que requieren configuración de dominio. En Mobile, el bearer tiene que sobrevivir a un login o registro en el mismo proceso sin escribirse en almacenamiento ni enviarse a Gateway como URL. Igual que en Web, Servers da el mismo `404` para una invitación inutilizable y para un ban, y una respuesta perdida puede ocultar una unión ya confirmada.

## Decisión

Servers sigue emitiendo un único link HTTPS de entrada para Web. Esa página ofrece un traspaso explícito a Android mediante `discordia://invite#token=…`. Android ya tiene registrado el esquema `discordia`; esto evita agregar Android App Links verificados y configuración de dominio para este issue. El navegador no lanza la app automáticamente.

Expo Router recibe el fragmento nativo, copia el bearer a la memoria del proceso, limpia la URL inicial cacheada y reemplaza la ruta visible. El bearer sobrevive a un login o registro en el mismo proceso y después queda asociado a ese login de Users. El logout, un login distinto, la cancelación, el éxito o el reinicio del proceso lo descartan. Nunca se guarda en SecureStore ni se envía como URL a Gateway.

Mobile reutiliza el adaptador compartido de canje de DIS-128. Pide confirmación, envía el bearer en el cuerpo de la solicitud protegida y abre el servidor devuelto tanto con `200` como con `201`. Las pantallas existentes de detalle y de lista recargan los datos de Servers. Una invitación no disponible y un ban comparten el `404` seguro de Servers; una respuesta perdida se informa como incierta porque la membresía puede estar ya confirmada.

Todavía se requieren la aceptación del link en un Android físico y una ejecución con Gateway en vivo antes de afirmar la entrega integrada en el dispositivo. No se introduce ninguna dependencia, esquema ni configuración nuevos.

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro; la decisión
de arriba no cambia._ Las opciones **registradas** ya están rechazadas en este ADR o en un documento
enlazado. Las opciones **comparables** quedan descartadas por las restricciones citadas; el repositorio
no registra que se hayan evaluado cuando se tomó la decisión.

- **Registrada — Android App Links verificados con configuración de dominio.** La decisión
  evita agregarlos para este issue porque Android ya tiene registrado el esquema
  `discordia`. El [ADR 0003](0003-password-recovery-links-es.md) registra el límite de esa
  elección: otra app puede registrar un esquema personalizado, y la distribución pública requiere
  un App Link.
- **Registrada — guardar el bearer en SecureStore.** Se queda en la memoria del proceso y se
  descarta con el logout, un login distinto, la cancelación, el éxito o el reinicio.
  El [ADR 0004](0004-web-invitation-entry-es.md) registra que persistirlo retendría un
  secreto compartible más allá de la visita.
- **Registrada — lanzar la app automáticamente desde el navegador.** El traspaso es
  explícito: la página de entrada pasa el bearer solo después de que la persona elige abrir
  la app (ADR 0004).
- **Comparable — un segundo link nativo emitido por Servers.** Servers sigue emitiendo un único
  link HTTPS de entrada para Web, y esta decisión no introduce ninguna dependencia, esquema
  ni configuración nuevos.
- **Comparable — un cliente de canje específico de Mobile.** Mobile reutiliza el adaptador
  compartido de canje de DIS-128, así que ambos clientes envían el bearer de la misma forma y tratan
  igual `200`, `201`, el `404` compartido y una respuesta perdida.

## Consecuencias

- El canje en Android depende del traspaso explícito desde la página de entrada de Web; el navegador nunca lanza la app por sí solo.
- El bearer pendiente vive solo en la memoria del proceso: el logout, un login distinto, la cancelación, el éxito o un reinicio del proceso lo descartan.
- Usar el esquema personalizado existente evita la configuración de dominio de App Link, con el límite que registra el ADR 0003: otra app puede registrar el mismo esquema.
- Web y Mobile comparten un único adaptador de canje, así que ambos tratan de la misma forma `200`, `201`, el `404` compartido y una respuesta perdida.
- Todavía se requieren la aceptación del link en un Android físico y una ejecución con Gateway en vivo antes de afirmar la entrega integrada en el dispositivo. No se agrega ninguna dependencia, esquema ni configuración.
