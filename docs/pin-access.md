# Android device-bound PIN access

Android can enroll and use the Users-owned device PIN contract through Gateway.
Web does not offer this interaction. A PIN is an additional way to create the
ordinary Mobile session; it is not a separate session type and cannot create an
account.

## Ownership and request flow

```mermaid
sequenceDiagram
    participant Person
    participant Android
    participant SecureStore
    participant Gateway
    participant Users

    Person->>Android: Confirm numeric PIN while authenticated
    Android->>Gateway: POST /api/v1/users/me/pin-credentials + access token
    Gateway->>Users: Trusted authenticated request
    Users-->>Android: One opaque device credential
    Android->>SecureStore: Store credential and local account reference

    Person->>Android: Enter PIN after logout or restart
    Android->>SecureStore: Read opaque credential
    Android->>Gateway: POST /api/v1/users/sessions/pin<br/>{device_credential, pin}
    Gateway->>Users: Forward once without client identity
    Users-->>Android: Ordinary native session or authoritative error
```

Users owns enrollment, PIN verification, failed-attempt counters, lock duration,
account state and session creation. Gateway owns the exact public-route exception,
trusted-header replacement, request-size limit, IP rate limit and zero-retry policy.
Android calls only Gateway and never derives remaining attempts or lock expiry.

## Local security boundary

The opaque device credential uses the SecureStore key
`discordia.mobile-pin-credential`. The refresh session remains under
`discordia.mobile-session`. Keeping those records separate means refresh-token
rotation, logout and session cleanup do not silently remove the installation's PIN
binding.

The PIN is held only in the active form and request body. It is never written to
SecureStore, AsyncStorage, logs, metrics or documentation examples containing real
values. The access token remains in process memory. The stored account ID, email and
display name are presentation hints; the session identity returned by Users is the
authority, and Android rejects and revokes a successful PIN response whose user ID
does not match the stored binding.

SecureStore absence exposes only email/password login. Malformed local records,
including any record containing a `pin` field, are deleted. A confirmed full login
for another account retires the old local PIN binding. The login screen also offers
an explicit **Olvidar acceso por PIN en este dispositivo** action.

Users intentionally maps a wrong PIN, unknown credential, stale security version and
suspended account to the same `401 invalid_pin_credentials`. Android therefore keeps
the binding after `401`: deleting it would reveal policy and prevent Users from
counting repeated wrong attempts up to the fifth attempt. Corrupt storage is removed
locally, while a valid-looking neutral rejection can be removed explicitly or
replaced by enrollment from a valid full session.

## Accessible interaction

- Profile exposes **Configurar o cambiar PIN** under Security.
- Enrollment requires separate **PIN** and **Confirmar PIN** fields. Both use the
  numeric keyboard, retain 48 dp controls, carry distinct labels and accept 6–64
  ASCII digits.
- A matching acknowledged response is required before the UI says that setup
  succeeded. Pending submission disables edits and duplicate requests.
- Login offers PIN first only when SecureStore returns a valid binding. The account
  reference explains which local access will be used; it is not sent in the request.
- The form clears PIN digits after every login attempt. Errors and success use live
  regions, and controls remain reachable in reading order with enlarged system text.
- `423 pin_temporarily_locked` displays Users' `retry_at` value without calculating a
  local unlock decision, disables additional PIN submissions in that screen and keeps
  email/password login available.
- Missing, corrupt or unreadable SecureStore state falls back to email/password and
  never presents PIN login as available.

## Verification

`npm run validate` covers Shared contract parsing and state, duplicate admission,
Mobile SecureStore behavior, enrollment and login presentation, session/account
replacement, errors and lockout. An Expo export proves bundle generation only.

Installed-Android acceptance still needs a build configured with the integrated
Gateway and Users revisions. Verify enrollment, logout, PIN login, a wrong attempt,
the fifth-attempt lock, email/password fallback, force-stop/restart, app reinstall or
cleared storage, numeric keyboard, 200% text and TalkBack labels. Record no PIN,
device credential, refresh token or access token in evidence.
