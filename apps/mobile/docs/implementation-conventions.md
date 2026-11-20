# Android implementation conventions

Read with the [engineering standards](../../../../discordia-infra/docs/engineering-standards.md);
this page only adds what is specific to this app.

## Where code goes

- Business rules, validation, form and session state, Gateway adapters and
  Spanish error text belong in `packages/shared`.
- A component file owns presentation and wiring. Logic worth testing goes in a
  `*Model.ts` file beside it that imports nothing from React Native
  (`features/servers/navigationModel.ts`, `features/messages/messageModel.ts`,
  `shell/paneMath.ts`).
- Only `platform/` reads Expo config or environment values, or imports a native
  module. A native module must degrade when absent (see
  `platform/voiceVisibility.ts`).
- Styles come from `useTheme()`; no literal that a token names.

## Services

Adapters and option objects are module-level constants in
`platform/services.ts` and are imported directly. Keep them module-level: the
shared providers key their owners on reference identity, and a new object per
render closes the connection the owner holds. There is no in-memory mode.

## Sheets, back and gestures

- Menus, forms and confirmations use `design/Sheet.tsx`. New destructive actions
  ask for confirmation.
- Anything that covers the screen handles Android back.

## Motion

Use the shared spring and duration tokens through `useTheme().motion`. New
animated surfaces read `useReducedMotion()` and settle without animation when it
is on.

## Lifecycle

Use `AppState` (or `platform/useForeground.ts`) for work that should pause in
the background. Do not use it to end voice or calls: the permission dialog
reports inactive. Use `onHostHidden` from `platform/voiceVisibility.ts`, and
before ending anything ask `audioSurvivesHidden(kind, reason)` from
`platform/audioSession.ts`: live audio covered by the foreground audio session
continues in the background. Request that session only while the app is on
screen (Android refuses to start it from a hidden app), which is why it is
tied to the start of a join or a call and not to the moment of hiding.

A native video view shows a stream, not a track. Take its URL from
`platform/videoStreams.ts` and never release a wrapper stream from a component:
the platform drops a wrapper before the track it shows is disposed, and the
opposite order crashes the app.

## Text

Interface text is Spanish (es-AR). Show shared error messages unchanged. Never
show a raw status code, a server payload or a token.

## Tests

- Vitest in Node, `src/**/*.test.ts` only (`vitest.config.mts`). A test must not
  import a React Native runtime module, which is why testable logic lives in
  `*Model.ts` files.
- There are no component tests and no coverage threshold for this app. Shared
  behaviour is covered in `packages/shared` (70% gate).
- A bundle export (`npm run build:mobile`) proves the code compiles. It is not
  on-device validation and must not be reported as such.

## Running the tooling

Run every command from the workspace root. On Windows, run Node tooling
(install, lint, typecheck, Vitest, Expo export) under WSL from a copy of the
worktree on the Linux filesystem, not from `/mnt/<drive>`: Vitest workers time
out on the mounted drive. Prettier alone is safe to run in place:

```bash
node node_modules/prettier/bin/prettier.cjs --check apps/mobile
```

Lint is `eslint src` with `eslint-config-expo`. `npm run validate` at the root
is the gate.
