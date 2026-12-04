> Traducción al español de [`0003-local-users-signing-key-handoff.md`](0003-local-users-signing-key-handoff.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0003: Entregar la clave de firma local de Users sin debilitarla

- Estado: aceptada
- Fecha: 2026-09-14
- Issues: DIS-146, descubierto al verificar DIS-99

## Contexto

La imagen de Users corre correctamente como el usuario no root `app` (UID/GID 999), y la
clave privada RSA local se genera correctamente con modo `0600`. Los secrets locales
respaldados por archivo de Docker Compose se implementan como bind mounts. Esta implementación de Compose
ignora explícitamente los campos `uid`, `gid` y `mode` del secret, y presenta el archivo como propiedad de root
dentro del contenedor. Por eso Users no puede leer la clave y falla de forma cerrada durante el
arranque, aunque ambas propiedades, por separado, son seguras.

Cambiar la clave del host a `0644` haría que la aplicación arranque, pero expondría innecesariamente
su capacidad de firma a todos los usuarios locales del host. Correr Users como root
descartaría el límite de mínimo privilegio de la imagen.

## Decisión

Solo para el entorno local de Compose, iniciar el contenedor de Users como root a través de
`scripts/support/run-users-with-private-key.sh`. El wrapper:

1. copia el secret de Compose de solo lectura a `/run/discordia/users-auth-private-key.pem`;
2. se lo asigna a `app:app` con modo `0400`;
3. define `HOME`, `USER` y `LOGNAME` con los valores normales del usuario de la app; y
4. se reemplaza a sí mismo por Uvicorn mediante `setpriv` como `app` UID/GID 999, con solo
   los grupos suplementarios de ese usuario.

El comando del servicio es explícito en Compose para que el wrapper siempre tenga un programa
para ejecutar. Gateway, por separado, monta solo la clave pública.

## Alternativas rechazadas

- **Sintaxis larga de secrets de Compose:** se probó y se rechazó porque las fuentes de archivos locales
  emiten una advertencia de que los campos de ownership/modo se ignoran.
- **Hacer que la clave privada del host sea legible por todos:** simple, pero debilita la clave en reposo.
- **Correr la API como root:** otorga privilegios permanentes para una operación de archivo única.
- **Cambiar la imagen de producción alrededor de una limitación local de Compose:** amplía el
  contrato de runtime más allá de este problema de infraestructura exclusivo de desarrollo.
- **Persistir una copia de la clave en un volumen con nombre:** crea innecesariamente otra copia
  durable y una responsabilidad de limpieza/rotación.

## Consecuencias

- La configuración del contenedor arranca temporalmente como root, así que el wrapper es un
  archivo sensible para la seguridad, montado como solo lectura, y su comportamiento tiene tests de contrato.
- Se verifica, en el camino de integración de sesiones, que el proceso de Users de larga duración y la clave privada de runtime
  tengan UID/GID 999 y modo `0400`.
- Definir el entorno del usuario de la app importa: dejar `HOME=/root` hizo que el sondeo opcional
  de clave de cliente de asyncpg fallara con `PermissionError`, lo que la readiness expuso
  como 503 durante la implementación.
- La entrega de secrets en producción sigue siendo una decisión específica del deploy y no debe
  copiar este workaround local sin reevaluar el soporte nativo de la plataforma para el ownership
  de secrets.
