> English translation of [`README.md`](README.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# discordia-users

Owns Discordia accounts, authentication, sessions, and user profiles.

Account and profile data share one service and one PostgreSQL database because
they form a single identity boundary and are read or changed together in common
flows. Profile capabilities belong in a dedicated module inside this service;
they are not a separate deployment or database.

See [Architecture](docs/architecture-en.md) before adding modules or cross-service
contracts.

## Requirements

- Python 3.13
- `uv` 0.12.5 or compatible
- PostgreSQL 17
- RabbitMQ 4 when recovery or session-revocation publication is enabled

## Setup

```bash
cp .env.example .env
uv sync --locked --all-groups
```

Before running locally, replace both password placeholders in `.env` with the
matching Users runtime and migration credentials provisioned through
[Infra setup](../discordia-infra/README-en.md#configuration). Keep `.env` ignored;
use separate credentials for integration tests.

Generate the local RS256 keypair once from Infra before starting Users:

```bash
(cd ../discordia-infra && bash scripts/prepare-users-auth-keypair.sh generate .secrets/auth/users)
```

The ignored private key is loaded only by Users. Its public half is reserved for
Gateway verification. See the [authentication decision record](docs/adr/0001-authentication-and-session-identity-en.md)
for token, session, rotation, and client-storage rationale.

Users performs Argon2id password hashes and checks in worker threads without holding
database resources. `AUTH_PASSWORD_VERIFY_CONCURRENCY` bounds their combined
memory-hard work per process; it protects local resources but does not replace Gateway
account/IP limits. The established variable name is retained for deployment compatibility.

Password-recovery request handling is disabled by default. Enabling
`RECOVERY_ENABLED` requires `RECOVERY_ENVELOPE_KEY_ID` and an unpadded-Base64URL
`RECOVERY_ENVELOPE_KEY` that decodes to exactly 32 bytes. Infra must provide the same
dedicated key to Notifications; never commit it or reuse an access-token signing key.
Enabled requests are limited to one accepted issuance per account per minute, create a
one-hour token, and return the same generic response for known, unknown, suspended, and
throttled accounts. Gateway/IP recovery rate limiting remains a separate edge policy.
See the [recovery request decision record](docs/adr/0004-password-recovery-request-acceptance-en.md)
for the token, concurrency, transaction, and cross-service rationale.

The application and readiness probe use the runtime identity configured through
`DATABASE_USER` and `DATABASE_PASSWORD`. Alembic uses the separate
`DATABASE_MIGRATION_USER` and `DATABASE_MIGRATION_PASSWORD` identity. Both share
`DATABASE_HOST`, `DATABASE_PORT`, and `DATABASE_NAME`. The example targets the
database port published by `discordia-infra`; Compose injects its internal address.
`HEALTH_READINESS_TIMEOUT_SECONDS` only controls the dependency probe deadline.

## Migrations

Apply migrations before starting the service:

```bash
uv run alembic upgrade head
uv run alembic check
```

Generate a revision after adding or changing models:

```bash
uv run alembic revision --autogenerate -m "change description"
```

## Run

```bash
uv run uvicorn app.main:app --host 127.0.0.1 --port 8000
```

The Docker environment is managed by the `discordia-infra` repository.
The direct URLs below are for local diagnostics and development; they bypass Kong.
Application clients must use the gateway.

| Endpoint | Local process | Docker Compose |
| --- | --- | --- |
| Liveness | `http://127.0.0.1:8000/livez` | `http://127.0.0.1:18000/livez` |
| Readiness | `http://127.0.0.1:8000/readyz` | `http://127.0.0.1:18000/readyz` |
| OpenAPI | `http://127.0.0.1:8000/docs` | `http://127.0.0.1:18000/docs` |
| Registration | `http://127.0.0.1:8000/api/v1/users` | `http://127.0.0.1:18000/api/v1/users` |
| Recovery request | `http://127.0.0.1:8000/api/v1/users/password-recovery-requests` | `http://127.0.0.1:18000/api/v1/users/password-recovery-requests` |
| Password reset | `http://127.0.0.1:8000/api/v1/users/password-resets` | `http://127.0.0.1:18000/api/v1/users/password-resets` |
| Login | `http://127.0.0.1:8000/api/v1/users/sessions` | `http://127.0.0.1:18000/api/v1/users/sessions` |
| PIN enrollment | `http://127.0.0.1:8000/api/v1/users/me/pin-credentials` | `http://127.0.0.1:18000/api/v1/users/me/pin-credentials` |
| PIN login | `http://127.0.0.1:8000/api/v1/users/sessions/pin` | `http://127.0.0.1:18000/api/v1/users/sessions/pin` |
| 2FA state | `http://127.0.0.1:8000/api/v1/users/me/two-factor` | `http://127.0.0.1:18000/api/v1/users/me/two-factor` |
| TOTP setup | `http://127.0.0.1:8000/api/v1/users/me/two-factor/totp` | `http://127.0.0.1:18000/api/v1/users/me/two-factor/totp` |
| 2FA login | `http://127.0.0.1:8000/api/v1/users/sessions/two-factor` | `http://127.0.0.1:18000/api/v1/users/sessions/two-factor` |
| Refresh | `http://127.0.0.1:8000/api/v1/users/sessions/refresh` | `http://127.0.0.1:18000/api/v1/users/sessions/refresh` |
| Logout | `http://127.0.0.1:8000/api/v1/users/sessions/current` | `http://127.0.0.1:18000/api/v1/users/sessions/current` |
| User blocks | `http://127.0.0.1:8000/api/v1/users/me/blocks` | `http://127.0.0.1:18000/api/v1/users/me/blocks` |
| Account suspension | `http://127.0.0.1:8000/api/v1/users/admin/{user_id}/suspensions` | `http://127.0.0.1:18000/api/v1/users/admin/{user_id}/suspensions` |

`POST /internal/v1/session-validations` is the internal Gateway contract and must not
be published as a client route. Cookie refresh/logout requires
`AUTH_REFRESH_COOKIE_ALLOWED_ORIGINS`;
native body-token operations do not use browser ambient authority.
HTTPS browser cookies are Secure, SameSite=None, and Partitioned so Web and Gateway
may use distinct Render hosts; local HTTP retains SameSite=Lax. Keep the exact
browser origin in the allowlist for the HTTPS deployment.
Render production requires the runtime-only `GATEWAY_SERVICE_CREDENTIAL` on both
client and session-validation routes. Kong injects it after stripping any
client-supplied value; liveness and readiness remain public.

## User blocks and private contact policy

Authenticated users manage only their own directed blocks through Gateway:

- `PUT /api/v1/users/me/blocks/{target_user_id}` creates a block and returns an
  empty `204`. Repeated and concurrent requests are successful no-ops. An unknown
  target returns `404`; blocking yourself returns `422`.
- `DELETE /api/v1/users/me/blocks/{target_user_id}` removes a block and returns
  `204`, including when the relation is already absent.
- `GET /api/v1/users/me/blocks/{target_user_id}` returns `{"blocked": true|false}`.
- `GET /api/v1/users/me/blocks` returns a newest-first page as
  `{"blocks": [{"user_id": "...", "blocked_at": "..."}], "next_cursor": "..."}`.
  `limit` defaults to 50 and is bounded to 1–100. A removed or foreign cursor
  returns `422`; clients restart from the first page.

The stored direction matters: if A blocks B, B may not initiate private contact
with A. The reverse direction is unchanged. Existing conversations are not deleted,
and this capability does not end calls or modify profiles. All public results are
non-cacheable and derive the relation owner from Gateway's canonical user header;
callers cannot supply another blocker ID.

Communications consumes `POST /internal/v1/contact-decisions` with
`{"initiator_user_id": "...", "recipient_user_id": "..."}` and receives only
`{"allowed": true|false}`. It is denied exactly when the recipient has blocked the
initiator. Account existence, conversation admission, message history and call state
remain with their owning services. This route is not a client API and uses the
separate `INTERNAL_SERVICE_CREDENTIAL` in `INTERNAL_SERVICE_AUTH_HEADER`, defaulting
to `X-Service-Authorization`. Production startup requires that credential; local
empty configuration relies on network isolation.

Migration `0002_user_blocks` adds an empty table, so it needs no data backfill and
does not rewrite existing account rows. It grants the runtime role only `SELECT`,
`INSERT`, and `DELETE`. Downgrading drops all block relations and is therefore
data-destructive. The contract and direction rationale are recorded in
[ADR 0010](docs/adr/0010-directed-user-blocks-en.md).

## Password-login lockout

Users counts consecutive wrong passwords per account. The fifth one locks password
login for that account for 15 minutes; during the lock even the correct password is
rejected. A correct password outside a lock clears the count, and so does a password
reset. Every rejection is the same non-cacheable `401 invalid_credentials`, so the
response never says whether the account exists or is locked. Google and device PIN
sign-in are not affected by this lock.

This is the per-account half of login rate limiting; Gateway applies the per-IP half.
Apply the one new migration `0012_password_login_lockout` before starting this
version: readiness requires that revision. It adds two columns to `users`, rewrites
no rows and needs no new grant, environment variable or dependency. Downgrading
drops the columns and any active lock. The rule, its alternatives and the accepted
cost (anyone who knows an email can keep its password login locked) are in
[ADR 0015](docs/adr/0015-per-account-password-login-lockout-en.md).

## Device-bound PIN access

An authenticated native client enrolls one installation with
`POST /api/v1/users/me/pin-credentials` and `{"pin":"123456"}`. PINs contain only
6–64 ASCII digits. Users rechecks that the account is active, stores protected
verifier material, and returns a 43-character `device_credential` once. The client
must keep that credential in platform secure storage; it is not a public device ID
and must not be logged, synchronized, or placed in ordinary application storage.
Calling enrollment again creates another independent installation credential; device
listing and remote removal are outside DIS-323.

`POST /api/v1/users/sessions/pin` accepts the device credential and PIN and returns
the existing native session response, including a response-body refresh token. It
does not accept email or password. A different installation has no credential and
therefore cannot use the PIN. This is possession-based device binding, not hardware
attestation: a platform compromise that copies both values can impersonate that device.

Users stores only SHA-256 of the random device credential and Argon2id of an
unambiguous combination of credential and PIN. Five consecutive wrong attempts lock
that credential for 15 minutes. The fifth and later attempts return non-cacheable
`423 pin_temporarily_locked` with `retry_at`, directing the client to full
email/password authentication. Earlier failures, unknown credentials, changed account
security state, and suspended accounts return the same `401 invalid_pin_credentials`.
A successful attempt clears prior failures. Password reset or another account-wide
security-version change invalidates credentials enrolled under the old version.

These routes are Users contracts. Gateway exposure/rate limits and Android secure
storage/UI belong to later DIS-19 subissues; until those are integrated, the direct
URLs are for diagnostics and service tests only. No new environment variable or
dependency is required. The security and concurrency rationale is in
[ADR 0012](docs/adr/0012-device-bound-pin-authentication-en.md).

## TOTP two-factor authentication

An authenticated user starts a ten-minute pending enrollment with
`POST /api/v1/users/me/two-factor/totp`. Users returns an `otpauth://` provisioning
URI; Web or Android renders the QR image. The seed remains encrypted in PostgreSQL
and does not affect login until `POST /api/v1/users/me/two-factor/totp/confirmation`
accepts a current six-digit code. Confirmation activates TOTP and returns ten random
recovery codes exactly once. Only their SHA-256 digests remain in the database.

When 2FA is active, a valid email/password request to `POST /api/v1/users/sessions`
returns `202` with a five-minute opaque challenge and no access or refresh credential.
`POST /api/v1/users/sessions/two-factor` accepts that challenge with exactly one TOTP
or recovery code. Success consumes the challenge and creates the ordinary session in
one transaction. Recovery-code consumption is part of that transaction, and the last
accepted TOTP counter prevents replay. Five wrong codes consume the challenge and
require a fresh password login. Existing sessions are not revoked when 2FA is enabled
or disabled.

`DELETE /api/v1/users/me/two-factor` requires the current password and removes the
configuration, remaining recovery codes, and outstanding challenges. Configure
`TWO_FACTOR_ENABLED`, `TWO_FACTOR_ENCRYPTION_KEY_ID`, and a dedicated 32-byte
Base64URL `TWO_FACTOR_ENCRYPTION_KEY` before exposing these routes. Never reuse the
recovery envelope or JWT key. Apply migration `0005_two_factor_authentication`; its
downgrade destroys every 2FA configuration and recovery code. The complete request,
response, and error contract is in [Two-factor authentication](docs/two-factor-authentication.md),
with security rationale in [ADR 0013](docs/adr/0013-totp-challenges-and-recovery-codes-en.md).

## Administrative account suspension

`POST /api/v1/users/admin/{user_id}/suspensions` suspends one existing account.
It has no request body and returns an empty `204` when the account was suspended or
was already suspended. Application clients, including Backoffice, must call this
route through Gateway; the direct Users URLs above are for local diagnostics and
development only, and the private Users port is not a client API.

Gateway validates the caller's current session, removes client-supplied identity
headers, and supplies the canonical identity and staff context to Users. Users still
authorizes the staff flag before looking up the target, so an authenticated non-staff
caller receives `403 staff_required` without learning whether that account exists.
Missing, ambiguous, or non-canonical Gateway identity context receives `401`;
an authorized staff caller receives `404 account_not_found` for an unknown target;
and an invalid target UUID receives the standard safe `422 invalid_request` response.
Every response is `Cache-Control: no-store`.

The first successful transition sets the target status to `suspended`, advances its
security version once, records a staff-attributed audit action, revokes every active
session with reason `suspension`, and creates one existing-format
`users.session_revoked.v1` outbox row for each session that changed. These writes
commit together. Repeated and concurrent suspension requests are idempotent: they
return `204` without another version advance, audit action, revocation, or event.
The synchronous Gateway session check rejects old credentials after the commit; the
outbox publisher later asks Communications to evict already-open sockets and may be
delayed while RabbitMQ is unavailable.

An enabled recovery request accepts `{"email":"learner@example.com"}` and always
returns HTTP `202` with a generic message for valid input. Users stores only the
SHA-256 token hash. Recipient and bearer plaintext are sealed in memory using the
version-one AES-256-GCM contract maintained by Notifications, and the reset row plus
protected outbox intent commit atomically. When `RECOVERY_PUBLISHER_ENABLED` is true,
a bounded background worker publishes that durable work to RabbitMQ with mandatory
routing and publisher confirms. Broker failures are recorded and retried without
failing the request API; confirmed or expired work has its protected bytes erased.
Gateway does not yet expose this as an unauthenticated application route or apply its
recovery-specific edge limit. The direct URLs above are therefore only for diagnostics
and tests until that integration is completed.

Request acceptance and publication are independent switches so already accepted work can
drain while new recovery requests are disabled. RabbitMQ host, port, runtime credential,
virtual host, connection timeout, and publish-confirm timeout use the documented
`RABBITMQ_*` variables in `.env.example`. DIS-114 owns enabling and mapping them in the
deployed Compose flow. The publication transaction, duplicate window, retry schedule,
expiry behavior, and session boundary are explained in
[ADR 0007](docs/adr/0007-recovery-outbox-publication-en.md).

When `SESSION_REVOCATION_PUBLISHER_ENABLED` is true, a separate bounded worker claims
only `users.session_revoked.v1` rows and retries them until RabbitMQ confirms routing.
This asynchronous path closes WebSockets that were authenticated before logout; new
HTTP requests and handshakes are rejected synchronously by current-session validation.

Password-reset consumption remains available independently of new-request issuance so an
already-issued one-hour link is not invalidated by disabling delivery. The client submits
the reset ID, 43-character bearer, new password, and confirmation to
`POST /api/v1/users/password-resets`. A successful non-cacheable `204` consumes the link,
changes the password, advances the account security version, and revokes every existing
session without creating a replacement login. Expired, revoked, consumed, unknown, and
mismatched links share one `400 invalid_recovery_link` result. See the
[password-reset decision record](docs/adr/0006-password-reset-consumption-en.md) for the
transaction, concurrency, error, and session-invalidation rationale.

## Administrative user listing

Staff uses `GET /api/v1/users/admin` through Gateway. Users authorizes global
staff before querying accounts; community roles do not grant this capability.
Gateway validates the current session and supplies canonical identity headers.
Direct public deployments require the existing `GATEWAY_SERVICE_CREDENTIAL`;
local runtimes without it must retain network isolation.

Query parameters:

- `q`: optional literal email **or** display-name prefix, case-insensitive, with
  surrounding whitespace removed. Maximum length is 254 characters. Empty input
  lists all accounts. `q=ada` matches `Ada Lovelace` or `ada@example.test`, but
  `q=lovelace` does not match that name. `%`, `_`, and backslash are literal.
- `status`: optional `active` or `suspended`; combined with the search prefix.
- `limit`: default 50, minimum 1, maximum 100.
- `cursor`: the UUID returned as `next_cursor` from the previous page.

The response is `{"users": [...], "next_cursor": "<UUID>"}`. Each summary contains
only `id`, `email`, `name`, `status`, and `created_at`. It never includes passwords,
sessions, recovery data, security versions, or audit history. Results use descending
creation time and UUID; there is no total count. The final page has
`next_cursor: null`; no matches returns `users: []`.

Restart pagination after changing `q` or `status`. An unknown cursor, or an anchor
that no longer matches because of a profile rename or account-state change, returns
`422`. Each read reflects current committed data; pages do not freeze a cross-request
snapshot. Missing/ambiguous identity returns `401`, non-staff returns
`403 {"detail": "Platform staff required"}`, and stale cursors return
`422 {"detail": "Invalid user list cursor"}`. Invalid/unknown query parameters use
Users' scrubbed `422 invalid_request` response. Success and expected errors use
`Cache-Control: no-store`.

Existing account creation/status and email/name prefix indexes support this contract.
No new migration, environment variable, dependency, or Gateway route is required.
Backoffice consumes the API in DIS-244; suspension remains separate work in DIS-237.

Verify real login, filters, paging, forged-header rejection, loss of staff authority,
logout and suspended-actor rejection with this isolated runner:

```bash
bash tests/integration/assert-admin-users-flow.sh
```

It builds real Users and Gateway, uses disposable databases and dynamic ports,
and removes only its own stack. It also verifies reactivation with fixture-only
suspension, old access/refresh rejection and a fresh login/profile. PostgreSQL cases run under
`RUN_POSTGRES_INTEGRATION_TESTS=1` with the existing integration fixtures.

## Staff investigation dossier

Staff reads the Users part of an investigation dossier with
`GET /api/v1/users/admin/{user_id}` through Gateway. The response contains:

- `account`: the directory summary (`id`, `email`, `name`, `status`, `created_at`);
- `activity`: `start_date`/`end_date` for the last 30 inclusive UTC days ending today,
  the distinct `active_days` in that window (newest first) and `tracking_started_at`.
  Days before tracking started are unknown, not inactive;
- `account_actions`: the newest 20 platform actions (`suspended`, `reactivated`,
  `staff_granted`, `staff_revoked`) with `origin`, nullable `actor_user_id`, the
  actor's current display name and `created_at`, plus `more_account_actions`.

Users authorizes staff before looking up the target: missing/ambiguous identity
returns `401`, non-staff `403 {"detail": "Platform staff required"}`, an unknown
account `404 {"detail": "Account not found"}` and a malformed UUID the scrubbed
`422 invalid_request`. Every response is `Cache-Control: no-store`. Security
versions, reasons, sessions and credentials are never returned. Activity days only
say that a validated request or sign-in happened that day. Server memberships,
reports and community moderation come from Servers; Backoffice composes them.
No migration, environment variable, dependency or Gateway route is added.

## Administrative account reactivation

Staff sends `POST /api/v1/users/admin/{user_id}/reactivations` through Gateway;
no request body is required. Users reuses the trusted administrative identity
and authorizes global staff before looking up the target account. A community
role does not grant this capability. Existing protected Gateway routing covers
this endpoint without configuration changes.

Success returns a non-cacheable `204` with no body, including when the account
is already active. Missing/invalid identity returns `401`, non-staff returns
`403 {"detail": "Platform staff required"}`, an authorized unknown target returns
`404 {"detail": "Account not found"}`, and an invalid UUID returns the existing
scrubbed `422 invalid_request`. These responses use `Cache-Control: no-store`.

For a suspended account, one account-first locked transaction restores `active`,
advances the security version, updates the account timestamp and records a staff
`reactivated` action at the new version. It also revokes any remaining unrevoked
sessions with the existing `suspension` reason and writes a standard
`users.session_revoked.v1` outbox event per newly revoked session. Existing
revocation timestamps and reasons are preserved. All writes commit or roll back
together. The existing publisher delivers these events when enabled.

Old access tokens and refresh credentials remain invalid; reactivation does not
create a session. The user must log in again before accessing their profile.
Repeated or concurrent reactivation of an active account does not change its
version, audit or sessions, including a new login created after reactivation.
No migration, dependency or environment variable is added. Suspension itself
and the Backoffice confirmation UI remain separate capabilities.

## Granting platform staff

Registration always creates non-staff accounts and every administrative route
requires a staff caller, so the first Backoffice account cannot be created through
the API. An operator promotes an **already registered** account with one command.
For a local process it reads the migration settings from the `.env` created in
[Setup](#setup):

```bash
uv run python -m app.modules.identity.administration.grant_staff learner@example.com
```

Local Compose stack (from `discordia-infra`, with the stack built from this version
and running). The one-off migration job already carries the right settings:

```bash
docker compose run --rm --no-deps users-migrations \
  python -m app.modules.identity.administration.grant_staff learner@example.com
```

Production is run the way production migrations are applied: from a trusted
workstation with a checkout of the deployed Users revision. Export `DATABASE_HOST`,
`DATABASE_PORT`, `DATABASE_NAME`, `DATABASE_MIGRATION_USER`,
`DATABASE_MIGRATION_PASSWORD` and `DATABASE_RUNTIME_ROLE` for the deployed database,
exactly as for `uv run alembic upgrade head`, and run the first command. Export all
six: exported variables override a local `.env`, and a missing one would silently
fall back to its local value. Never write these values into a committed file, a
ticket or a chat.

The command connects with the migration identity, not the runtime one. The grants
of the initial migration would also let the runtime role do these writes, so this
is not a database-enforced boundary. The migration settings are used because they
are what an operator already holds, and they are complete with those six variables;
the runtime settings would additionally require the signing key and the other API
secrets. The API never runs this code: it is not a route and not a startup step.

What one successful grant does, in a single transaction that locks the account
first (the same order as login, refresh, suspension and reactivation):

- sets `users.is_staff`, advances the security version and updates the timestamp;
- appends a `staff_granted` account action with origin `bootstrap` and no actor,
  which the staff investigation dossier lists like any other action;
- revokes the account's open sessions with reason `staff_change` and writes one
  `users.session_revoked.v1` outbox row per revoked session.

**The account must sign in again.** Session validation reads `is_staff` from the
account on every request and no token carries it, but the grant deliberately ends
the sessions opened before it, so earlier access and refresh credentials stop
working. The next login returns `is_staff: true`.

The command is idempotent: an account that is already staff is reported and left
untouched (no new version, action, revocation or event), and two concurrent runs
record one transition. A suspended account can be granted staff but still cannot
sign in until it is reactivated; the output says so. Output names the account by
UUID only and never prints the email, database address or credentials.

| Exit code | Meaning |
| --- | --- |
| `0` | Staff granted, or the account was already staff |
| `1` | No account is registered with that email; nothing changed |
| `2` | Missing email argument, or missing/invalid `DATABASE_*` settings (names are listed) |
| `3` | The database was unreachable, rejected the login or timed out on the account lock; run it again |

There is no command to revoke staff. No migration, dependency or environment
variable is added.

## Public profiles (DIS-24)

Authenticated `GET /api/v1/users/{target_user_id}/profile` returns exactly
`user_id`, `name`, nullable `avatar`, and `description`. Any current authenticated
account may read an explicit target; no shared community is required. Unknown
and suspended targets produce the same non-disclosing404. Dependency failure is
503, not evidence that a target is unavailable. Controlled responses are
`Cache-Control: no-store`. Email, registration, custom status, manual activity
preference, credentials and messages are excluded from the projection.

Users owns only identity/photo/description and active-account availability.
Servers owns current communities in common; Communications owns effective
presence. The client combines those contracts without a Users-to-Servers call,
new projection or profile write. See [ADR0014](docs/adr/0014-public-profile-visibility-en.md)
and the [canonical contract](../discordia-infra/docs/contracts/public-profile-v1.md).
This change adds zero migrations, environment variables or dependencies.

`bash tests/integration/assert-public-profile-flow.sh` builds disposable real
Users/Servers/Gateway services, checks session enforcement, minimal fields,
mutual membership/leave/rejoin and suspension parity, and removes its own stack.
Set `DISCORDIA_INFRA_ROOT`, `DISCORDIA_SERVERS_ROOT` and `DISCORDIA_GATEWAY_ROOT`
only to select sibling test sources. Unused service DNS names resolve to a
fixture echo; this does not prove messaging, media, providers or device UI.

## Profiles and avatar uploads

Authenticated `POST /api/v1/users/profile-names` accepts `{"user_ids": ["<UUID>"]}`
with 1–50 entries, including duplicates. It returns a JSON list of only
`{"user_id": "<UUID>", "name": "<current name>", "avatar": null, "custom_status": ""}` summaries, once per known ID in
first-requested order. Unknown IDs are omitted; all unknown returns `[]`.
Invalid/empty/oversized batches and extra fields receive a safe 422 response.
Responses use `Cache-Control: no-store`.

Names, custom statuses and nullable avatar URLs are visible to any account with a currently valid Gateway-authenticated
session, including accounts without a shared channel. This route does not reveal
voice presence or grant channel access; Communications/Servers own those checks.
Use user IDs from authorized presence, not temporary participant or session IDs.
The additive `avatar` field is the current stored image URL or `null`; existing
name-only clients may ignore it. No image bytes, descriptions, emails or registration
dates are returned by this summary operation. There is no name search. See
[ADR 0009](docs/adr/0009-authenticated-profile-name-lookup-en.md).

From this repository, `bash tests/integration/assert-profile-names-flow.sh`
builds an isolated Compose stack and checks lookup using a real admitted voice
participant's user ID, cross-account visibility, renamed profiles, batch limits,
forged identity and rejection after logout. It requires Docker and the sibling
Infra, Gateway, Servers and Communications checkouts. It uses disposable test
credentials and cleans up its own stack without changing existing deployments.

Local Infra Compose provides a small image origin for avatar testing without a
Cloudinary account. It sends uploads through `CDN_UPLOAD_URL` with the runtime-only
`CDN_UPLOAD_CREDENTIAL` and persists browser URLs under `CDN_PUBLIC_URL`. All three
must be configured together; the public URL must be loopback HTTP or match the
exact non-secret `CDN_ALLOWED_LAN_IPV4` local testing address supplied by Infra.
This optional setting defaults to blank; it does not discover adapters inside
the service. Production rejects both the LAN opt-in and the local origin.
A direct Users process with no storage configuration can
still edit profile text but cannot upload an avatar. Complete Cloudinary credentials
take precedence over the local origin when both are supplied.

Gateway-authenticated `GET /api/v1/users/me/profile` returns `name`, `avatar`,
`description`, `custom_status`, and `registered_at`. `PATCH` at the same path accepts multipart
fields `name`, `description`, `custom_status`, and `avatar`. Omitted fields remain unchanged;
empty descriptions clear the bio, and empty/whitespace names are rejected.
Names are trimmed and limited to 100 characters; descriptions allow 500. Null
characters are rejected. An empty PATCH returns the existing profile unchanged.

Custom status is trimmed and limited to 64 Unicode code points (not UTF-16 units).
An omitted `custom_status` preserves it; empty/whitespace clears it. No configured
status is the empty string in own and cross-account summaries. It is plain text,
independent of online/away availability, with no expiration or live profile event.
Clients apply their own saved result immediately and refresh others on view
entry/focus. Older clients ignore this additive field; new clients tolerate its
absence on older backends.

Apply the one new migration `0007_custom_status` and deploy Users before clients.
Existing profiles and older writers default to an empty status. Readiness requires
this revision. No new environment variables or tables are needed. Roll back the
application before downgrading this column; downgrade discards saved statuses.

Avatars must decode as JPEG, PNG, or WebP, match the declared MIME type, fit
5 MiB, and contain at most 16 megapixels. Invalid input returns 422 without any
profile write. Missing profiles return 404 and provider failures return a safe
502. Responses are non-cacheable. This endpoint does not accept a target user ID.

Set all three `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and
`CLOUDINARY_API_SECRET` for a direct local Users process. For Compose, use the
`USERS_CLOUDINARY_*` names in Infra's ignored `.env`. Leaving them blank in
Compose selects the local image origin; partial credentials fail startup.
Never expose these secrets to clients. The SDK has a two-second socket timeout
and two concurrent upload slots per process. No external upload is retried
implicitly. Real provider access is not needed by CI.

See [profile update decisions](docs/adr/0008-profile-updates-and-avatar-storage-en.md)
for concurrent writes, immutable uploads, and retained provider assets.

## Tests

```bash
uv run ruff check .
uv run ruff format --check .
uv run pytest --cov=app --cov-report=term-missing
```

Run the PostgreSQL integration test after starting the test environment from
`discordia-infra/compose.test.yaml`:

```bash
RUN_POSTGRES_INTEGRATION_TESTS=1 SKIP_POSTGRES_SCHEMA_RESET=1 uv run pytest tests/integration
```

With the isolated RabbitMQ test service running, verify the real producer route as well:

```bash
RUN_POSTGRES_INTEGRATION_TESTS=1 SKIP_POSTGRES_SCHEMA_RESET=1 \
RUN_RABBITMQ_INTEGRATION_TESTS=1 \
TEST_DATABASE_ENV_FILE=../discordia-infra/.env.test \
uv run pytest tests/integration/test_recovery_rabbitmq.py
```

## Google login

Optional Google login reuses the normal session lifecycle. Configure the public
`GOOGLE_CLIENT_ID`, apply migration `0002_federated_identity`, and register client
origins/package signing information with Google. A first link to an existing
account requires its Discordia password; email recovery can also establish a
Google-only account's first password. See the [HTTP contract and setup](docs/google-login.md)
and [short decision record](docs/adr/0011-google-login-and-account-linking-en.md).

## Global activity metrics

Staff reads `GET /api/v1/users/admin/metrics?start_date=YYYY-MM-DD&end_date=YYYY-MM-DD`
through Gateway. Users unions successful session creation with unique validated
user/day rows and counts distinct people over the entire interval. Every successful
sign-in also materializes its activity day in the same transaction, so credential
cleanup preserves participation history. HTTP validations and WebSocket handshakes
count, not a continuing idle socket.

Apply migration `0006_global_activity_metrics` with old processes drained before
starting this image. It adds empty activity/coverage tables, a global sign-in time
index, insert/select-only activity grants and read-only coverage. Readiness requires
the new revision, objects and stored coverage. History is not backfilled; partial
periods are explicit and a destructive downgrade is refused.

Optional `DATADOG_SITE` / `DATADOG_API_KEY` enable five-minute daily gauges. Users alone
accepts `DATADOG_EMBED_BASE_URL` / `DATADOG_EMBED_CREDENTIAL` as a complete optional pair
for `GET /api/v1/users/admin/metrics/datadog-embed`. Credentials remain server-only;
signed single-use URLs are non-cacheable and must never be logged or persisted.
The [shared contract](../discordia-infra/docs/contracts/global-metrics-v1.md) and
[Datadog setup](../discordia-infra/docs/observability/datadog.md) define coverage,
configuration, provider limitations, rollout and integrated acceptance.

Global activity history is forward-only. Use `SKIP_POSTGRES_SCHEMA_RESET=1` when
reusing a provisioned isolated test database; CI does the same after migration checks.
For a fresh test schema, recreate only the disposable Infra test database instead
of downgrading retained metric history. Never reset a deployed database for testing.

## Internal recipient existence

Communications calls `POST /internal/v1/account-existence` with
`{"user_id":"<UUID>"}`. It returns only `{"exists":true}` or `{"exists":false}`,
including existence for suspended accounts. The internal middleware requires the
existing `INTERNAL_SERVICE_CREDENTIAL` in `INTERNAL_SERVICE_AUTH_HEADER`, default
`X-Service-Authorization`, before input parsing. Unlike the legacy local block
query, this route rejects an empty configured credential. It is not exposed through
Gateway, grants no contact permission and returns no profile/account attributes.
Responses are non-cacheable; malformed/extra fields receive safe 422 errors.
No new Users migration, dependency or environment variable is added. Verify with
`.venv/bin/pytest tests/test_account_directory.py`; the Communications isolated DM
runner also exercises this contract against real account persistence.

## Activity preference

`GET /api/v1/users/me/profile` returns the authenticated account's
`activity_preference`. The existing multipart PATCH accepts `automatic`,
`do_not_disturb`, or `invisible`; omission preserves the current value and empty,
`null`, or unknown text is rejected. This preference is independent of custom status
and is never included in `profile-names`. It does not change notification behavior.

Trusted services use `POST /internal/v1/activity-preferences` with a `user_ids` array
of 1–50 UUIDs. The response is an array of existing profiles containing `user_id`,
`activity_preference`, and decimal-string `activity_preference_version`. The existing
internal service credential protects this endpoint. It is not a client route.

Every actual preference change increments its own revision and commits an outbox row
in the same profile transaction. When RabbitMQ credentials are configured, a worker
publishes `users.activity_preference_changed.v1` to `discordia.events` in batches of
10 with persistent retries, woken by the committed insert rather than by a poll. An HTTP success confirms the
commit, not socket delivery. Broker confirms do not guarantee consumer processing;
duplicates and out-of-order events are possible. Communications must query Users at
startup and after interruptions, tolerate duplicates, and ignore stale revisions.
Deploy its queue and binding before enabling this publisher.

Apply migration `0008_activity_preference` before starting this version. Defaults keep
older profile writers compatible, but older readiness probes reject the new revision.
Prefer forward repair after use: downgrade rejects non-default preferences, advanced
revisions, and retained preference events. No new environment variables are needed.
The shared contract and rollout sequence are in Infra's
[activity preference contract](../discordia-infra/docs/contracts/activity-preference-v1.md).

To run the focused PostgreSQL, authenticated internal HTTP, and RabbitMQ recovery
checks with disposable dependencies and dynamically allocated ports:

```bash
bash tests/integration/assert-activity-preference-flow.sh
```

## Declared platform status

Users owns a separate `platform_status` module and retained PostgreSQL incidents.
Current authenticated accounts read; current platform staff publish and resolve.
Apply `0009_platform_incidents` before starting this version; readiness expects that
head. Runtime cannot delete incidents; rollback preserves retained records.

## Live cues to connected clients

Revision `0011_live_dispatch` lets `identity_outbox` hold `users.live_dispatch.v1`
rows (it only widens the event-type check). Users writes one in the same
transaction as the change it announces, and `app/modules/live` publishes it to
`discordia.events`; Communications relays it over the session socket
(`discordia-infra/docs/contracts/realtime-gateway-v1.md`).

| Client event | Written when | Audience | Data |
| --- | --- | --- | --- |
| `user.profile.updated` | name, description, avatar or custom status is edited | everyone | `user_id` |
| `user.blocks.changed` | the account blocks or unblocks someone | the blocker's own sessions | none |
| `platform.status.changed` | an incident is first published or first resolved | everyone | none |

Every cue tells clients to read again through the existing endpoints; none
carries state, so visibility rules stay in those reads and a lost or repeated
cue cannot leave wrong data on screen. The blocked account is never told. Live
rows are published without mandatory routing, deleted once RabbitMQ confirms
them, and dropped after five failed attempts, because a late cue is old news
and clients re-read on reconnection. Apply `0011_live_dispatch` before starting
this version: readiness expects that head. The downgrade deletes pending live
rows and restores the previous check.

## Outbox wake-on-commit

Revision `0010_outbox_notify` adds a statement-level `AFTER INSERT` trigger on
`identity_outbox` that calls `pg_notify('identity_outbox', '')`. PostgreSQL delivers
the notification only when the inserting transaction commits. One dedicated
connection per process listens for it (`app/db/outbox_wake.py`) and wakes the
recovery, session-revocation and activity-preference publishers, so an event leaves
right after its commit and an idle process issues no periodic outbox query.

The notification is a hint, not the record of work: the outbox table stays the
source of truth. Publishers also wake on every (re)connection of the listener, for
a retry they scheduled themselves, and on a safety sweep.
`RECOVERY_PUBLISHER_POLL_INTERVAL_SECONDS` and
`SESSION_REVOCATION_PUBLISHER_POLL_INTERVAL_SECONDS` now set only that sweep
(default 30 seconds); a deployment that still sets them to `1` keeps polling every
second. Apply `0010_outbox_notify` before starting this version: readiness expects
that head and the enabled trigger. The downgrade drops only the trigger and its
function. No new environment variable or dependency is required.

The [shared contract](../discordia-infra/docs/contracts/platform-status-v1.md) records the flow, retry semantics,
status precedence and coordinated rollout. No environment variables are added.

## Observability

### Logs

The process writes one JSON object per line on standard output, including
Uvicorn's server and access lines:

```json
{"timestamp": "2026-12-04T12:00:00.123Z", "level": "INFO", "logger": "app.modules.identity.sessions.router", "message": "Password login succeeded", "service": "users", "request_id": "6f1f6a0e-5f0b-4a53-9c57-0f0d2a8f6b11", "user_id": "0b0e3a4c-7f55-4c0e-9d41-2f6f6f0f8a10", "session_id": "c1b6a6f2-3f0a-4f3e-8a55-7d0f4b2e9a77"}
```

`timestamp` (UTC), `level`, `logger`, `message` and `service` (`users`) are always
present. `request_id` appears while a request is handled, `trace_id` and `span_id`
while a trace span is active, and `exception` holds a traceback. Other members are
identifiers added by the log call.

| Variable | Default | Meaning |
| --- | --- | --- |
| `LOG_LEVEL` | `INFO` | Lowest level written by Users' own code: `DEBUG`, `INFO`, `WARNING` or `ERROR`, in any letter case. Any other value stops the process at start. |

Levels mean: `ERROR` a failure that prevented the operation, `WARNING` an anomaly
the service worked around (an unreachable provider, a lost listener connection),
`INFO` an action a user or the system started (registration, login outcome,
refresh, logout, recovery, second factor, suspension), and `DEBUG` technical
context at the outbox listener, RabbitMQ, Google and avatar-storage boundaries.
`LOG_LEVEL` governs `app.*` loggers only. Libraries stay at `WARNING` and Uvicorn
at `INFO` even with `LOG_LEVEL=DEBUG`, because their debug output is not reviewed
for personal data.

Logs never contain email addresses, passwords, tokens, codes, recovery links,
credential headers or request bodies: log calls pass identifiers (UUIDs) and
outcomes only. Access lines are written without the query string and without the
peer address.

### Request correlation

Users reads `X-Request-ID` (set by Kong's `correlation-id` plugin), binds it to
every log line of that request and returns it in the `X-Request-ID` response
header. A missing, repeated or malformed value (anything other than 8 to 128
letters, digits, `.`, `_` or `-`) is replaced by a new UUID. Events are published
later by background workers and do not carry the request identifier; the
`event_id` logged by the request and by the publisher (at `DEBUG`) joins the two.

### Tracing

OpenTelemetry tracing is off unless `OTEL_EXPORTER_OTLP_ENDPOINT` is set in the
process environment (not in `.env`). When off, no exporter, thread or library
patch is created. When on, spans are exported with OTLP over HTTP for inbound
requests (except `/livez` and `/readyz`), SQL statements (text with placeholders,
never values), outbound HTTP through `httpx`, `urllib3` and `urllib`, and RabbitMQ
publication. Request query strings are removed from spans. The names are the
standard OpenTelemetry ones and the SDK reads them itself:

| Variable | Default | Meaning |
| --- | --- | --- |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | unset (tracing off) | Base URL of an OTLP/HTTP collector. |
| `OTEL_EXPORTER_OTLP_HEADERS` | unset | Collector authentication headers. Secret. |
| `OTEL_SERVICE_NAME` | `discordia-users` | Service name on exported spans. |
| `OTEL_TRACES_SAMPLER`, `OTEL_TRACES_SAMPLER_ARG` | SDK default (`parentbased_always_on`) | Sampling. |

The Datadog daily gauges described under [Global activity metrics](#global-activity-metrics)
are separate and unchanged. See [Architecture](docs/architecture-en.md#observability)
for the design and its limits.
