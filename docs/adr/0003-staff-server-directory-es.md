> Traducción al español de [`0003-staff-server-directory.md`](0003-staff-server-directory.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0003: Búsqueda explícita por prefijo y páginas con cursor en vivo

- Estado: aceptada
- Fecha: 2026-10-19

## Contexto

El staff necesita el directorio de servidores de la plataforma. Servers ya es dueño de la consulta
exclusiva para staff, la búsqueda literal por prefijo de nombre, la cantidad actual de miembros y el orden por cursor.
La respuesta provee continuación, no un total ni un snapshot estable entre páginas.

## Decisión

- Consumir `/api/v1/servers/admin` a través del cliente autenticado compartido. Mantener
  la autorización y los conteos en Servers. Validar en runtime los campos de la respuesta que se consumen.
- Enviar la búsqueda explícitamente, con un máximo de 100 caracteres, y solicitar 20 filas
  por vez. Las búsquedas nuevas reinician el historial de cursores; una búsqueda vacía lista todos los servidores.
- Mantener los cursores visitados en la memoria del componente para Previous/Next. Volver a consultar al navegar;
  recargar vuelve a empezar. Nunca inventar un total de páginas ni filtrar solo un subconjunto descargado.
- Ocultar las filas viejas mientras se carga. Abortar las lecturas reemplazadas/desmontadas e ignorar sus
  respuestas tardías para que una búsqueda más lenta no pueda sobrescribir el resultado actual.
- Ofrecer un reinicio explícito en la primera página después de un `422`, conservando el prefijo aplicado.
  Preservar el manejo compartido de la sesión; un `403` no renueva la sesión ni hace logout del usuario.
- Mostrar la cantidad de miembros y las fechas de creación en UTC provistas por el servidor. Son resultados
  de lectura actuales, incluidos los servidores suspendidos, no presencia en línea ni monitoreo en vivo.

## Alternativas y consecuencias

Buscar en cada pulsación de tecla necesitaría una política de tiempos sin mejorar este pequeño
flujo de trabajo del staff. El filtrado del lado del cliente se perdería las páginas no descubiertas. Las páginas
numeradas de acceso aleatorio requerirían un contrato de backend distinto. Conservar las páginas viejas
sugeriría una vista estable que Servers no promete: los servidores nuevos, los renombres o
las eliminaciones pueden cambiar las lecturas siguientes, y un cursor eliminado requiere reiniciar.

No se necesitan cambios de dependencias, migraciones ni del contrato de backend. Las decisiones existentes de auth
siguen en el [ADR 0001](0001-browser-staff-session-es.md); el [contrato](../../../discordia-servers/README.md#administrative-server-listing) de Servers
sigue siendo la autoridad sobre los datos y los permisos.
