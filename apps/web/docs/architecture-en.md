> English translation of [`architecture.md`](architecture.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# Web architecture

The Web client is a React 19 + Vite single-page app. It was rebuilt from scratch
in DIS-395; nothing of the previous UI remains. Business rules, validation, form
state, session state and every Gateway adapter live in `packages/shared`
(`@discordia/shared`). This app owns only presentation, browser integration and
the wiring between the two.

## Folder structure

```text
apps/web/src/
  main.tsx        entry: applies the theme, reads link fragments, mounts <App>
  app/            root gate, signed-in provider tree, workspace frame, dev preview
  platform/       browser-only adapters: session wiring, services, WebRTC, Google proof
  design/         token binding, primitives, overlays, icons, motion presets
  shell/          the four-column frame and its panes (rail, channel list, dock)
  features/
    auth/         sign-in, registration, recovery, reset, Google link step
    status/       platform-status banner
    servers/      per-server workspace, menus, dialogs, quick switcher
    messages/     channel conversation, composer, message parts, search panel
    social/       direct messages, profile card, account settings, notification centre
    voice/        voice room panel, dock strip, private-call layer
    admin/        server settings frame and its sections, channel permissions
  test/           Vitest setup and the gesture helper
```

Rules that keep this shape:

- `platform/` is the only place that reads `import.meta.env`, creates Gateway
  adapters or touches WebRTC, `navigator.mediaDevices` and the Google script.
- `design/` and `shell/` know nothing about features. `shell/` owns geometry
  only; every pane's content is passed in as a prop.
- A feature may import `design/`, `shell/`, `platform/` types and
  `@discordia/shared`. Cross-feature navigation goes through
  `features/social/people.tsx` (`usePeople()`), not through direct imports of
  another feature's owner.

## Root gate

`app/App.tsx` switches between three screens on the shared session store:

1. `Splash` while `useSessionRestoration` is running (skipped when the page was
   opened from a password-recovery link).
2. `AuthScreen` when there is no session.
3. `SignedIn` + `Workspace` when there is one.

Because the switch reads the shared store, a login, a logout or a rejected
refresh in any feature changes the screen without an explicit navigation call.
`MotionConfig reducedMotion="user"` wraps everything.

`main.tsx` reads two URL fragments before rendering and erases them with
`history.replaceState`, so the secret never stays in the address bar or history:
the recovery proof (`#reset_id=…&token=…`) and an invitation token
(`#token=…`). See `platform/recoveryLink.ts`.

## Signed-in provider tree

`app/SignedIn.tsx` mounts everything that lives for one login, in dependency
order:

```text
ServicesContext                     backend services (real or in-memory)
└ ActionToastProvider               toasts, used by everything below
  └ ServerMetadataSessionProvider   live server name/icon/banner
    └ NotificationSessionProvider   unread snapshots and the live feed
      ├ NotificationLifecycle       page visibility/focus → suspend/resume/focus
      ├ SocialProviders             only when social services exist
      │ └ UserBlocksProvider
      │   └ PresenceProvider
      │     └ DirectMessagesProvider
      │       └ VoiceRoomProvider
      │         └ PrivateCallsProvider
      │           └ StatusBanner + children
      └ ToastHost
```

These sit above navigation on purpose: switching server, channel or DM must not
drop a toast, a live connection, an unread baseline, the voice room or a ringing
call. `bindLifecycle` callbacks and option objects are module-level constants;
the shared providers recreate their owner when they receive a new reference,
which would close the connection it owns.

Lifecycle bindings:

- Notifications: stay connected while the tab is hidden; returning to the tab
  only lets an unhealthy unread session retry.
- Presence: `pointerdown`, `keydown` and `wheel` record activity; visibility sets
  foreground.
- Direct messages: stay connected while the tab is hidden; restarted when the
  network comes back.
- Private calls: never suspended (a call is what a user leaves in the
  background). `bindCalls` calls `owner.resume()` because mounting only
  subscribes; `resume` is what opens the call socket.

## Workspace

`app/Workspace.tsx` owns the server rail, the selected destination and the
overlays that belong to no single server (add server, quick switcher, account
settings, notification centre, profile card). It renders either:

- `features/servers/ServerWorkspace` keyed by server id, so nothing leaks between
  servers. It owns the live navigation (`useServerDetail`), voice rosters, the
  channel selection, the context menus and the server dialogs, and renders a
  text `Conversation`, a `VoiceRoomPanel` or an intro in the main column.
- `Home`: the direct-message list and the open conversation.

`ServerWorkspace` reports its visible channels upward so the quick switcher can
list them. The report is ignored when nothing changed: server navigation data is
rebuilt on every render, and an unconditional state update would loop.

## Services and how they are replaced

`platform/services.ts` defines `WorkspaceServices` and two factories:

- `createGatewayWorkspaceServices(apiBaseUrl, refresh)` — real adapters.
- `createLocalWorkspaceServices()` — the shared in-memory servers and channel
  adapters, quiet unread state, and no social or admin services.

`useServices()` reads them from context. `social` (direct messages, presence,
profiles, blocks, history, 2FA, voice, calls) and `admin` (roles,
overrides, ownership transfers, invitations) are optional; components that need
them render nothing or hide their entry point when they are absent. This is how
tests and the development preview run without a Gateway.

## Development preview

`/#preview` (development builds only) mounts `app/Preview.tsx`: a fake session
plus the in-memory services. Servers, categories, channels and messages created
there live in memory. It exists to review layout and motion without a backend
and is not shipped: the branch is behind `import.meta.env.DEV`.

## Build and delivery

`apps/web/Dockerfile` builds the static bundle and serves it with the
configuration in `deploy/nginx.conf`. The app ships no service worker. Public
build values are listed in `.env.example`; none of them is a secret.
