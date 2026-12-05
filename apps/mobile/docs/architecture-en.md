> English translation of [`architecture.md`](architecture.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# Android architecture

The Android client is a React Native app on Expo with Expo Router, Reanimated,
Gesture Handler and the React Compiler. It was rebuilt from scratch in DIS-395;
nothing of the previous UI remains. Business rules, validation, form state,
session state and every Gateway adapter live in `packages/shared`
(`@discordia/shared`). This app owns presentation, native integration and the
wiring between the two.

## Folder structure

```text
apps/mobile/
  app.config.js   Expo config; sets extra.pushNotifications from GOOGLE_SERVICES_JSON
  modules/
    voice-visibility/   local Kotlin module (hidden signal, audio session, speaker lease)
  src/
    app/          Expo Router: _layout.tsx (root providers), index.tsx (session gate)
    platform/     native adapters: services, session, WebRTC, push, files, Google proof
    design/       theme provider, text, icons, primitives, bottom sheet
    shell/        signed-in provider tree, tab frame, pane deck, drawer
    features/
      auth/           login, registration, recovery, PIN
      status/         platform-status banner
      servers/        servers tab, drawer panes, server/channel/membership sheets
      messages/       conversation, message list, composer, sheets, search pane
      directs/        direct-message list and conversation
      profile/        public profile sheet
      notifications/  notification history tab
      settings/       account tab: profile and security sections
      voice/          voice room pane
      calls/          private-call layer and overlay
      admin/          full-screen server administration and its sections
```

Rules that keep this shape:

- `platform/` is the only place that reads Expo config and environment values,
  creates Gateway adapters or imports a native module.
- `design/` and `shell/` do not import features, except `shell/Workspace.tsx`,
  which composes the tabs.
- Files named `*Model.ts` (and `shell/paneMath.ts`) hold pure logic with no
  React Native import. They are the only code the test runner can load.

There is one route. `src/app/index.tsx` renders either the access screens or the
workspace from the shared session store; navigation inside the workspace is
component state (tabs, panes, sheets), not router paths.

## Root layout and session gate

`app/_layout.tsx` imports the crypto polyfill first, then mounts
`GestureHandlerRootView → SafeAreaProvider → ThemeProvider → Stack` and starts
the scheduled session refresh.

`app/index.tsx` restores the saved session before choosing a screen. It
distinguishes three outcomes, because the refresh token is readable here:

- restored → workspace;
- no saved login or rejected credential → access screens;
- service unavailable → an "unavailable, retry" screen, with the saved
  credentials kept.

It also looks up the PIN-linked account and reads reset and invitation deep
links through `expo-linking`.

## Signed-in provider tree

`shell/Providers.tsx` (`WorkspaceProviders`), in dependency order:

```text
ActionToastProvider
└ ServerMetadataSessionProvider
  └ NotificationSessionProvider (+ NotificationLifecycle)
    └ UserBlocksProvider
      └ PresenceProvider
        └ DirectMessagesProvider
          └ VoiceRoomProvider
            └ PrivateCallsProvider
              └ PresenceActivity → children
ToastHost (above the tab bar)
```

They sit above the tabs so that changing tab, pane or sheet never drops a
connection, the voice room or a ringing call. Adapters and option objects are
module-level in `platform/services.ts`; the shared providers recreate their
owner on a new reference.

Lifecycle bindings:

- `AppState` suspends and resumes notifications, presence and direct messages.
- Live audio follows the native "host hidden" signal from
  `platform/voiceVisibility.ts`, not `AppState`: the microphone permission
  dialog makes `AppState` report inactive, and that must not hang up a call.
- While a voice room or an own private call is live, `platform/audioSession.ts`
  holds Android's foreground audio session (the module's `AudioSessionService`,
  with an ongoing notification), requested when the join or the call starts.
  With it held, hiding the app or locking the screen keeps the room or the
  call; without it (no native module, or Android refused the service) the room
  is left and calls are suspended, as before. A destroyed activity always ends
  both.
- A touch-capture wrapper reports presence activity.

## Workspace frame

`shell/Workspace.tsx` renders four bottom tabs from `shell/navigation.tsx`:
Servidores, Mensajes, Notificaciones, Vos. The servers tab stays mounted and
hidden while another tab is shown, so its live navigation and voice room
survive. `NavigationContext` exposes `openProfile`, `openDirect` and
`openChannel` for cross-feature navigation. The frame also hosts the status
banner, the call layer, the profile sheet and the push registration and
navigation hooks.

The servers tab uses `shell/PaneDeck.tsx`: a left drawer (server rail and
channel list), the centre (text conversation or voice room) and a right pane
(search). See [design](design.md).

Server administration is a full-screen modal with its own level stack
(`features/admin/ServerAdmin.tsx`).

## Native pieces

| Module                                         | Purpose                                                                                    |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `platform/webrtc.ts`                           | `react-native-webrtc` media for rooms and calls; levels from `getStats` (`webrtcModel.ts`) |
| `platform/voiceVisibility.ts`                  | Kotlin module `DiscordiaVoiceVisibility`; degrades to no-ops when the module is absent     |
| `platform/push.ts`                             | Device registration and notification taps, only when `extra.pushNotifications` is set      |
| `platform/googleProof.ts`                      | Native Google sign-in for the server-issued nonce                                          |
| `platform/attachmentFiles.ts`, `adminFiles.ts` | Pickers and file reads for attachments, icons, banners, emojis                             |
| `platform/deletionRecovery.ts`                 | SecureStore locator for pending server deletions                                           |
| `platform/haptics.ts`                          | `expo-haptics` cues; every failure is swallowed                                            |
| `platform/cryptoPolyfill.ts`                   | `crypto` functions the shared package expects                                              |

Expo Go cannot load the native modules; use a development or release build.
`scripts/build-local-android.mjs` at the repository root builds the standalone APK
inside `Dockerfile.local`, both for the local stack and for the `Android APK`
workflow that attaches it to GitHub releases. Every APK bundles an HTTPS deployed
Gateway origin and an HTTP `localhost` origin, and permits cleartext traffic to
`localhost` only. Both builds carry the generated project's debug signature; see
[Android APK](../../../README-en.md#android-apk) for the variables and limits.

## Services and tests

Services are module-level singletons in `platform/services.ts` rather than a
context: there is one Gateway and no in-memory mode on Android. Components are
not rendered in tests, so nothing needs to replace them; logic that needs a test
is extracted to a `*Model.ts` file that takes plain data. See
[implementation conventions](implementation-conventions.md).
