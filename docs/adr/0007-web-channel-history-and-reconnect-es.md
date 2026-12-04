> Traducción al español de [`0007-web-channel-history-and-reconnect.md`](0007-web-channel-history-and-reconnect.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0007: Historial de canales y reconexión en Web

## Contexto

Una vista de canal en Web combina el historial persistido, leído por HTTP, con los mensajes nuevos
entregados por una conexión en vivo. Las dos fuentes pueden superponerse o dejar un hueco
entre ellas, los eventos pueden llegar desordenados, y la conexión puede caerse y
reconectarse. Paginar el historial más antiguo y ponerse al día después de una reconexión leen en direcciones
opuestas respecto de los mensajes ya mostrados. Los mensajes también pueden editarse o eliminarse
mientras la vista está desconectada.

## Decisión

Web carga el historial persistido a través del adaptador de lectura y recibe los mensajes nuevos
a través de la conexión en vivo. Abre la suscripción antes de pedir la
primera página, así que los mensajes que llegan durante esa lectura se combinan con el historial sin
dejar un hueco.

La paginación pide las secuencias **anteriores** a la más antigua de la página. Al
reconectar, Web pide las secuencias **posteriores** a la última secuencia contigua conocida.
Combina el historial, el replay y los eventos en vivo por identidad de mensaje y secuencia
del canal. Si la primera página falla, no establece un cursor de recuperación y
ofrece reintentar la lectura.

## Motivo y consecuencias

Usar solo el último evento recibido podría saltear un mensaje cuando los eventos llegan
desordenados. Cargar el historial antes de suscribirse también dejaría un hueco entre la
respuesta HTTP y la conexión en vivo. Los cursores separados hacen explícitas ambas
direcciones de lectura.

Web usa por defecto el adaptador real del navegador. Los tests pueden inyectar explícitamente un fixture.
El handshake de navegador de Gateway lleva el access token de corta duración en la
lista de subprotocolos aprobados. El adaptador de socket compartido distingue `connected`
(readiness del socket) de `subscribed` (admisión al canal y replay completos),
y resuelve la conexión solo después de lo segundo. Por eso el hook de historial
no puede iniciar su primera lectura HTTP mientras la admisión al canal está pendiente. La autorización,
la persistencia y la entrega todavía requieren verificación integrada en ejecución.

## Recuperación de mutaciones

Las ediciones de mensajes conservan su secuencia de creación original. Después de cada nueva
admisión al canal, Shared refresca el historial HTTP hasta el mensaje representado más antiguo,
incluidas las páginas cargadas antes de la desconexión. Los resultados se combinan por ID de mensaje y
revisión más alta, conservando los eventos en vivo más nuevos. La cancelación y la readiness del refresco
están atadas a la conexión actual; un fallo no puede desbloquear una edición incierta.
Los tombstones de eliminación recibidos quedan en el seguimiento interno del cursor sin renderizar
el contenido eliminado. Ver la [guía de edición de mensajes](../message-editing.md).

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro; la decisión
de arriba no cambia._ Las opciones de abajo se toman de este ADR o de un documento enlazado; esta
sección solo las reúne.

- **Registrada — usar el último evento recibido como cursor de reconexión.** Podría saltear un
  mensaje cuando los eventos llegan desordenados; Web pide las secuencias posteriores a la última
  contigua.
- **Registrada — cargar el historial antes de suscribirse.** Dejaría un hueco entre la
  respuesta HTTP y la conexión en vivo.
- **Registrada — un solo cursor para ambas direcciones.** Los cursores separados "anterior a la más antigua" y
  "posterior a la última contigua" hacen explícitas ambas direcciones de lectura.
- **Registrada — iniciar la primera lectura del historial en `connected`.** Ese evento informa
  solo la readiness del socket. El adaptador compartido resuelve después de `subscribed`, así que la lectura
  no puede empezar mientras la admisión al canal está pendiente.
- **Registrada — establecer un cursor de recuperación cuando falla la primera página.** Sin esa
  página no hay nada contiguo desde donde retomar; Web ofrece reintentar la lectura.
