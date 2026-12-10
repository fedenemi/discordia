# Android push notifications

Android receives a content-free OS notification for a channel mention or a
direct message while the app is not in the foreground. Notifications owns policy and
delivery through Firebase Cloud Messaging (FCM); the [canonical contract](../../discordia-infra/docs/contracts/push-notifications-v1.md)
owns the routes, FCM payloads and rollout. The client registers devices, asks for
OS permission, suppresses foreground notices and opens the target on tap.

Push is Android-only in this repository. The contract still describes a Web
registration, but the Web client does not implement it; see [Web](#web).

```mermaid
sequenceDiagram
  participant User
  participant App as Android
  participant FCM as FCM SDK / Google
  participant Gateway
  User->>App: Login
  App->>FCM: Permission, then registration token
  App->>Gateway: PUT /api/v1/notifications/push/devices/{installation_id}
  Note over App: Logout: DELETE the installation, then revoke the session
  FCM-->>App: Content-free notice (shown only outside the foreground)
  User->>App: Tap
  App->>App: Shared parser → existing channel or DM destination
```

## Shared

`notifications/pushNotifications.ts` is the Gateway adapter for the four routes. It
sends the current in-memory bearer token, bounds every request to eight seconds,
validates `{"push_enabled": boolean}` responses, rejects non-canonical installation IDs
and invalid tokens before sending, and maps `404` to `unavailable`. A late response from
a replaced login is rejected. `parsePushNotificationTarget` accepts only the v1
`data` shapes with canonical lowercase UUIDs; anything else is ignored. Besides a
mention and a direct message it reads `call` and `call_ended` (call, conversation and
caller IDs) as one `call` target that opens the caller's conversation; see
[background ringing](private-calls.md#background-ringing).
`deletePushDeviceBeforeLogout` waits at most three seconds and never throws, because
Notifications also removes every device of a revoked session.

`usePushSettings` binds the account-wide **Notificaciones push** switch. It is hidden
without platform configuration or after a `404`. A failed write is reread before the
error is shown, because the change may already have committed. The switch never
changes unread, mention, mute or mode state.

## Web

Web has no push. The browser ships no service worker and no Firebase code, never
asks for notification permission, registers no device and shows no push switch, so
a user turns push on or off only from the Android app. Mentions and direct messages
reach a Web user through the in-app indicators and the notification centre, and an
incoming call rings only while a Discordia window is open.

A browser that enabled push before this removal keeps its old service worker and its
device row until the FCM token expires or the session is revoked, so it may still
show a notice for a while. Nothing in the client unregisters it.

## Android

- `expo-notifications` is configured as an Expo plugin with the monochrome app icon.
- `android.package` is pinned to `com.anonymous.discordiamobile`, the identifier Expo
  already generated from the slug for every installed build. Pinning it keeps upgrades
  installable over existing APKs and gives Firebase a stable package to register.
  Changing it would create a different app and require a new Firebase registration.
- `app.config.js` keeps `app.json` as the base and sets `android.googleServicesFile`
  from the build-time `GOOGLE_SERVICES_JSON` path only when it is present.
  `google-services.json` is ignored by Git. Without it `extra.pushNotifications` is
  false: the app asks for no permission and hides the switch. Set the variable for
  `expo prebuild`, the Gradle build and the development server (`expo start`).
- The local testing APK from Infra's `local-up.sh` includes push when Infra's
  optional `GOOGLE_SERVICES_JSON` names the file. It reaches the Docker builder only
  as a BuildKit secret and the build fails unless the APK contains `google_app_id`
  and `extra.pushNotifications`; see [Android backend integration](../apps/mobile/docs/backend-integration.md#push).
  The Firebase Android client values (including its API key) are compiled into any
  push-enabled APK by design; they identify the app and are not server credentials.
- After login the app creates the `discordia-activity` channel (high importance),
  requests the Android 13+ permission only while it is undetermined, registers the
  native FCM token (`getDevicePushTokenAsync`) and re-registers on token rotation.
  The installation ID is one UUID per installation in SecureStore.
- The foreground handler shows no banner, list entry or sound. Taps, including the
  last response after a cold start, open the existing channel route or select the DM
  author and open the direct destination. Each response is handled once and cleared.
- Logout deletes the installation before revoking the session. Native changes require
  a rebuilt APK; JavaScript updates cannot add the module or the Firebase file.

## Firebase project setup (team)

1. In the Firebase console, add Firebase to the existing Google Cloud project that
   Notifications uses for `FCM_SERVICE_ACCOUNT_BASE64`.
2. Register an Android app with package `com.anonymous.discordiamobile`. Download its
   `google-services.json`, keep it outside the repository and point
   `GOOGLE_SERVICES_JSON` at it when building the APK (for the local Docker APK,
   in Infra's `.env`).
3. Deploy Notifications with `PUSH_NOTIFICATIONS_ENABLED=true` only after the
   contract's rollout order; until then the routes return `404` and clients hide push.

## Verification

`npm run validate` covers Shared adapter/parser/hook tests, Android registration,
permission, tap handling, settings and logout order, plus the Web build and
Android/iOS exports. These use stubs for FCM and native modules. Acceptance with the
real Firebase project on an installed Android APK on a device is separate and must
cover: permission prompts and denial, background/closed delivery, foreground
suppression, notification taps for mentions and DMs, switch off on one device stopping
another, and logout stopping delivery.

App migrations: None. Dependency: `expo-notifications` 57.0.19 (Android). Environment
variables are listed above.
