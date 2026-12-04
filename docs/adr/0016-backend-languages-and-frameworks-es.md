> Traducción al español de [`0016-backend-languages-and-frameworks.md`](0016-backend-languages-and-frameworks.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0016: Lenguajes y frameworks de backend

- Estado: aceptada
- Fecha: 2026-12-04
- Registrada a posteriori: el stack de abajo se eligió cuando se crearon los repositorios,
  en septiembre de 2026. Este registro documenta la elección tal como la implementa el código fuente
  y los motivos que respaldan los repositorios. No describe una
  discusión mantenida en ese momento.

## Contexto

La materia deja el lenguaje de backend a cada grupo y sugiere Python, Node.js o
Go, los lenguajes en los que el equipo docente puede ayudar más. Exige al menos dos
microservicios escritos en lenguajes distintos, un API Gateway como único punto de
entrada, y una justificación de cada elección tecnológica en la documentación
técnica.

Otros registros ya cubren parte del stack:
el [ADR 0001](0001-consolidate-service-boundaries-es.md) fija los cuatro servicios de negocio,
el [ADR 0002](0002-separate-mobile-and-web-clients-es.md) las tecnologías de los clientes,
el [ADR 0012](0012-database-technology-per-service-es.md) la base de datos de cada servicio, y
el [ADR 0001](../../../discordia-gateway/docs/adr/0001-db-less-kong-es.md) de Gateway cómo corre
Kong. Ninguno de ellos indica qué lenguaje y framework usa cada backend ni por qué.
Este registro sí lo hace.

## Decisión

| Componente | Lenguaje y runtime | Framework y bibliotecas principales | Herramientas |
| --- | --- | --- | --- |
| Users, Servers, Communications | Python 3.13 (imagen `python:3.13.15-slim-bookworm`) | FastAPI con Pydantic 2; SQLAlchemy con asyncpg y Alembic (Users, Servers); PyMongo asincrónico (Communications); aio-pika para RabbitMQ | uv, pytest, Ruff |
| Notifications | Kotlin 2.3 sobre Java 25 (imagen Eclipse Temurin) | Spring Boot 4.1: Web MVC sobre virtual threads, Data JPA, Flyway, AMQP, Mail, Actuator | Gradle, JUnit 5 con Testcontainers, ktfmt |
| Gateway | Kong 3.9 (imagen `kong:3.9.3`), Lua | Configuración declarativa DB-less y el plugin personalizado `discordia-session-auth` | Specs unitarios de Lua en `tests/unit`, que corren dentro de la imagen de Kong |

Las versiones son las que fija cada repositorio en `main` al 2026-12-04
(`pyproject.toml`, `build.gradle.kts` y los Dockerfiles).

### Por qué Python y FastAPI para tres servicios

- **Soporte de la materia.** Python es uno de los lenguajes sugeridos.
- **Un único runtime asincrónico para toda la I/O.** Estos servicios mayormente esperan a PostgreSQL,
  MongoDB, RabbitMQ y conexiones WebSocket abiertas. FastAPI, asyncpg, PyMongo
  asincrónico y aio-pika corren todos sobre un único event loop de asyncio. Communications sirve el
  WebSocket en tiempo real desde el mismo proceso que consume los eventos del broker.
- **Contratos a partir del código.** FastAPI arma el documento OpenAPI y la validación de solicitudes
  a partir de los mismos modelos de Pydantic, así que el contrato documentado no puede desviarse de lo que
  acepta el servicio. Cada README indica la URL de `/docs`, y varios tests hacen aserciones sobre
  `app.openapi()`.
- **Una única cadena de herramientas en tres repositorios.** Los tres servicios comparten la imagen base,
  el gestor de dependencias, el runner de tests, el linter y la instrumentación de OpenTelemetry, así que
  la estructura y los controles se ven iguales en cada uno.

### Por qué Kotlin y Spring Boot para Notifications

- **El segundo lenguaje que exige la materia.** El ADR 0001 registra que el proyecto
  usa Python y Kotlin para cumplir esa regla.
- **Su carga de trabajo coincide con los starters de Spring.** Notifications es mayormente trabajo
  en segundo plano: listeners de RabbitMQ, workers programados de outbox y de limpieza, entrega SMTP y
  push, y migraciones de Flyway. Spring Boot provee cada uno de ellos como un starter
  mantenido, configurado en un único `application.yaml`, sin código de pegamento propio.
- **Código bloqueante simple.** Los virtual threads permiten que los listeners y los handlers HTTP usen llamadas
  JDBC y HTTP bloqueantes comunes sin un modelo de programación asincrónico.
- **Kotlin en lugar de Java.** Corre sobre la misma JVM y el mismo soporte de Spring, con null-safety
  en el sistema de tipos y menos boilerplate para las muchas data classes de contratos.

### Por qué Kong para el gateway

La materia exige un gateway que maneje el ruteo, la validación del token de sesión y el rate
limiting. Kong provee el ruteo y el rate limiting como configuración. El proyecto agrega
solo la verificación de sesión, como un plugin de Lua
([ADR 0002 de Gateway](../../../discordia-gateway/docs/adr/0002-session-enforcement-es.md)).
El ADR 0001 de Gateway registra por qué no se eligieron NGINX ni un gateway propio.

## Alternativas descartadas

Esta sección se agregó el 2026-12-04, después de la decisión. Enumera las opciones técnicamente
comparables y por qué se prefiere la decisión de arriba bajo restricciones que los
repositorios documentan.

- **Un único lenguaje para todos los servicios.** Violaría el requisito de dos lenguajes
  de la materia.
- **Node.js o Go para los servicios Python.** Ambos los sugiere la materia y
  funcionarían. Ninguno ofrece una combinación como la de FastAPI, que usa los mismos modelos
  para la validación y para OpenAPI, y SQLAlchemy con Alembic para las migraciones. Usar
  TypeScript, el lenguaje de los clientes, no habría eliminado el segundo lenguaje
  de backend.
- **Django o Flask en lugar de FastAPI.** Flask no tiene validación integrada, generación de
  OpenAPI ni soporte async nativo. El ORM y el stack de solicitudes de Django son
  primero sincrónicos, y un servicio que es solo API no usa su admin ni sus templates.
- **Spring WebFlux u otro framework de la JVM para Notifications.** WebFlux impondría
  un estilo reactivo a un código que los virtual threads ya permiten mantener bloqueante y simple.
  Un framework más chico necesitaría cableado escrito a mano para AMQP, JPA, Flyway, mail y
  health checks.
- **Un gateway propio en uno de los lenguajes de los servicios.** Agregaría
  código de ruteo y de rate limiting sensible para la seguridad que el equipo tendría que mantener, como
  indica el ADR 0001 de Gateway.

## Consecuencias

- El proyecto mantiene dos cadenas de herramientas de backend (uv, pytest y Ruff; Gradle,
  JUnit y ktfmt), cada una con su propio job de CI y su propio build de Docker.
- Los contratos compartidos deben ser neutrales respecto del lenguaje: los eventos y los payloads en vivo son documentos
  JSON versionados en `docs/contracts/` y fixtures que ambos lenguajes parsean.
- OpenAPI se genera en runtime con dos herramientas distintas, con paths distintos:
  `/docs` en los servicios FastAPI y `/swagger-ui/index.html` en Notifications.
- Los servicios Python dependen de asyncio para la concurrencia, así que un trabajo bloqueante o intensivo en CPU
  en un handler de solicitudes trabaría todo el proceso. Sus cargas de trabajo están
  limitadas por la I/O.
- Los cambios en la verificación de sesión del gateway requieren Lua y la API de plugins de Kong, un tercer
  lenguaje que solo usa el repositorio de Gateway.
