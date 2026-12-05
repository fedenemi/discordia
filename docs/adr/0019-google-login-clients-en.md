> English translation of [`0019-google-login-clients.md`](0019-google-login-clients.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0019: Platform Google proof, shared Discordia login

- Status: Accepted
- Date: 2026-10-20

## Context

People should be able to sign in to Discordia with a Google account on Web and
Android. The clients only need proof of Google identity, bound to a server
challenge: Users verifies it and returns a normal Discordia session, so Discordia
owns renewal and logout. Each platform has its own supported way to obtain a Google
ID token, and Android's legacy Google sign-in SDK is deprecated. Linking Google to
an existing local account needs care because local registration does not verify
mailbox ownership.

## Decision and reason

Web obtains ID tokens using Google's official Identity Services button and popup.
A small cancellable dialog supplies that button after the asynchronous server
challenge is ready, so popup access follows a fresh user click.
Android uses `react-native-nitro-google-signin` and its Nitro runtime to call
Credential Manager. It supports the server nonce without using the deprecated
legacy Android sign-in SDK or requiring a paid API.

Both platforms pass proof through the shared Gateway adapter. Users verifies it
and returns its normal session, plus local account presentation data. The shared
adapter handles first-link password confirmation and never automatically resends
an uncertain exchange. Our exchange keeps proof and challenge in memory only.
The Android SDK also caches the Google ID token in encrypted SharedPreferences;
we do not use that cache to restore Discordia sessions. The separate challenge
is never persisted, and a cached Google token alone cannot complete an exchange.

Web reuses its HttpOnly refresh cookie and presentation resolver. Android adopts
the returned session through the existing serialized SecureStore lifecycle.
Leaving the sign-in view retires the attempt; native route focus also bounds it.
Late provider results cannot authenticate a retired view. Temporary backgrounding
for Google's account picker does not itself cancel the attempt.
If cancellation happens during SecureStore writes or profile enrichment, the
serialized session owner clears the abandoned credentials before releasing its turn.

## Alternatives and consequences

A shared embedded browser would mix platform lifecycles and use an unsupported
Google WebView flow. Provider refresh tokens and Google API permissions are
unnecessary: we only need identity proof, then Discordia owns renewal and logout.

The first link requires the existing Discordia password because local registration
does not verify mailbox ownership. Recovery is the alternative; it can also set a
Google-only account's first password. The password form remains available after
provider failure. New Google-only signup supports Gmail/verified Workspace; other
Google addresses first use local registration. Discordia logout does not sign the device out of Google.

The optional public Web client ID must match Users on both platforms. Empty hides
the Google entry point. Android needs its actual package and signing SHA-1 registered
with Google and a native rebuild; Expo Go cannot supply this native module.
Android autolinking installs the two native packages; explicit Web client-ID
configuration avoids Firebase files and their Gradle plugin. iOS login is deferred.

The canonical account/session decision is
[Users ADR 0011](../../../discordia-users/docs/adr/0011-google-login-and-account-linking-en.md).

The browser exchanges proof from its original page, so the partitioned refresh
cookie belongs to that page's top-level site. A Gateway redirect callback could
establish it under another partition. Web follows Google's referrer-policy
requirement for localhost; public Nginx hosts keep `strict-origin-when-cross-origin`.
See [Google's browser setup](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid).
