# Google login contract

Users owns proof verification, linking and account creation. Gateway is the only
public backend entry point. [ADR 0011](adr/0011-google-login-and-account-linking.md)
records the security decisions; existing session contracts remain unchanged.

## HTTP

Both routes are public with respect to Discordia access tokens. Gateway strips
untrusted identity headers, limits their shared route to 10 requests/minute/IP
with node-local counters, and caps request bodies at 16 KiB.

1. `POST /api/v1/users/sessions/federated/google/challenges`, body `{}`:
   returns `201 {"challenge":"<43 Base64URL characters>","nonce":"<64 hex characters>"}`.
2. Give that nonce to Google's sign-in UI. Keep challenge and resulting ID token
   in memory only. No provider or session tokens belong in navigation URLs.
3. `POST /api/v1/users/sessions/federated/google` accepts `challenge`, `id_token`,
   `refresh_token_delivery` (`cookie` or `body`), and optional `link_password`.
4. Success returns `201` with the existing session response plus
   `user: {email, display_name}` from the local account. Cookie mode omits refresh
   from JSON; native mode returns refresh for platform secure storage.

All responses are non-cacheable. Browser Origin, when supplied, must exactly match
`AUTH_REFRESH_COOKIE_ALLOWED_ORIGINS`; cookie delivery always requires it.
Native body delivery requires no Origin. No existing session cookie authorizes
linking: a first link proves the existing account's password independently.

| Failure | Meaning |
| --- | --- |
| `401 invalid_federated_proof` | Invalid Google proof, expired/consumed attempt, wrong confirmation or inactive account |
| `409 federated_registration_required` | Google is not authoritative for this new email; use local registration, then link with its password |
| `409 federated_link_required` | Confirm existing Discordia password; the same unexpired attempt may be submitted explicitly with it |
| `409 federation_conflict` | Concurrent account creation won; start a new attempt |
| `503 federation_unavailable` | Google is disabled or its verification keys are unavailable; offer password login/recovery |
| `403 untrusted_origin` | Browser Origin is missing where required or is not allowed |
| `422 invalid_request` | Invalid or extra input fields; submitted values are not echoed |

An uncertain completion must never be automatically resent. The five-minute
challenge is single-use, and the server cannot reconstruct a lost refresh bearer.

## Setup and rollback

Google-only creation supports Gmail and verified Google Workspace addresses.
Other Google addresses require local registration before a first link. Local
password reset does not remove a Google link or sign that Google account out.

Run `alembic upgrade head` before this version. `0002_federated_identity` adds
federation; `0003_merge_identity_heads` joins it with the existing user-block
revision without rewriting either migration. Readiness expects that merged
revision and all required tables, even if Google login is disabled.
Existing password hashes, user IDs, profiles and sessions are preserved.

Set optional `GOOGLE_CLIENT_ID` in Users to a **Web OAuth client ID** from your
Google Cloud project. Empty disables Google login. Web uses `VITE_GOOGLE_CLIENT_ID`
and Android uses `EXPO_PUBLIC_GOOGLE_CLIENT_ID`; both must match that server audience.
Infra maps `USERS_GOOGLE_CLIENT_ID` to Users and the local Web/Android builds.
These IDs are public; there is no Google client secret in this flow.

Register the actual Web origins with Google and also in the Users origin allowlist.
For local Web tests, Google requires both `http://localhost` and
`http://localhost:18008` in its JavaScript-origin list. The Web runtime includes
Google's localhost referrer policy; public hosts retain origin-only cross-site
referrers. See [Google's setup](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid).
Keep the local Web and API hostnames equal (for example, `localhost:18008` and
`localhost:18006`), because HTTP development refresh cookies use SameSite=Lax.
Android uses the reachable LAN API address and its body/secure-store contract.

For Android, register an Android OAuth client in the same Google project using the
APK's actual application ID and signing certificate SHA-1. It is distinct from the
Web client ID used as the backend audience. A new APK is required for native changes.
No Firebase project, Google Services configuration file or paid sign-in SDK is needed.
iOS Google login is not enabled by this Android implementation.

Operational rollback clears the optional client IDs and rebuilds clients. Retain
the migration so existing passwordless users and sessions remain valid; Google-only
users can use email recovery to establish a password while delivery is enabled.
A structural downgrade removes provider links/challenges and refuses while any
null-password account remains.

## Checks

`tests/test_google_verification.py` verifies real signed proofs with disposable
keys at the provider boundary. `tests/integration/test_google_login_api.py` exercises
real Users HTTP, PostgreSQL, token issuance, linking, replay, refresh/logout,
suspension and first-password reset. Google key retrieval is replaced at the
external adapter in those tests; a real Google account and physical Android
acceptance remain separate checks requiring registered project configuration.
