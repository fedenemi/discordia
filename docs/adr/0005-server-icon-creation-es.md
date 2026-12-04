> Traducción al español de [`0005-server-icon-creation.md`](0005-server-icon-creation.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# Íconos de servidor opcionales durante la creación

Estado: aceptada. Servers es dueño de la validación del ícono, la elección del almacenamiento y la
referencia persistida al ícono del servidor.

La edición de las imágenes de un servidor existente se especifica por separado en el
[contrato de medios de la configuración del servidor v1](../contracts/server-settings-media-v1.md).
Ese contrato aprobado define futuros campos de banner/revisión y el comportamiento atómico
de mantener/reemplazar/quitar; no cambia el flujo de creación implementado
ni significa que las implementaciones de configuración que dependen de él estén disponibles.

## Contexto

La creación de servidores ya escribe un `icon_url` que puede ser null junto con el bootstrap del servidor.
Web y Android necesitan enviar un archivo opcional preservando la creación sin ícono
y la API JSON existente. Gateway ya rutea el endpoint de creación y
aporta la identidad autenticada; los clientes tienen que seguir usando ese límite.

La transacción de bootstrap crea juntos el servidor, la membresía del owner, el rol predeterminado,
los canales predeterminados y el evento de outbox de membresía. El almacenamiento de imágenes es un
efecto secundario externo y no puede sumarse a esa transacción de PostgreSQL. El flujo tiene que
rechazar las entradas inválidas y resolver un resultado idempotente previo antes de crear un
objeto nuevo, evitando a la vez un servidor creado a medias si el almacenamiento no está disponible.

## Decisión

Mantener un único endpoint `POST /api/v1/servers`. Seguir aceptando el contrato JSON
existente sin cambios. Cuando un cliente seleccionó un archivo, aceptar
`multipart/form-data` con `name`, `request_id` e `icon` opcional;
el formulario multipart no acepta un `icon_url` provisto por el cliente. OpenAPI
describe ambas formas. La creación sigue devolviendo 201 y una repetición idempotente
devuelve 200 con la URL del ícono almacenado.

Servers valida los bytes JPEG, PNG o WebP subidos contra el tipo MIME
declarado, decodifica la imagen por completo y la limita a 5 MiB y 16 megapíxeles.
Valida el nombre y la imagen antes del almacenamiento. Para un request con ícono, verifica
si existe un resultado para el mismo usuario e ID de request, y después termina la transacción
de lectura antes de la E/S externa. Después de una subida exitosa, el servicio de
comunidad existente crea el bootstrap en una transacción nueva. Un request
simultáneo que pierde la carrera de unicidad nombrada de owner/request hace rollback y lee
el resultado commiteado del ganador; los demás errores de integridad siguen apareciendo como errores.

Servers es dueño de un contrato chico `ServerIconStorage` y de sus adaptadores de proveedores.
Si las credenciales de Cloudinary están completas, se elige Cloudinary; si no, fuera de producción se puede usar
un CDN local completamente configurado. La entrega pública por HTTP fuera de loopback tiene que
coincidir con el host exacto opcional `CDN_ALLOWED_LAN_IPV4` que elige Infra; el opt-in
está vacío por defecto y se rechaza en producción. El DNS privado de subida no cambia.
El proveedor usa objetos únicos de solo
creación, concurrencia acotada por proceso, un timeout de red de dos segundos y ningún
reintento implícito. Las URLs del proveedor se validan antes de persistirlas. Las fallas de subida
producen un error seguro y no inician la creación del servidor. Los requests JSON o
multipart sin ícono no requieren un proveedor.

## Consecuencias

- Se reutilizan la fila de servidor existente y el campo `icon_url` que puede ser null; no hace falta
  ninguna migración ni cambio de rutas en Gateway.
- Los clientes usan multipart solo cuando tienen un archivo, así que los clientes JSON más viejos y
  la creación sin ícono siguen funcionando.
- Servers sigue siendo dueño de la fila de datos y de la validación de imágenes; los módulos de
  almacenamiento de Users no se importan ni se comparten como código de servicio.
- Una falla del proveedor ocurre antes de la transacción de bootstrap y no puede crear
  un servidor. Una subida exitosa seguida de una falla de la base de datos puede dejar un
  objeto sin referencia. El almacenamiento es inmutable, y esta decisión no agrega limpieza de huérfanos
  ni reintentos de subida.
- Los reintentos concurrentes de un mismo par usuario/request devuelven el mismo servidor, mientras que
  los nombres de objeto generados por separado garantizan que las subidas nunca sobrescriban un
  ícono existente. Por lo tanto, una subida concurrente perdedora también puede dejar un objeto
  sin referencia.
- Cuando no hay ningún proveedor configurado, las subidas de íconos devuelven 503, mientras que los requests
  sin ícono siguen creando servidores.

## Alternativas consideradas

- **Endpoint de subida separado:** rechazado porque crearía un objeto
  sin asociar antes de la creación del servidor y requeriría una segunda operación pública y
  reglas de vida útil/limpieza. Un único request multipart mantiene la selección y la persistencia
  bajo el ID de request de creación existente.
- **Reemplazar el contrato JSON:** rechazado porque los clientes existentes ya lo usan
  y la creación sin ícono no necesita manejar archivos.
- **Guardar credenciales del proveedor o bytes del archivo en metadatos del cliente:** rechazado
  porque las credenciales de almacenamiento son solo del servidor y Servers es dueño de la
  referencia persistida.
