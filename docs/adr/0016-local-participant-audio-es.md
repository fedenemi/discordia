> Traducción al español de [`0016-local-participant-audio.md`](0016-local-participant-audio.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0016: El silencio local pertenece al intento de voz receptor

> **Nota de estado (2026-12-04): no implementado en los clientes actuales.** La
> funcionalidad se agregó en DIS-209 (commit `d0c06872`) y su código se quitó cuando
> se reconstruyeron ambas UIs en DIS-395 (commit `1b433364`). A esta fecha ningún archivo
> fuente bajo `apps/web/src`, `apps/mobile/src` o `packages/shared/src` contiene
> `setParticipantMuted` ni el control **Silenciar para mí**, así que ninguno de los dos clientes
> ofrece silenciar localmente a un participante. La auditoría de requisitos del 2026-12-03 registra la
> funcionalidad faltante como WP-20. La decisión se conserva como historia y no cambia.

## Contexto

Un participante puede querer dejar de escuchar a otro participante sin cambiar lo que
escucha cualquier otra persona. Las llamadas son peer-to-peer, así que cada participante remoto llega como
sus propias pistas WebRTC recibidas, y la reproducción nativa en Android no tiene un elemento de
audio HTML para silenciar. Los participantes se identifican por IDs temporales de participante, así que
la misma cuenta puede aparecer en varias pestañas.

## Decisión

Web y Android deshabilitan las pistas de audio recibidas del participante seleccionado usando
`enabled`, manteniendo abierta su conexión WebRTC. Las pistas que llegan después del clic
heredan esa elección. Dejar de silenciar habilita esas mismas pistas; no renegocia
ni pide permiso de micrófono. Las pistas de micrófono salientes no se tocan.

La elección se guarda por ID temporal de participante dentro del controlador de voz actual.
Se olvida cuando ese par desaparece o la llamada termina, incluidos el reintento, la navegación
y la limpieza al pasar a segundo plano en Android. Una participación nueva arranca audible. No se guarda
una preferencia de cuenta ni se envía un comando de silencio a través de Gateway.

## Motivo y consecuencias

Silenciar al emisor afectaría a todos; cerrar la conexión con el par requeriría otra
negociación para volver a escucharlo. El control de pistas en el receptor provee la misma regla local
en Web y en Android nativo, cuya reproducción no tiene un elemento de audio HTML.

Esto es control de reproducción, no moderación ni una optimización de ancho de banda: los paquetes
pueden seguir llegando. El estado declarado del micrófono y la sesión de login siguen siendo independientes.
Los callbacks obsoletos de un par no pueden cambiar las pistas de su reemplazo. La UI excluye al
participante actual por ID de participante, así que otra pestaña de la misma cuenta sigue siendo
seleccionable de forma independiente.

No cambia ningún contrato del backend, dependencia, variable de entorno ni migración.
Los tests unitarios cubren el aislamiento, las pistas tardías, dejar de silenciar y la limpieza. Tres
controladores de navegador pasaron el aislamiento y la restauración de audio sintético con WebRTC real.
Android nativo y la escucha entre clientes todavía necesitan aceptación en dispositivos.

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro; la decisión
de arriba no cambia._ Las opciones de abajo se toman de este ADR o de un documento enlazado; esta
sección solo las reúne.

- **Registrada — silenciar al emisor.** Afectaría a todos.
- **Registrada — cerrar la conexión con el par.** Volver a escuchar a ese participante
  requeriría otra negociación.
- **Registrada — controlar mediante un elemento de audio HTML.** La reproducción nativa en Android no tiene
  ninguno; deshabilitar la pista recibida da la misma regla local en ambas plataformas.
- **Registrada — una preferencia de cuenta o un comando de silencio a través de Gateway.** La decisión
  excluye ambas cosas: esto es control local de reproducción, no moderación, y no cambia ningún contrato
  del backend.
- **Registrada — indexar la elección por cuenta.** Se indexa por ID temporal de participante,
  así que otra pestaña de la misma cuenta sigue siendo seleccionable de forma independiente.
