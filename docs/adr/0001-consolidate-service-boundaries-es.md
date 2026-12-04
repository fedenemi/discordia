> Traducción al español de [`0001-consolidate-service-boundaries.md`](0001-consolidate-service-boundaries.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0001: Usar cuatro servicios de negocio

## Contexto

Users y Profiles se comunicarían constantemente. Messaging y Voice además
duplicarían conexiones en tiempo real, presencia y verificaciones de acceso a canales.

## Decisión

Usar Users, Servers, Communications y Notifications. Users incluye los perfiles;
Communications incluye la mensajería y la señalización de voz. Datadog reemplaza a un
servicio de Analytics, y Monetization queda fuera del alcance acordado.

## Alternativas

Se rechazó mantener cada capacidad como un servicio porque agrega bases de datos,
deploys y modos de falla sin una necesidad actual de escalado ni de ownership.

## Consecuencias

El gateway tiene cuatro upstreams de negocio. Users es dueño de una base de datos PostgreSQL y
Communications es dueño de una base de datos MongoDB. El proyecto sigue usando Python, Kotlin,
SQL y NoSQL, como se exige.
