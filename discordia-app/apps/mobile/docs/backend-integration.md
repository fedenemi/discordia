# Android backend integration

Android embeds two public Gateway origins at build time:
`EXPO_PUBLIC_API_RENDER_URL` (HTTPS Render) and `EXPO_PUBLIC_API_LOCAL_URL`
(`http://localhost:18006` by default). The selector is only available on password
sign-in and registration. Render is the initial choice. Switching persists the
choice and reloads the JS runtime so every HTTP and socket adapter is created for
the same origin. An unavailable Local endpoint never switches to Render on its
own. For USB use, run `adb reverse tcp:18006 tcp:18006` on the PC hosting the
Gateway before selecting Local. The Android manifest permits HTTP only for
`localhost`. Other platforms keep using the single `EXPO_PUBLIC_API_BASE_URL`.

Request shapes, parsing and error text remain in the shared adapters. This
app supplies the native pieces and builds the adapters in `platform/services.ts`.

## Session

`platform/session.ts` uses `createPersistentGatewaySession` with Expo
SecureStore (Android Keystore-backed):

| Key                 | Content                                      |
| ------------------- | -------------------------------------------- |
| `discordia.session` | refresh token and the user's display data    |
| `discordia.pin`     | device credential and account for PIN access |

A malformed or unreadable entry reads as "nothing saved", so a damaged entry
cannot lock the user out of the sign-in screen.
On Android both keys are namespaced by the exact Gateway origin. Old unqualified
entries are not reused because they do not identify their issuing server. Users
might need to sign in and enroll their device PIN once after updating.

- **Delivery**: the refresh token travels in the request body (no cookies).
- **Restore**: refresh, then a profile read. When the service is unavailable the
  saved credentials are kept and the app offers a retry; only a rejected
  credential clears them.
- **Refresh**: `createSessionRefresh` from shared, started in `app/_layout.tsx`;
  same rule, only a rejected credential clears the session.
- **Expiry during use**: every HTTP adapter in `platform/services.ts` is given
  `sessionFetch` (`createSessionFetch`). A Gateway `401 invalid_session` renews
  once and repeats the request; a rejected credential ends the login with
  `expireActiveSession`, the sign-in screen shows the expiry notice, and
  `shell/Workspace.tsx` reopens the text channel the same user had open. The
  place is kept in memory only, never in SecureStore. See
  [the decision](../../../docs/adr/0030-session-expiry-during-use.md).
- **Logout**: remove this device's push registration, revoke best-effort, then
  clear local state.
- **PIN**: "Quitar PIN" forgets the local link only.

## Sockets

Each live feature opens its own `/ws` connection through its shared adapter.
The session socket (`liveGateway`, mounted by `WorkspaceProviders`) carries the
events that tell features to patch or re-read what they show; while it
reconnects the app shows "Reconectando…", and no list offers a refresh control.
React Native's `WebSocket` accepts headers as a third argument, so the token is
sent as a header rather than as a subprotocol:

```ts
// platform/services.ts
openGatewaySocket(url, accessToken); // Authorization: Bearer <token>
```

Connections: unread feed, server navigation watch, server settings watch, the
open text channel, direct messages, presence, voice presence watch, the joined
voice room, private calls.

The Bearer-header path has not been exercised against a Gateway from a device or
emulator in DIS-395; see [product coverage](product-coverage.md#verification-status).

## Uploads

React Native has no `File`. `platform/services.ts` passes native multipart
encoders to the shared adapters, and `platform/attachmentFiles.ts` /
`adminFiles.ts` pick files and read the bytes and metadata the shared pipeline
validates (type, count, size, digest) before sending.

The own-profile avatar encoder wraps the picker URI in an `expo-file-system`
`File`. Expo fetch serializes its bytes, filename, and content type alongside
the other profile fields. A plain React Native URI descriptor is not supported
by that serializer and fails before sending the request.

## Voice and calls

`platform/webrtc.ts` supplies room media and call audio with
`react-native-webrtc`. Screen sharing in a private call uses the library's
`getDisplayMedia` and its own media projection service, which the Kotlin module
enables at start-up. Only public STUN (`stun:stun.l.google.com:19302`) is
configured; there is no TURN relay. Speaking levels come from `getStats`
(`webrtcModel.ts`), since Web Audio does not exist here.

`platform/voiceVisibility.ts` wraps the Kotlin module in
`modules/voice-visibility`:

- `onHostHidden` — the app left the screen, with the reason (`background`,
  `locked`, `destroyed`).
- `startAudioSession` / `stopAudioSession` (used through
  `platform/audioSession.ts`) — a foreground service of type media playback,
  plus microphone once that permission is granted, with an ongoing notification
  that names the room or the contact (a generic text on the lock screen). It is
  a lease: a stop with an old token does nothing. While it is held, a voice
  room or an own call keeps its socket, its peers and its microphone when the
  app is hidden or the screen is locked; the camera is turned off, because
  Android does not leave it to a hidden app. Without it the voice room is left
  and calls are suspended on hiding.
- A voice room's session does not keep the calls socket, so a hidden app learns of
  an incoming call only through push: Notifications sends a ringing notification
  that Android displays itself, and a second one that replaces it when ringing
  stops. `platform/push.ts` creates their two channels and clears a call's notices
  once the app shows that call; `platform/pushModel.ts` holds the channel ids and
  the tag lookup. See
  [background ringing](../../../docs/private-calls.md#background-ringing).
- `setCallSpeaker` / `resetCallSpeaker` — speaker or earpiece for a call, held
  as a lease so it is restored when the call ends.

Without the module (for example in a bundle-only run) these degrade to no-ops
and `callSpeakerAvailable` is false.

## Push

`app.config.js` sets `extra.pushNotifications` only when `GOOGLE_SERVICES_JSON`
points to a Firebase Android configuration at build time. `platform/push.ts`
then registers the device after sign-in (`usePushRegistration`), forgets it
before logout (`forgetPushDevice`) and routes a tapped notification through the
shared target parser (`usePushNavigation`). Without the configuration the push
controls are hidden.

## Google sign-in

`platform/googleProof.ts` obtains an ID token bound to the server nonce with the
native Google sign-in library. `EXPO_PUBLIC_GOOGLE_CLIENT_ID` is the Web OAuth
client id the backend validates as audience; empty hides the action. The Android
package and signing certificate must also be registered with Google.

## Pending server deletions

`platform/deletionRecovery.ts` stores the locator of an accepted-but-unconfirmed
deletion in SecureStore (`discordia.serverDeletions`, scoped to the Gateway on
Android) so the outcome can be read
after a restart. The locator grants no authority.

## Failure handling to rely on

- A `503` from an optional feature (2FA, push) shows "unavailable, retry" in its
  section.
- The UI never resends a command whose result is unknown; it offers a status
  read.
- Lost access, deletion and suspension arrive on the navigation watch and close
  the affected server.
