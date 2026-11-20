# Web implementation conventions

Read with the [engineering standards](../../../../discordia-infra/docs/engineering-standards.md);
this page only adds what is specific to this app.

## Where code goes

- Business rules, validation, form and session state, Gateway adapters and
  Spanish error text belong in `packages/shared`. If a rule would have to be
  written again for Android, it is in the wrong place.
- A component file owns presentation and wiring. Pure helpers that need tests
  without rendering sit beside it as `.ts` (`features/servers/navigation.ts`,
  `features/messages/timeline.ts`, `features/servers/menus.ts`).
- Only `platform/` reads `import.meta.env` or touches browser APIs that need a
  permission or a network origin.
- Styles are plain CSS files per area, imported by the component that owns them.
  They read custom properties only; no colour, spacing or duration literal that
  a token already names.

## Services

Components never construct an adapter. They call `useServices()` and use what is
there; optional groups (`social`, `admin`, `moderation`) are checked before use
and the entry point is hidden when absent. New backend capability: add the
shared adapter, add it to `WorkspaceServices` in `platform/services.ts`, wire it
in `createGatewayWorkspaceServices`, and decide whether the local factory can
offer an in-memory version.

## Stable references

Shared providers and hooks key their owners on the identity of adapters, option
objects and `bindLifecycle` callbacks. Build these once (module level or
`useMemo` with stable inputs). A new object per render closes and reopens the
connection the owner holds.

## Overlays and focus

Use `Modal` and `Menu` from `design/overlays.tsx`; do not hand-roll a dialog.
`Modal` closes on Escape and returns focus to the opener. Every icon-only control
uses `IconButton`, whose label is also its accessible name.

## Motion

Use the presets in `design/motion.ts` and the token durations. Do not add a
`prefers-reduced-motion` branch in a component: the root `MotionConfig` and the
global CSS rule already cover it.

## Text

Interface text is Spanish (es-AR). Show shared error messages unchanged. Never
show a raw status code, a server payload or a token.

## Tests

- Vitest with jsdom and Testing Library; tests sit next to the feature
  (`features/<area>/<area>.test.tsx`).
- Services are replaced through the same context the app uses: render under the
  services provider with `createLocalWorkspaceServices()` or an object of fakes
  for the adapter under test. Do not mock `fetch` or `WebSocket` in a component
  test; adapter behaviour is tested in `packages/shared`.
- Gestures go through `test/user.ts` (`click`, `type`, `hover`), which wraps
  `fireEvent` in `act`. `@testing-library/user-event` is not installed.
- Coverage thresholds are 70% for statements, branches, functions and lines
  (`vite.config.ts`). `npm run test:coverage` fails below them.

## Running the tooling

Run every command from the workspace root. On Windows, run Node tooling
(install, lint, typecheck, Vitest, build) under WSL from a copy of the worktree
on the Linux filesystem, not from `/mnt/<drive>`: Vitest workers time out on the
mounted drive. Prettier alone is safe to run in place:

```bash
node node_modules/prettier/bin/prettier.cjs --check apps/web
```

`npm run validate` at the root is the gate: format check, lint (`oxlint
--deny-warnings`), typecheck, coverage for shared and web, mobile tests, and
both builds.
