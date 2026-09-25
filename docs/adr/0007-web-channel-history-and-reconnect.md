# ADR 0007: Historial y reconexión de mensajes en Web

## Decisión

Web carga el historial persistido mediante el adapter de lectura y recibe los mensajes nuevos por la conexión en vivo. Abre la suscripción antes de pedir la primera página: así, lo que llega durante la lectura se fusiona con el historial sin dejar un intervalo sin cubrir.

La paginación pide secuencias **anteriores** a la más antigua de la página. Al reconectar, Web pide secuencias **posteriores** a la última secuencia contigua conocida. Fusiona historial, reproducción y eventos en vivo por identidad y secuencia del canal. Si falla la primera página, no establece un cursor de recuperación y ofrece reintentar la lectura.

## Motivo y consecuencias

Usar solo el último evento recibido podría saltar un mensaje si los eventos llegan fuera de orden. Cargar historial antes de suscribirse también dejaría una ventana entre la respuesta HTTP y la conexión en vivo. Los cursores separados hacen explícitas ambas direcciones de lectura.

La UI y sus pruebas usan una fixture. La conexión real del navegador sigue pendiente del transporte de credenciales aprobado en DIS-199. Además, el protocolo actual confirma que abrió el WebSocket, pero no confirma que terminó la suscripción al canal: el adapter real necesitará esa señal para respetar el orden decidido aquí. Estas pruebas no demuestran autorización, persistencia ni entrega entre instancias.
