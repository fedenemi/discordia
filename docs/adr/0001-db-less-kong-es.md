> Traducción al español de [`0001-db-less-kong.md`](0001-db-less-kong.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0001: Ejecutar Kong sin base de datos

## Contexto

Discordia necesita un único punto de entrada para enrutamiento, autenticación y rate limiting.
La configuración del gateway debe ser reproducible y no debe agregar otra
base de datos PostgreSQL para operar.

## Decisión

Ejecutar Kong en modo DB-less y mantener su configuración en `config/kong.yaml`.
Deshabilitar la Admin API y usar la política de rate limit `local` de Kong para la única
instancia del gateway. Los contadores quedan en memoria sin un almacén externo de contadores.

## Alternativas

Kong respaldado por una base de datos agrega un plano de control mutable que el proyecto no
necesita. NGINX o un gateway propio requerirían más trabajo sensible en seguridad por parte
del equipo.

## Consecuencias

Los cambios del gateway pasan por Git y por el deploy. La administración en runtime no está
disponible, y la política de autenticación sigue necesitando su propia decisión una vez que se defina el
contrato JWT. Los contadores de rate limit se reinician al reiniciar y no se comparten
entre réplicas del gateway; escalar horizontalmente requiere una nueva decisión de coordinación
de contadores. Los límites de login y de recuperación por IP y por cuenta siguen siendo trabajo aparte
del contrato de autenticación.
