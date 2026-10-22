# Two-factor authentication contract

Users owns TOTP secrets, recovery-code state, password-login challenges, and final
session creation. Clients consume these routes through Gateway; direct Users URLs are
only for local diagnostics and service tests. Gateway must protect the management
routes and expose only the agreed public session routes.

Every success and error response is `Cache-Control: no-store`. Passwords, TOTP seeds,
codes, challenges, access tokens, and refresh tokens must never be logged or included
in metrics and error details.

## Configuration

Apply Alembic migration `0005_two_factor_authentication`, then provide:

```dotenv
TWO_FACTOR_ENABLED=true
TWO_FACTOR_ENCRYPTION_KEY_ID=two-factor-key-v1
TWO_FACTOR_ENCRYPTION_KEY=<32 random bytes as unpadded Base64URL>
```

The encryption key is a Users-only server secret. It must not be the recovery-envelope
key, JWT key, a password, or a value shipped to clients. Disabling the runtime switch
does not alter stored rows; 2FA endpoints return `503 two_factor_unavailable`, and an
account already marked active cannot receive a password-only session.

## Authenticated management

Gateway supplies the current canonical `X-Discordia-User-Id`. Client-provided identity
headers are not trusted.

### Read state

`GET /api/v1/users/me/two-factor`

```json
{
  "enabled": true,
  "confirmed_at": "2026-10-22T12:00:00Z"
}
```

Pending setup reports `enabled: false` and `confirmed_at: null`.

### Start TOTP setup

`POST /api/v1/users/me/two-factor/totp` has no body and returns `201`:

```json
{
  "provisioning_uri": "otpauth://totp/Discordia%3Auser%40example.test?...",
  "expires_at": "2026-10-22T12:10:00Z"
}
```

The client may render the URI as a QR image and should also offer its standard manual
entry affordance. Starting again replaces only pending setup. Active 2FA returns
`409 two_factor_already_enabled`; explicit password-confirmed disable is required
before replacement.

### Confirm TOTP setup

`POST /api/v1/users/me/two-factor/totp/confirmation`

```json
{"code":"123456"}
```

Success returns `200` and the recovery list exactly once:

```json
{
  "recovery_codes": ["ABCD-EFGH-IJKL-MNOP-QRST-UVWX-YZ"],
  "confirmed_at": "2026-10-22T12:00:00Z"
}
```

Clients must ask the user to save all returned codes. Users cannot show them again.
An invalid code returns `401 invalid_two_factor_code`; missing, expired, or already
active setup returns `409 two_factor_setup_unavailable`.

### Disable

`DELETE /api/v1/users/me/two-factor`

```json
{"password":"current account password"}
```

Success returns `204`. A wrong or raced password returns
`401 invalid_current_password`; an account without active 2FA returns
`409 two_factor_not_enabled`. Existing sessions are intentionally preserved.

## Password and second-factor login

The existing `POST /api/v1/users/sessions` request is unchanged. For an active 2FA
account, correct email and password return `202` instead of `201`:

```json
{
  "two_factor_required": true,
  "challenge": "opaque-random-first-factor-proof",
  "expires_at": "2026-10-22T12:05:00Z"
}
```

The response never includes session credentials and does not set the refresh cookie.
The challenge retains the original `cookie` or `body` refresh-delivery choice and the
account security version proven by the password. A password reset, suspension, or
other security-version change requires a new password login.

Complete login with `POST /api/v1/users/sessions/two-factor` and exactly one factor:

```json
{"challenge":"opaque-random-first-factor-proof","totp_code":"123456"}
```

or:

```json
{"challenge":"opaque-random-first-factor-proof","recovery_code":"ABCD-EFGH-..."}
```

Success returns the existing `201 CreateSessionResponse` using the delivery bound to
the challenge. The challenge is single-use. A recovery code is consumed in the same
transaction as session creation, and a TOTP time counter cannot be accepted twice.

## Error taxonomy

| Status | Code | Meaning and client action |
| --- | --- | --- |
| `401` | `invalid_credentials` | Email/password or account state failed; no challenge or session exists. |
| `401` | `invalid_two_factor_challenge` | Challenge is malformed, unknown, expired, stale, or consumed; restart password login. |
| `401` | `invalid_two_factor_code` | The submitted TOTP/recovery code failed; allow another attempt on the same challenge. |
| `429` | `two_factor_attempts_exceeded` | Five failures consumed the challenge; restart password login. |
| `409` | `two_factor_already_enabled` | Disable before starting a replacement enrollment. |
| `409` | `two_factor_setup_unavailable` | Start a new pending enrollment. |
| `409` | `two_factor_not_enabled` | Refresh state before offering disable. |
| `503` | `two_factor_unavailable` | Outcome is uncertain or key material is unavailable; do not claim success. |
| `422` | `invalid_request` | Request shape, bounds, or exactly-one-factor rule failed. |

Clients may retry an ordinary `invalid_two_factor_code` while the challenge remains
valid. They must not automatically replay session creation after a timeout: refresh
credentials are returned only once, and an uncertain response requires restarting the
login flow rather than risking duplicate sessions.
