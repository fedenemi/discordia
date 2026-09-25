# ADR 0003: Uso del enlace de recuperación en Web y Mobile

## Decisión

El email lleva `reset_id` y `token` en el fragmento (`#`) de un enlace Web.
Web abre `/password-recovery`, guarda ambos valores en memoria y borra el fragmento
visible. La persona puede terminar allí o elegir «Abrir en la app de Android»;
ese enlace pasa la prueba a `discordia://reset-password#...`. Mobile también la
guarda en memoria, borra el enlace inicial que Expo conserva y limpia su ruta.
El reset envía la prueba por POST a Gateway junto con la contraseña nueva. Users
decide si el enlace sirve.

Un reset exitoso vuelve al login normal: cambiar la contraseña no crea una sesión.

## Por qué y qué implica

Poner el token en la ruta o en la consulta (`?`) lo incluiría en la petición HTTP
inicial. Con `#`, el navegador no lo envía al servir la página. Quitarlo enseguida
reduce su exposición al copiar la URL o volver por el historial. Guardarlo en
almacenamiento persistente prolongaría la vida de una prueba de un solo uso. Sin
borrar el enlace inicial en Mobile, reemplazar la ruta podría volver a leerlo y
repetir la navegación.

Un solo enlace de email sirve a ambos clientes sin cambiar el contrato de
Notifications. El salto a Mobile depende de que Android tenga instalada la app
y reconozca su esquema; debe comprobarse en un dispositivo. Si no la tiene, el
formulario Web sigue disponible. Un esquema personalizado puede ser registrado
por otra app e interceptar el token. Por eso esta entrega por esquema queda limitada
al entorno de prueba; un despliegue real necesitará un enlace Android verificado
con el dominio de Web. Users valida que el token sea correcto y de un solo uso,
pero no puede protegerlo si otra app lo roba antes.
