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
`src/features/voice`. Its lifetime follows route focus and native activity visibility.
The local `modules/voice-visibility` Expo module distinguishes an Android
permission dialog (paused but visible) from an activity stop/destruction; the
latter closes capture and peers unless an active screen presentation keeps the
call alive. Lock and activity destruction always close it. Older binaries fall back to conservative
AppState shutdown until rebuilt. See [native setup](voice.md) and
[ADR 0012](../../../docs/adr/0012-android-voice-client.md).
The same initial negotiation prepares camera/screen lanes and a reliable peer
display-state channel using the [shared media contract](../../../docs/voice-video-contract.md).
Camera capture and video-only views are implemented in the native voice feature.
Only an explicit admitted camera action requests permission. The media owner
reuses Shared capture cleanup, associates received camera by negotiated MID,
and hides off/muted/ended video without changing microphone playback. Camera
permission changes require a rebuilt APK; real native acceptance remains separate.
Screen capture and reception reuse the independent screen lane. The local module
enables WebRTC MediaProjection and owns a leased foreground audio service while
presenting another app; camera stops when hidden. Whole-display consent is explicit,
and ending a hidden presentation also ends the call. See
[ADR 0027](../../../docs/adr/0027-android-screen-sharing.md).

The call also owns a native RTP-statistics meter for speaking feedback. It reads
existing audio endpoints and retires with their sources; Shared owns activity
timing and Mobile owns polling and presentation. See the
[activity decision](../../../docs/adr/0021-android-voice-activity.md).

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

### Android image-picker lifecycle

The install-time [Expo backports](../../../scripts/native-picker-patches.mjs)
repair the activity-result boundary in `expo-modules-core` 57.0.18 and
`expo-image-picker` 57.0.19. A React context can survive font-size activity
replacement while its launcher has been unregistered. On an explicit launch,
the registry binds to the current activity on the main thread and retires the
old request code. A late result cannot complete a newer selection.

Each native pick owns a child coroutine tied to the actual activity lifecycle.
Destroying that activity cancels the pick and immediately releases admission;
cleanup from the retired job cannot release a newer pick. Ordinary backgrounding
for Android's photo chooser preserves the operation. Interrupted selections are
discarded, rather than recovered into a replacement form. The creation form also
ignores retired JavaScript callbacks and blocks duplicate selection or creation
while its chooser is pending. Original-asset validation and disabled server-icon
cropping remain unchanged.

These pinned repairs run during the existing root install and require a native
APK rebuild. Mobile's Android autolinking builds the two patched modules from
source; Expo's precompiled binaries would otherwise omit the Kotlin changes.
Review them before upgrading Expo; an unexpected package version
or source fragment fails installation. Remove the backports only after an
upstream replacement passes activity-recreation and interrupted-pick acceptance.
JavaScript exports do not verify or deliver this native repair.

## Shared implementation

Channel permission editing lives in `features/servers/ChannelPermissionsPanel`.
Its Shared owner survives native Sheet dismissal and hidden management sections;
logical-login changes retire the native workspace. See the
[editor guide](../../../docs/channel-role-overrides.md#android-controls) and
[native decision](../../../docs/adr/0023-android-channel-permissions.md).

Business types, validation, form state, mock adapters, Gateway transport and
session state live in `packages/shared` at the repository root. `RootLayout`
mounts `NotificationSessionProvider` above the Expo Router stack; the shared
coordinator owns unread snapshots and the session-wide feed, while a native
lifecycle adapter suspends it in the background and resumes it in the foreground.
Platform feature folders contain screens and presentation components. Route files
compose those screens and provide platform navigation. Read the root README for
current demo limitations and commands.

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
original-asset selection and native crop resources belong to Mobile. The editor
uses Expo Image Manipulator without enabling picker editing or changing pinned
picker repairs. See [the server guide](../../../docs/servers-ui.md#general-settings-on-web-and-android)
for lifecycle, recovery and separate installed-Android acceptance.

## Direct messages

Private calls use a separate login-owned Shared socket and native audio adapter,
mounted above Expo navigation. Incoming native dialogs and the current-call footer
survive route changes. The existing visibility module preserves permission dialogs
but true activity background/stop ends media. Calls have no background service or
push reception. See [private calls](../../../docs/private-calls.md).

The application root mounts Shared's `DirectMessagesProvider` around the authenticated
workspace. It retains personal delivery independently of server/channel navigation.
The workspace rail opens direct conversations; member actions select account IDs.
Platform visibility bindings suspend and resume admission, while Shared owns
validation, serialization, deduplication, recovery and private-session retirement.
The selected participant header reuses the workspace `UserBlocksProvider` sheet.
That provider reconciles Users state independently; a neutral Communications send
denial retains the DM owner's history and draft without exposing block direction.
See [the maintained client contract](../../../docs/direct-messages.md).

## Push notifications

`MobilePushNotifications`, mounted once above navigation, registers the native FCM
token after login, suppresses foreground notices and opens tapped mentions or DMs
through the existing routes. `core/mobilePushDevice` owns the SecureStore installation
ID and the logout unregistration. Builds without `GOOGLE_SERVICES_JSON` hide push. See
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
