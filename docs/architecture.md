# Backoffice architecture

## Purpose and ownership

Backoffice is the React application for Discordia staff. It consumes backend APIs
only through Gateway. Users owns accounts and sessions; the service that owns an
administrative operation must authorize it against current trusted staff identity.

## Code boundaries

- `src/app`: router and global composition. `/login` is public; administrative routes
  live under `SessionGate`. The root currently contains only the administrative shell.
- `src/pages`: route composition and UI. No page sends raw HTTP requests.
- `src/features/auth`: session subscription, route guard and safe UI messages.
- `src/lib/auth`: session lifecycle and runtime validation of Users responses.
- `src/lib/api/http.ts`: bounded Gateway transport and stable `ApiError` categories.
- `src/lib/api/client.ts`: the authenticated client future administrative features use.
- `src/lib/config`: validated public configuration; never service credentials.
- `src/components/ui`: shared Backoffice chrome, including the header reused by
  login, session feedback and administration. Its monochrome styles are independent
  of the public clients. The sidebar currently links only to the implemented overview.
- `src/features/users`: UUID selection, explicit suspension confirmation and the
  Users command adapter. It reuses the authenticated client without owning auth.
- `src/features/servers`, `investigations`, `metrics`: reserved boundaries;
  create only files needed by their approved features.

## Session flow

```mermaid
sequenceDiagram
    participant Browser as Backoffice
    participant Gateway
    participant Users
    participant Owner as Resource owner
    Browser->>Gateway: POST /api/v1/users/sessions (cookie delivery)
    Gateway->>Users: credentials
    Users-->>Browser: access token + identity; HttpOnly refresh cookie
    Note over Browser: Admit staff UI; retain access token only in memory
    Browser->>Gateway: protected operation with Bearer token
    Gateway->>Users: validate current session after verifying JWT
    Users-->>Gateway: current identity and is_staff
    Gateway->>Owner: operation + trusted identity
    Note over Owner: Authorize the administrative action
    Owner-->>Browser: result or safe rejection
    Browser->>Gateway: refresh or logout with cookie and browser Origin
    Gateway->>Users: session lifecycle request
    Users-->>Browser: rotated credentials or confirmed logout
```

Reload restores through the cookie before showing protected UI. Non-staff responses
are denied and their session is revoked. Same-tab refreshes coalesce; browser locks
serialize same-origin cookie mutations. A non-secret storage marker clears stale
UI in other tabs. It does not grant permissions. See
[ADR 0001](adr/0001-browser-staff-session.md) for alternatives and limitations.

## Consumed contract

| Operation     | Gateway path                            | Result                                                |
| ------------- | --------------------------------------- | ----------------------------------------------------- |
| Login         | `POST /api/v1/users/sessions`           | 201; cookie plus access/expiry/identity JSON          |
| Restore/renew | `POST /api/v1/users/sessions/refresh`   | 200; rotated cookie plus current identity             |
| Logout        | `DELETE /api/v1/users/sessions/current` | 204; revokes current cookie session and clears cookie |

Cookie lifecycle calls include credentials, with no JSON refresh token or access-token
requirement. Login sends `email`, `password`, `refresh_token_delivery: "cookie"`.
Users defines the response schema in its session transport; `contract.ts` validates
that consumed shape, including boolean `is_staff`, IDs, token and expiry metadata.
The browser never calls Users' internal validation route.

| Failure                                             | Shared behavior                                                   |
| --------------------------------------------------- | ----------------------------------------------------------------- |
| Login 401 `invalid_credentials`                     | Show generic credential rejection                                 |
| Protected 401 `invalid_session`                     | One shared renewal, one replay; clear auth on another rejection   |
| Refresh 401                                         | Clear local auth; do not replay a single-use refresh              |
| 403                                                 | Propagate rejection; no automatic renewal or logout               |
| Refresh 403 `untrusted_origin`                      | Block panel and explain configuration error                       |
| 503, network/timeout, malformed successful response | Report failure; preserve existing credentials; no mutation replay |
| Failed logout                                       | Report unconfirmed revocation and allow retry                     |

## User suspension

Administration accepts a complete UUID and reviews the fixed target before sending
the bodyless `POST /api/v1/users/admin/{id}/suspensions` through `apiRequest`.
Users authorizes staff and atomically owns suspension, audit, session revocations
and outbox events. The empty `204` confirms suspension, including an already-suspended
target. The UI reports that command result; it does not poll for later state changes.

Cancel sends nothing, pending submission disables both actions, and unmount aborts
client work without claiming to undo a server commit. Safe 401/403/404/422/503 errors
never display upstream bodies. An uncertain network or malformed-response outcome
requires deliberate reconfirmation. Session renewal/rejection remains shared policy.

New protected requests fail synchronously through Users/Gateway. Existing socket
eviction follows the backend's asynchronous revocation events; the UI does not wait
for or promise immediate socket closure. See [ADR 0002](adr/0002-confirmed-user-suspension.md).
The separate user directory will provide account discovery; this action currently
requires an externally obtained UUID. No user listing or reactivation is implemented.

## Configuration and verification

See [README](../README.md) for Gateway proxy/base URL, origin allowlist, cookie isolation
and the full local validation and isolated integration commands.

## Metrics and observability

Datadog owns operational logs, metrics and traces. Discordia does not need an Analytics
service. Any business indicators shown here come from owning services through Gateway.
A future approved read-only Datadog dashboard may be linked or embedded; browser builds
must never contain Datadog credentials or call its privileged APIs. Deployment and
Datadog integration remain separate work.
