> Traducción al español de [`0003-password-recovery-links.md`](0003-password-recovery-links.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0003: Links de recuperación en Web y Mobile

## Contexto

La recuperación de contraseña envía por email una prueba de un solo uso (`reset_id` y `token`) que tiene que abrir un
formulario de restablecimiento en Web y, cuando la app está instalada, en Android. La prueba funciona como
una credencial: ponerla en solicitudes HTTP, URLs copiadas, el historial del navegador o
almacenamiento persistente amplía su exposición. Un único link de email tiene que servir a ambos clientes
sin cambiar el contrato de Notifications, y Users decide si el link es
válido. Abrir la app de Android desde un link depende de un esquema personalizado que otra
app instalada también podría registrar.

## Decisión

El email lleva `reset_id` y `token` en el fragmento (`#`) de un link de Web.
Web abre `/password-recovery`, conserva ambos valores en memoria y quita el
fragmento visible. La persona puede terminar ahí o elegir **Abrir en la app de
Android**; ese link le pasa la prueba a `discordia://reset-password#...`.
Mobile también conserva la prueba en memoria, limpia la URL inicial retenida por Expo
y quita el fragmento de su ruta. El restablecimiento envía la prueba y la nueva
contraseña a Gateway por POST. Users decide si el link es válido.

Un restablecimiento exitoso vuelve al login normal: cambiar la contraseña no
crea una sesión.

## Fundamentos y consecuencias

Poner el token en el path o en la query (`?`) lo incluiría en la solicitud HTTP
inicial. Con `#`, el navegador no lo envía al cargar la página.
Quitarlo enseguida reduce la exposición por URLs copiadas y por el historial del navegador.
El almacenamiento persistente extendería la vida útil de una prueba de un solo uso. Sin
limpiar la URL inicial en Mobile, reemplazar la ruta podría volver a leerla y
repetir la navegación.

Un único link de email sirve a ambos clientes sin cambiar el contrato de Notifications.
El traspaso a Mobile depende de que Android tenga la app instalada y reconozca
su esquema, así que hay que verificarlo en un dispositivo. Si la app no está, el formulario de Web
sigue disponible. Otra app puede registrar el esquema personalizado e interceptar el
token. Por eso el esquema personalizado se limita al desarrollo local. La distribución
pública requiere un Android App Link verificado para el dominio de Web y la
configuración de firma de la app publicada. Users verifica que el token sea válido
y de un solo uso, pero no puede protegerlo si otra app lo roba primero.

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro; la decisión
de arriba no cambia._ Las opciones de abajo se toman de este ADR o de un documento enlazado; esta
sección solo las reúne.

- **Registrada — la prueba en el path o la query del link.** Se incluiría en
  la solicitud HTTP inicial; un fragmento no se envía cuando carga la página.
- **Registrada — almacenamiento persistente de la prueba.** Extendería la vida útil de una
  prueba de un solo uso, así que ambos clientes la conservan solo en memoria.
- **Registrada — dejar la URL inicial de Expo como está en Mobile.** Reemplazar la ruta
  podría volver a leerla y repetir la navegación.
- **Registrada — un segundo link de email para Mobile.** Un único link de Web sirve a ambos clientes, así que
  el contrato de Notifications no cambia.
- **Postergada, no descartada — un Android App Link verificado.** El texto de arriba limita el
  esquema personalizado al desarrollo local, porque otra app puede registrarlo, e indica
  que la distribución pública requiere un App Link para el dominio de Web y la configuración
  de firma de la app publicada. Este registro no lo adopta.
