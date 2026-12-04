> Traducción al español de [`0002-separate-mobile-and-web-clients.md`](0002-separate-mobile-and-web-clients.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0002: Separar los clientes mobile y web

- Estado: aceptada; la estructura de repositorios fue enmendada. Ver
  [Enmienda (2026-12-04)](#enmienda-2026-12-04).

## Contexto

Mobile y web tienen distinta navegación, APIs de plataforma, artefactos de build y
ciclos de vida de deploy. Ambos son entregables obligatorios; desktop es opcional.

## Decisión

Mantener `discordia-mobile` y `discordia-web` como repositorios separados. Mobile
usa Expo y React Native; web usa React y Vite. Backoffice sigue siendo independiente.

## Alternativas

Se rechazó una única aplicación Expo y React Native Web porque acopla
ambos entregables. Se rechazó Electron porque desktop no es una prioridad.

## Consecuencias

Los clientes pueden compartir contratos de API y decisiones de diseño, pero se buildean,
testean y deployan de forma independiente. Mobile corre fuera de Docker Compose.

## Enmienda (2026-12-04)

Esta nota se escribió después del cambio que describe. El texto de arriba se conserva como el
registro original.

Qué cambió: los dos clientes ya no viven en los repositorios `discordia-mobile` y
`discordia-web`. Son workspaces de un único repositorio, `discordia-app`:
`apps/web` (React y Vite), `apps/mobile` (Expo y React Native) y un paquete
TypeScript compartido, `packages/shared`. El registro de esa mudanza es
[`discordia-app/docs/migration-history.md`](../../../discordia-app/docs/migration-history.md),
que nombra los repositorios y las revisiones de origen; sus primeros commits tienen fecha
2026-09-16. Ningún registro del repositorio indica por qué se fusionaron los repositorios, así que
acá no se da ningún motivo.

Qué sigue vigente: web y mobile siguen siendo dos aplicaciones con puntos de entrada,
dependencias y comandos de build separados (`build:web`, `build:mobile`); ninguna se buildea con
React Native Web ni con Electron. Backoffice sigue siendo su propio repositorio,
`discordia-backoffice`. Mobile sigue corriendo fuera de Docker Compose, mientras que Compose buildea
la imagen web desde `../discordia-app`.

Qué ya no está vigente: los clientes no se testean de forma independiente. Un workflow en
`discordia-app` valida todos los workspaces juntos, y ambas aplicaciones importan
`packages/shared`, así que un cambio ahí afecta a las dos.
