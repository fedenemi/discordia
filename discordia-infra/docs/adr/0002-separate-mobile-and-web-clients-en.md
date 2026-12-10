> English translation of [`0002-separate-mobile-and-web-clients.md`](0002-separate-mobile-and-web-clients.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0002: Separate mobile and web clients

- Status: Accepted; the repository layout was amended. See
  [Amendment (2026-12-04)](#amendment-2026-12-04).

## Context

Mobile and web have different navigation, platform APIs, build outputs, and
deployment lifecycles. Both are required deliverables; desktop is optional.

## Decision

Keep `discordia-mobile` and `discordia-web` as separate repositories. Mobile
uses Expo and React Native; web uses React and Vite. Backoffice remains separate.

## Alternatives

A single Expo and React Native Web application was rejected because it couples
both deliverables. Electron was rejected because desktop is not a priority.

## Consequences

The clients can share API contracts and design decisions, but they are built,
tested, and deployed independently. Mobile runs outside Docker Compose.

## Amendment (2026-12-04)

This note was written after the change it describes. The text above is kept as the
original record.

What changed: the two clients no longer live in the `discordia-mobile` and
`discordia-web` repositories. They are workspaces of one repository, `discordia-app`:
`apps/web` (React and Vite), `apps/mobile` (Expo and React Native) and a shared
TypeScript package, `packages/shared`. The record of that move is
[`discordia-app/docs/migration-history.md`](../../../discordia-app/docs/migration-history.md),
which names the source repositories and revisions; its first commits are dated
2026-09-16. No repository record states why the repositories were merged, so no
reason is given here.

What still holds: web and mobile remain two applications with separate entry points,
dependencies and build commands (`build:web`, `build:mobile`); neither is built with
React Native Web or Electron. Backoffice remains its own repository,
`discordia-backoffice`. Mobile still runs outside Docker Compose, while Compose builds
the web image from `../discordia-app`.

What no longer holds: the clients are not tested independently. One workflow in
`discordia-app` validates every workspace together, and both applications import
`packages/shared`, so a change there affects both.
