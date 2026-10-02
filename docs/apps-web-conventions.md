# apps-web-conventions.md

This document describes the current structure and conventions of the
`apps/web` frontend. Read it before creating, moving, or restructuring
files in this app. It is a living reference, not a historical record —
keep it in sync when a convention changes.

## File header convention

Every source file starts with a single comment line containing its own
path, relative to the repo root:

```tsx
// apps/web/src/features/servers/server-details/ServerDetails.tsx
```

This makes it possible to identify a file's location from its contents
alone (e.g. when reviewing a diff or a pasted snippet). Add this line to
every new file; keep it updated if a file is moved or renamed.

## Directory structure

```
apps/web/src/
├── App.tsx                      — top-level route tree
├── main.tsx                     — entry point, wires adapters and <BrowserRouter>
├── core/
│   ├── navigation/
│   │   ├── routes.ts            — route path constants + path builders
│   │   └── guards.tsx           — RequireAuth / RequireGuest
│   └── ...                      — config, storage, gateway adapters
└── features/
    ├── navigation/
    │   └── AppLayout.tsx        — shell with the 4 main nav tabs
    ├── servers/
    │   ├── servers.css          — shared styles for this feature's children
    │   ├── my-servers/          — server list + creation
    │   └── server-details/      — single server view (full screen, own nav)
    ├── chats/                   — placeholder tab
    ├── notifications-inbox/     — placeholder tab
    ├── voice/
    ├── messages/
    ├── auth/
    ├── profile/
    └── invitations/
```

A feature folder groups everything needed to understand one slice of the
product. When a feature has distinct sub-areas (like `servers` splitting
into `my-servers` and `server-details`), each sub-area gets its own
subfolder, not a flat pile of files.

## Component conventions: presentational vs. Screen

Every routed UI is split into two files:

- **Presentational component** (e.g. `ServerList.tsx`, `CreateServer.tsx`,
  `ServerDetails.tsx`): plain React. It receives navigation as callback
  props (`open`, `create`, `back`, `goHome`, …) and never imports
  anything from `react-router-dom`.
- **Screen wrapper** (e.g. `MyServersScreen.tsx`, `CreateServerScreen.tsx`,
  `ServerDetailsScreen.tsx`): a thin component that reads
  `useParams`/`useSearchParams`/`useNavigate` and renders the
  presentational component, translating router state into plain props.

Both files live in the same folder, next to each other — never split
into separate "screens" and "components" top-level folders. Anyone
opening a feature folder should see the wrapper and what it wraps side
by side.

**Why this split matters:** presentational components can be rendered
and tested directly with `@testing-library/react`, with no
`<MemoryRouter>` and no router mocking — just pass mock functions for
the navigation props. Collapsing both into a single component that calls
`useNavigate()` internally would force every test for that component
through a router.

## Routing conventions

- Route path constants and path builders live in
  `core/navigation/routes.ts` (`ROUTES.HOME`, `serverPath(id)`, etc.).
  Don't hardcode path strings elsewhere.
- `RequireAuth` / `RequireGuest` (`core/navigation/guards.tsx`) wrap
  groups of routes; don't repeat `auth.user ? ... : <Navigate .../>`
  checks ad hoc.
- `AppLayout` is a **pathless** layout route (no `path` prop) wrapping
  `/home`, `/chats`, `/notifications`, and `/profile`. It renders the
  nav sidebar + `<Outlet />`.
- **`server/:serverId` is deliberately rendered outside of `AppLayout`.**
  The server-detail screen has its own sidebar (channel list) and needs
  the full viewport — it must not inherit the app-wide nav bar.
- **The selected channel inside a server is a query param
  (`?channel=...`), not a path segment.** This is intentional: switching
  channels must never produce a different react-router match, because a
  different match can remount the component and refetch server data —
  which would be visibly different from "switching a tab". Keep this
  pattern for any future per-page sub-selection that should feel instant
  (e.g. a selected thread, a selected tab within a detail view).

## CSS conventions

- One CSS file per folder, not one per component. All components in
  `my-servers/` import `my-servers.css`; all components in
  `server-details/` import `server-details.css`.
- A class used by components in only one folder lives in that folder's
  CSS file.
- A class needed by two or more sibling folders is promoted to the
  nearest shared CSS file (e.g. `features/servers/servers.css` for
  anything shared between `my-servers` and `server-details`). Don't
  duplicate the same rule in two files — if you're about to copy-paste a
  rule, that's the signal it belongs one level up.
- If a feature's own styling needs end up being wanted by a sibling
  feature too, don't silently promote them — the owning feature decides
  whether to share or to duplicate with its own class name. Duplication
  with a feature-prefixed class name (e.g. `.chats-empty` vs.
  `.servers-empty`) is an acceptable, explicit choice when the features
  are expected to evolve independently.

## Testing conventions

- Test files are co-located with the component they test:
  `ServerList.tsx` + `ServerList.test.tsx` in the same folder.
- **One test file per component — do not fragment a component's tests
  across multiple files.**
- Test presentational components directly, with mocked callback props.
  No `<MemoryRouter>` is needed for them.
- Screen wrappers are thin enough that they generally don't need their
  own dedicated test file; their logic is exercised through the
  presentational component's tests plus, if needed, a light integration
  check.
- Don't duplicate coverage: if a child component (e.g.
  `InvitationsPanel`, `ChannelConversation`) already has its own test
  file, a parent component's test suite shouldn't re-test its internals
  — just enough to confirm it's wired up.
- Mock adapters (`mockServersAdapter`, `mockChannelMessagesAdapter`, …)
  come from `@discordia/shared`. Override only the methods a given test
  needs via spreading (`{ ...mockServersAdapter, open: vi.fn()... }`).

## Legacy / unused files

Some files may be kept temporarily even when nothing imports them
anymore (e.g. during a migration). When this happens:

- Add a short comment at the top of the file stating that it's unused
  and why it's being kept.
- Don't let an unused file duplicate a component that now lives
  elsewhere — resolve merge conflicts and refactors so the unused file
  doesn't reintroduce a second copy of the same component.
- Confirm with whoever owns the area before deleting a file that "looks"
  unused — `grep -rn "from '.*<ModuleName>'" apps/web/src` is the way to
  verify before removing it.
