# Owner server deletion on Web and Android

> **Superseded UI (DIS-395).** This document describes the Web and Android
> interface that DIS-395 replaced. The components, files, control placement and
> validation records it names no longer exist. Shared behavior and backend
> contracts it cites still apply. For the current clients see the
> [Web](../apps/web/docs/architecture.md) and
> [Android](../apps/mobile/docs/architecture.md) documents.

Both clients expose **Administrar servidor → Zona de peligro → Eliminar
servidor**. A warning opens the existing browser dialog or native sheet. Shared
reads the current name and membership before enabling final confirmation.
Administrator permissions do not replace ownership; Servers authorizes the
command. Empty, mismatched or canceled confirmation sends no deletion request.

The [client lifecycle ADR](adr/0018-server-deletion-client-lifecycle.md) owns
normalization, transport, transitions and the resource matrix. Both platform
presentations use the existing `useServerDeletion` operation owner, with Shared
presentation hooks retaining its identity above selected detail.

Android mounts `ServerDeletionWorkspace` in `src/app/_layout.tsx`, above the
Expo route stack. Replacing Home or pushing a channel remounts route screens;
the operation owner and feedback entries must survive those transitions.
Profile/background hides the panel while retaining accepted state. A changed
route key retires unfinished consent and check callbacks, including navigation
within one server. Route screens retain their existing resource/focus ownership.

## Feedback and recovery

Accepted deletion immediately withdraws the matching workspace. **Servidor
eliminado; limpieza pendiente** means the server is terminal locally while data
owners still owe purge receipts. Only validated completed status permits
**Limpieza completada**. Neither disappearance nor a failed status read proves
full purge.

Before POST, browser local storage or Android SecureStore saves only the server
UUID under `discordia.server-deletion-recovery.v1.<userId>`. Account-wide
serialized updates span replacement adapter objects. Save failure prevents POST.
Names, confirmation text, credentials, event IDs and operation results are never
stored there. References survive logout and app restart, separately from login
storage; another account cannot see them.

Recovery cards remain outside server detail. **Comprobar eliminación** explicitly
GETs status using the current session. Restoration, focus and reconnect do not
send commands or poll status. A failed or non-disclosing check preserves known
pending/completed information. An uncertain command is never automatically
resent. Closing its dialog keeps manual recovery available immediately, without
requiring a reload or app restart. Completed references are removed; failed local removal cannot downgrade
the completed operation.

## Scoped lifecycle

The existing Shared terminal registry supplies the read-only
`useRetiredServerIds` hook. Platform route/history guards consume that same fence
instead of creating another terminal tracker. Navigation and list reads,
notification registration and late callbacks cannot restore an excluded UUID
within its logical login.

Workspace withdrawal clears only matching route/selection, remembered channel,
notification scope and mounted chat/presence resources. Web leaves a matching
persistent voice attempt, including microphone/connection setup, and prevents
re-entry through its retained call target. Recovering A while viewing or calling
B preserves B and login. Native route focus and foreground AppState continue to
own media capture. Inactive native workspaces and the Web Profile overlay also
retire unfinished confirmation work; returning does not resume a command.

Explicit `server_deleted` navigation signals retire another member's workspace
without discovering the requester's operation. Generic denial withdraws
inaccessible content and refreshes discovery without asserting deletion or purge.
Existing asynchronous eviction can lag during a broker outage.

## Verification and delivery

Storage, platform component and workspace tests accompany the implementation.
Run `npm run validate`, the dependency audit, Web image build and runtime-user
gate from the root. Expo exports are bundle evidence, not Android device evidence.
The [DIS-312 acceptance record](dis312-runtime-acceptance.md) distinguishes actual
browser/device results, exact inputs and outstanding gates.

No environment variables, migrations, dependencies, Gateway routes or realtime
contracts are added. Compatible owner routes and existing purge consumers are
deployment prerequisites. Removing client presentation cannot restore a terminal
server.
