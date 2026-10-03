# Mobile architecture

This workspace is the Android delivery client. iOS remains an optional future
extension and must not be presented as a checkpoint commitment without an
explicit decision. The Web workspace shares business logic through `@discordia/shared`; each
platform retains its own UI and build output. Staff backoffice remains separate.

## Module boundaries

- `src/app` owns Expo Router routes and layouts. Route files compose screens but
  do not own business or transport logic.
- `src/features/<feature>` keeps a product capability's components
  and presentation helpers together. Business hooks, schemas and API calls belong in `@discordia/shared`.
- `src/components/ui` is reserved for reusable presentation components with no
  feature rules.
- `src/core` or `src/lib` contains concrete platform adapters such as public
  environment access or native storage. Shared session state and API clients
  belong in `@discordia/shared`.

Folders are created with their first implementation rather than reserved with
placeholder files.

## Backend contracts

The mobile client communicates only with `discordia-gateway`. It must not call a
backend service directly or duplicate hand-written service contracts. OpenAPI
documents will be evaluated as the source for generated API types when the
backend contracts stabilize.

WebRTC media flows between clients. Communications supplies the authenticated
WebSocket signaling channel; the mobile client owns device permissions, media
capture, peer connections, and user-facing call controls.

The voice implementation uses the shared room protocol and native WebRTC in
`src/features/voice`. Its lifetime follows route focus and foreground AppState;
leaving either closes capture and peers. See [native setup](voice.md) and
[ADR 0012](../../../docs/adr/0012-android-voice-client.md).

La navegación observa participantes mientras tiene foco y está en primer plano.
Véanse el [flujo compartido y sus decisiones](../../../docs/voice-presence.md).

## Configuration and secrets

Expo embeds every `EXPO_PUBLIC_` value in the application bundle. These values
may contain public endpoints but never credentials, tokens, or private keys.

The client now uses approved Gateway contracts for integrated capabilities,
including the DIS-272 unread controls over the existing authenticated `/ws`
route. Those controls only invalidate or request reconciliation; Notifications'
HTTP snapshot remains the badge authority. Other product HTTP routes and
realtime capabilities remain pending their owning contracts. See [Mobile backend
integration](backend-integration.md) for transport, contract, mock, and
native-lifecycle rules.

Android Studio and a physical Android device are the supported native validation
targets for the required delivery.

Profile avatar selection uses Expo Image Picker. Photo-library permission is
requested only after the user chooses the edit action and explicitly asks to
select an image; denial leaves text editing and the existing profile usable.

## Shared implementation

Business types, validation, form state, mock adapters, Gateway transport and
session state live in `packages/shared` at the repository root. `RootLayout`
mounts `NotificationSessionProvider` above the Expo Router stack; the shared
coordinator owns unread snapshots and the session-wide feed, while a native
lifecycle adapter suspends it in the background and resumes it in the foreground.
Platform feature folders contain screens and presentation components. Route files
compose those screens and provide platform navigation. Read the root README for
current demo limitations and commands.
