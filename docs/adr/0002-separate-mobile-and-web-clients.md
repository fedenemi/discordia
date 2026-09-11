# ADR 0002: Separate mobile and web clients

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
