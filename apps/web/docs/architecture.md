# Web architecture

This workspace contains the browser interface. It shares TypeScript business
logic with the Mobile workspace through `@discordia/shared`. Each platform
retains its own UI and build output; the staff backoffice remains separate.

Platform presentation code should be grouped under `src/features/<feature>`. Route-level code
composes features; shared presentation components belong under
`src/components/ui`; concrete cross-cutting infrastructure belongs under
`src/core` or `src/lib` only when it has a consumer. Do not reserve empty folder
trees.

The web client communicates only with `discordia-gateway`. OpenAPI documents
will be evaluated as the source of generated API types after backend contracts
stabilize. The client must handle loading, network failure, timeout, and partial
response states explicitly.

Web voice uses authenticated Gateway `/ws` for admission and WebRTC signaling.
Media flows between client peers; Communications does not relay it. See the
[Web voice decision](../../../docs/adr/0011-web-voice-client.md).
The initial offer also reserves independent camera/screen lanes and a reliable
peer display-state channel. Audio playback ignores reserved video receivers.
Camera controls explicitly request video-only capture and reuse that lane without
restarting audio. `VoiceVideo` owns source publication and remote camera display
state; muted video views leave audio playback with its existing owner. See the
[Web camera decision](../../../docs/adr/0023-web-camera.md) and
[shared media contract](../../../docs/voice-video-contract.md). Screen controls
use the independent screen lane and a separate full-image tile.
Both sources belong to the call; see the [screen decision](../../../docs/adr/0026-web-screen-sharing.md).
`VoiceSessionProvider` belongs to the signed-in server workspace and owns one
voice attempt plus its playback elements across channel/server navigation.
Channel screens only present that attempt. Both sidebars consume the same
current-call context and can return to it or hang up. Explicitly joining a
different voice channel retires the prior attempt and stops its media before
starting the replacement; viewing another channel alone never switches calls.
Session/workspace teardown and controller failure retain media cleanup.
The call also owns local audio-activity measurement and its Web Audio resources;
see the [speaking indicator decision](../../../docs/adr/0020-web-voice-activity.md)
and [verification guide](../../../docs/web-voice-activity.md).
The server workspace also owns the existing paginated voice-presence hook and
passes its results to navigation and the selected voice screen. Pre-join large
participant cards reuse that authorized observer and its profile-summary lookup, without
another watch or media attempt. Opening a selected voice channel selects its
observer page; manual page navigation remains available afterward.

La navegación observa participantes sin entrar a la llamada. El socket, los
nombres y su limpieza se explican en el [flujo compartido](../../../docs/voice-presence.md).

Text conversations use the shared Gateway message adapter and a browser socket
constructor with the approved credential subprotocols. Channel readiness precedes
HTTP history, and the shared hook owns ordering, deduplication and reconnect
cursors. Tests supply fixtures explicitly. See [Web backend integration](backend-integration.md)
for authentication, transport and browser lifecycle rules.

Unread indicators use the shared `NotificationSessionProvider`, mounted around the
application before route navigation. It owns a separate session-wide notification
feed and authoritative snapshot reads, so changing routes does not replace the unread
subscription. Gateway feed controls invalidate scopes or request recovery; only the
Notifications HTTP snapshot supplies badge values. The browser adapter reuses the
approved Gateway WebSocket credential subprotocols. See the [backend integration
guide](backend-integration.md#unread-indicators) and the canonical
[unread contract](../../../../discordia-infra/docs/contracts/unread-notifications-v1.md).

## Shared implementation

Business types, validation, form state, mock adapters, Gateway transport and
session state live in `packages/shared` at the repository root. Platform feature
folders contain screens and presentation components. Route files compose those
screens and provide platform navigation. Read the root README for current demo
limitations and commands.

`App` mounts `UserBlocksProvider` around the authenticated Home/Profile workspace.
Blocking state belongs to this workspace, while authentication, browser navigation
and registration animation ownership remain above it. Activating
a session must not remount a pending Google login or discard its completion callback.
Home/Profile transitions retain the same blocking state; logout and session replacement
retire the old workspace and its pending operations.

## Salida de una comunidad

La confirmación comparte transporte y estado con el otro cliente. La limpieza
respeta los dueños actuales de navegación, notificaciones y voz; véanse el
[flujo del cliente](../../../docs/server-departure.md) y el
[ADR de confirmación](../../../docs/adr/0017-server-departure-confirmation.md).

## Server settings metadata

The application root mounts Shared's `ServerMetadataSessionProvider` independently
of the unread provider. Rendered rail entries and selected server views retain
membership-only settings scopes; Shared merges authoritative metadata while the
existing navigation owner continues to authorize channels. Platform lifecycle
bindings suspend the feed when hidden/backgrounded and reconcile on return.
Settings transport and editor state are Shared; General settings presentation,
browser image decoding/cropping and preview resources belong to Web. See
[the server guide](../../../docs/servers-ui.md#general-settings-on-web-and-android)
for revisions, conflict/recovery, lifecycle and separate runtime acceptance.

## Channel permission editing

Administration's Channels section retains `ChannelPermissionsPanel` while hidden.
It binds channel/role selection and native three-state controls to Shared's
`useChannelRoleOverrides`, with production Gateway wiring supplied by `main.tsx`.
Servers authorizes every operation; navigation's capability only offers the UI.
See the [editor guide](../../../docs/channel-role-overrides.md#web-editor) and
[Web decision](../../../docs/adr/0024-web-channel-permissions.md) for confirmation,
recovery and login ownership.

## Direct messages

Private calls use a separate login-owned Shared socket and Web audio adapter,
mounted above the application routes. Incoming dialogs enter the browser top
layer; the current-call panel and playback survive navigation. Logout and socket
loss close media immediately. Explicit call actions replace this client's server
audio. See [private calls](../../../docs/private-calls.md).

The application root mounts Shared's `DirectMessagesProvider` around the authenticated
workspace. It retains personal delivery independently of server/channel navigation.
The workspace rail opens direct conversations; member actions select account IDs.
Platform visibility bindings suspend and resume admission, while Shared owns
validation, serialization, deduplication, recovery and private-session retirement.
The selected participant header reuses the workspace `UserBlocksProvider` dialog.
That provider reconciles Users state independently; a neutral Communications send
denial retains the DM owner's history and draft without exposing block direction.
See [the maintained client contract](../../../docs/direct-messages.md).

## Push notifications

`public/push-sw.js` displays FCM data messages only without a visible app window and
relays clicks to the page; `core/webPush` owns the browser installation ID, lazy
Firebase token registration and the click bridge. The Notificaciones destination hosts
the account switch and the explicit browser opt-in. See
[push notifications](../../../docs/push-notifications.md).

## Activity presence

The application root mounts Shared's `PresenceProvider` above navigation, with a
dedicated Gateway socket independent of DM admission. Shared owns heartbeat,
observation baselines, reconnect and login cleanup; platform bindings supply
interaction and visibility. See [activity and presence](../../../docs/activity-presence.md)
for the Web hidden-tab and Android foreground boundaries, consumer hooks and
separate presentation/device acceptance.

## Declared platform status

`src/features/platformStatus` renders the shared authenticated status reader and
polling lifecycle. The platform supplies foreground visibility (document visibility
on Web; AppState on Android) and accessible notice details. Existing session code
continues to own refresh and logout. Failed reads remain visibly stale/unavailable.
The [canonical contract](../../../../discordia-infra/docs/contracts/platform-status-v1.md)
records the flow, polling delay, permissions and deployment requirements.
