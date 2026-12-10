> English translation of [`architecture.md`](architecture.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# Backoffice architecture

## Purpose and ownership

Backoffice is the React application for Discordia staff. It consumes backend APIs
only through Gateway. Users owns accounts and sessions; the service that owns an
administrative operation must authorize it against current trusted staff identity.

## Code boundaries

- `src/app`: router and global composition. `/login` is public; administrative routes
  live under `SessionGate`. The overview, `/servers`, `/users` and the dossiers at
  `/servers/:serverId` and `/users/:userId` reuse the administrative layout.
- `src/pages`: route composition and UI. No page sends raw HTTP requests.
- `src/features/auth`: session subscription, route guard and safe UI messages.
- `src/lib/auth`: session lifecycle and runtime validation of Users responses.
- `src/lib/api/http.ts`: bounded Gateway transport and stable `ApiError` categories.
- `src/lib/api/client.ts`: the authenticated client future administrative features use.
- `src/lib/config`: validated public configuration; never service credentials.
- `src/components/ui`: shared Backoffice chrome, including the header reused by
  login, session feedback and administration. Its monochrome styles are independent
  of the public clients. `AdministrationLayout` shares navigation, logout and session
  feedback between the overview and administrative directories.
- `src/features/users`: staff account directory, cursor/filter state, runtime response
  validation and confirmed suspension and reactivation. It reuses the authenticated client without
  owning auth. UUID selection remains available from the overview.
- `src/features/servers`: staff directory adapter, runtime response validation,
  cursor/search state, display, and confirmed suspension and deletion. It never owns
  authentication, membership counts, access enforcement or cross-service cleanup.
- `src/features/investigations`: user and server dossiers composed from independent
  Users, Servers and Communications reads, with runtime validation and reused
  suspension/deletion panels; no authorization, aggregation or persistence.
- `src/features/metrics`: independent metric reads, UTC period selection, runtime
  contract validation and optional signed Datadog iframe; no auth or aggregation ownership.

## Session flow

```mermaid
sequenceDiagram
    participant Browser as Backoffice
    participant Gateway
    participant Users
    participant Owner as Resource owner
    Browser->>Gateway: POST /api/v1/users/sessions (cookie delivery)
    Gateway->>Users: credentials
    opt Account with two-factor authentication
        Users-->>Browser: 202 challenge, no session or cookie
        Browser->>Gateway: POST /api/v1/users/sessions/two-factor (challenge + one code)
        Gateway->>Users: challenge and TOTP or recovery code
    end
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
[ADR 0001](adr/0001-browser-staff-session-en.md) for alternatives and limitations.

## Consumed contract

| Operation     | Gateway path                             | Result                                                |
| ------------- | ---------------------------------------- | ----------------------------------------------------- |
| Login         | `POST /api/v1/users/sessions`            | 201; cookie plus access/expiry/identity JSON          |
| Login, 2FA    | `POST /api/v1/users/sessions`            | 202; `two_factor_required`, `challenge`, `expires_at` |
| Second factor | `POST /api/v1/users/sessions/two-factor` | 201; the same session JSON and cookie as a login      |
| Restore/renew | `POST /api/v1/users/sessions/refresh`    | 200; rotated cookie plus current identity             |
| Logout        | `DELETE /api/v1/users/sessions/current`  | 204; revokes current cookie session and clears cookie |

Cookie lifecycle calls include credentials, with no JSON refresh token or access-token
requirement. Login sends `email`, `password`, `refresh_token_delivery: "cookie"`.
Users defines the response schema in its session transport; `contract.ts` validates
that consumed shape, including boolean `is_staff`, IDs, token and expiry metadata.
The browser never calls Users' internal validation route.

When the account has two-factor authentication, Users answers the password with a
challenge instead of a session. `contract.ts` recognizes it by `two_factor_required`
and rejects one that also carries credentials. The login screen then asks for the
6-digit authenticator code or, on request, a single-use recovery code, and sends
`challenge` with exactly one of `totp_code` or `recovery_code`. The challenge keeps
the cookie delivery chosen at the password step and is held only in the session
store's memory. The resulting session passes the same staff check as any login.
Users' [two-factor contract](../../discordia-users/docs/two-factor-authentication.md)
owns expiry, the five-attempt limit, replay protection and recovery-code consumption.

| Failure                                             | Shared behavior                                                   |
| --------------------------------------------------- | ----------------------------------------------------------------- |
| Login 401 `invalid_credentials`                     | Show generic credential rejection                                 |
| Second factor 401 `invalid_two_factor_code`, 422    | Keep the challenge; ask for another code                          |
| Second factor 429 from Gateway (no Users code)      | Keep the challenge; ask staff to wait before another attempt      |
| Second factor 401 `invalid_two_factor_challenge`    | Drop the challenge; return to the password step                   |
| Second factor 429 `two_factor_attempts_exceeded`    | Drop the challenge; return to the password step                   |
| Second factor 503, network/timeout, malformed 201   | Drop the challenge, never replay; return to the password step     |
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
for or promise immediate socket closure. See [ADR 0002](adr/0002-confirmed-user-suspension-en.md).
The user directory supplies account discovery and reuses this confirmation with
a fixed UUID and the returned name/email snapshot. The overview still accepts a
known UUID.

## User reactivation

A suspended row in the user directory, or a suspended account in its dossier, offers
Reactivate. `UserReactivation` shows the fixed name, email and UUID snapshot and sends
the bodyless `POST /api/v1/users/admin/{id}/reactivations` through `apiRequest` only
after explicit confirmation. Users authorizes staff and owns the status transition
and its audit entry. The empty `204` confirms that the account may sign in, including
an account that was already active. Sessions revoked by the suspension stay invalid,
so the confirmation tells staff that the user must sign in again.

The command follows the suspension rules: Cancel sends nothing, a synchronous guard
and disabled controls prevent duplicate submission, unmount aborts client work without
claiming to undo a server commit, safe 401/403/404/422/503 messages never display
upstream bodies, and an uncertain outcome requires deliberate reconfirmation. There is
no UUID entry step, because only an account already read as suspended can be selected.

## Staff user directory

`/users` is staff-gated and reads `GET /api/v1/users/admin` through `apiRequest`.
`directory.ts` validates the consumed `id`, `email`, `name`, `status`, timezone-bearing
`created_at` and `next_cursor`. Registration dates display in UTC. Users owns the
literal email-or-name prefix, combined state filter and descending creation/UUID
order; see its [contract](../../discordia-users/README-en.md#administrative-user-listing).

Search submits explicitly. Each request reads at most 50 rows; Next/Previous keeps
cursor history rather than cached pages or a total. Query changes immediately hide
previous rows, abort superseded reads and ignore late results. Failed continuation
offers a first-page restart; other failures offer deliberate retry with safe messages.
A 403 never independently clears auth or renews credentials.

Selecting an active row reuses suspension confirmation, and selecting a suspended
row opens reactivation confirmation; either disables directory selection until
cancel/completion. A confirmed command refetches page one with the applied filters:
a changed account may disappear from the filtered state or invalidate an anchor. A
refresh failure cannot change a confirmed command into a failed one. Changes made by
other staff sessions arrive through [live updates](#live-updates). No polling or
optimistic account copy is added. See [ADR 0004](adr/0004-staff-user-directory-en.md).

## Staff server directory

`/servers` lives under the existing `SessionGate`. `features/servers/servers.ts`
uses `apiRequest` for `GET /api/v1/servers/admin?q=...&limit=20&cursor=...`.
Servers authorizes the current staff identity from Gateway before reading data.
This is the global directory, not the current user's server navigation.

The adapter validates consumed IDs, names, nonnegative counts, timezone-bearing
creation/suspension dates and continuation before rendering. The interface displays dates in
UTC and membership counts supplied by Servers, including the owner. It does not
infer online presence or account status. See the [Servers contract](../../discordia-servers/README-en.md#administrative-server-listing)
for authoritative prefix, ordering and count semantics.

Search is submitted explicitly and starts a fresh cursor history. Previous pages
are refetched, not cached as snapshots. Superseded/unmounted reads are aborted;
late results are ignored and old rows are hidden as soon as the query changes.
A `422` offers a first-page restart with the applied prefix. Other expected errors
use safe messages and deliberate retry; shared session renewal and `403` behavior
remain unchanged. See [ADR 0003](adr/0003-staff-server-directory-en.md).
No new backend, event, production setting, dependency or migration is introduced.

## Server suspension

The directory consumes nullable `suspended_at` to show Active/Suspended and the matching
Suspend/Reactivate action. `ServerSuspension` keeps the selected row as a fixed review
snapshot, showing name and UUID before sending a command. That snapshot never authorizes
the operation: Servers rechecks the current global staff identity supplied by Gateway.

`features/servers/suspension.ts` uses the shared `apiRequest` for these existing routes:

| Operation  | Gateway path                             | Request                                           |
| ---------- | ---------------------------------------- | ------------------------------------------------- |
| Suspend    | `POST /api/v1/servers/{id}/suspension`   | JSON `{}` or `{"reason":"Pending investigation"}` |
| Reactivate | `DELETE /api/v1/servers/{id}/suspension` | No body                                           |

The optional reason is trimmed and limited to printable, single-line text of at most
500 characters. Both commands return the existing JSON acknowledgement; the adapter
checks matching `server_id`, requested `suspended`, positive safe-integer `access_version`
and timezone-aware `acted_at`. A missing or malformed acknowledgement never produces
success feedback. The [Servers suspension contract](../../discordia-servers/README-en.md#staff-suspension-and-reactivation)
owns idempotency, persistence, audit, access fencing and content preservation.

Cancel sends nothing. A synchronous request guard prevents duplicate submissions;
pending commands lock search, pagination, reason and action controls. Unmount aborts
client work without promising to reverse a server commit. The shared client alone owns
renewal/replay after Gateway's `invalid_session`; arbitrary 401s and 403s do not renew.
Safe errors never display upstream bodies. An uncertain outcome keeps the reviewed
target and requires another explicit confirmation, or Refresh status closes the review
and refetches without resending the mutation.

Confirmed success remains visible while the directory refetches the current search and
cursor. A refresh failure is shown separately, and the existing invalid-cursor restart
remains available. No optimistic state, polling or cross-page snapshot is introduced.
Later staff changes can supersede the last observed result. Servers preserves community
content and immediately fences new member access; Communications owns asynchronous
invalidation of existing sockets, which this panel neither awaits nor guarantees.

## Confirmed administrative server deletion

The directory supplies a fixed name/UUID snapshot to the deletion panel. It requires
trimmed, case-sensitive name confirmation and sends
`DELETE /api/v1/servers/{id}` with `confirm_server_name` through `apiRequest`.
Servers owns current staff authorization, the terminal transaction and cleanup
receipts; the browser never invokes Communications or Notifications directly.
The [Servers deletion contract](../../discordia-servers/README-en.md#administrative-server-deletion)
and its canonical sequence diagram in Servers' architecture remain authoritative.

The adapter validates server/event identity, positive access version, aware timestamps
and pending/completed consistency. After acceptance it restarts the applied directory
search from page one and keeps the operation separately. An explicit status check
repeats the same confirmed, idempotent DELETE and must retain the original operation
identity, access version and request time. Pending means inaccessible with remote
cleanup outstanding; completed means both owners have acknowledged. Failed checks
preserve the latest confirmed state. No polling or optimistic completion is used.

Initial network, service or malformed-response failures can have an unknown outcome:
the panel clears the typed name and requires deliberate reconfirmation. Shared
`invalid_session` renewal/replay still applies only after Gateway rejection; other
failures are never automatically replayed. Errors use fixed messages without raw
upstream bodies. Requests and the target are locked during submission; unmount aborts
client work and ignores late responses without implying a backend rollback.

Operation display is page-local memory. Leaving/dismissing does not cancel cleanup;
reload does not recover this view. No new backend recovery endpoint, persistent
browser storage, dependency or production setting is introduced. README documents
the full disposable integration command, which uses actual broker delivery and
consumer-owned data removal rather than synthetic receipts.

## Investigation dossiers

Dossiers combine owner reads in the browser; Gateway routes them and no backend
aggregates them. Each read uses `apiRequest`, so session renewal and `403` handling
stay shared.

| Section                                  | Owner          | Gateway path                                              |
| ---------------------------------------- | -------------- | --------------------------------------------------------- |
| User account, activity, platform actions | Users          | `GET /api/v1/users/admin/{user_id}`                       |
| User memberships, reports, moderation    | Servers        | `GET /api/v1/servers/admin/users/{user_id}/investigation` |
| Server facts, reports, moderation        | Servers        | `GET /api/v1/servers/admin/{server_id}/investigation`     |
| Server messaging activity (30 UTC days)  | Communications | `GET /api/v1/messages/admin/servers/{server_id}/metrics`  |

```mermaid
sequenceDiagram
    participant Browser as Backoffice
    participant Gateway
    participant Users
    participant Servers
    participant Communications
    Browser->>Gateway: user dossier reads (parallel)
    Gateway->>Users: account part + trusted staff identity
    Gateway->>Servers: community part + trusted staff identity
    Users-->>Browser: account, activity days, platform actions
    Servers-->>Browser: memberships, reports, audit entries
    Browser->>Gateway: server dossier reads (parallel)
    Gateway->>Servers: server part + trusted staff identity
    Gateway->>Communications: daily counters + trusted staff identity
    Servers-->>Browser: facts, reports, audit entries
    Communications-->>Browser: content-free daily counts
```

`investigations.ts` validates every consumed field (UUIDs, aware timestamps, report
resolution consistency, the audit/action vocabularies, list bounds and that each
response names the requested target) and keeps nothing else. `useOwnerRead` aborts a
superseded read and ignores late results, so a slow answer about one target never
renders on another. Each section has its own loading, safe error and retry; a Servers
failure never hides the Users part. Unknown history stays "unavailable", not zero.

Suspension, reactivation and deletion reuse `UserSuspension`, `UserReactivation`,
`ServerSuspension` and `ServerDeletion` with a fixed snapshot of the reviewed target;
owners recheck staff authority for each command. A confirmed suspension or
reactivation rereads the owning section; accepted
deletion does not reread, because the server is no longer readable. No polling,
persistent browser storage, new configuration or dependency is introduced.

## Configuration and verification

See [README](../README-en.md) for Gateway proxy/base URL, origin allowlist, cookie isolation
and the full local validation and isolated integration commands.

## Metrics and observability

Datadog owns operational logs, metrics and traces. Discordia does not need an Analytics
service. Any business indicators shown here come from owning services through Gateway.
The approved global-usage Datadog dashboard may be securely embedded; browser builds
must never contain Datadog credentials or call its privileged APIs. The optional integration is configured on the owning backends; live provider setup
remains a team configuration step.

`/metrics` lives under SessionGate and uses the three owner-specific administrative
reads through `apiRequest`. The page composes per-owner loading/error/coverage state,
not a backend aggregation contract. Replacing a period remounts each card, aborts its
read and ignores late completion; retries affect only that owner. Shared renewal and
403 policy remain with the existing authenticated client.

The graph grant comes from the staff-only Users endpoint, with explicit disabled
state or a runtime-validated HTTPS Datadog URL and expiry. Only mounted memory holds
the grant; reload discards it before fetching another and unmount aborts outstanding
work. The provider's session lifecycle and preset time controls are independent of
custom business-total periods. The [global metric contract](../../discordia-infra/docs/contracts/global-metrics-v1.md)
is the authority for measurement, coverage, authorization and provider limitations.

The optional Infra local Datadog emulator uses the exact
`http://127.0.0.1:18007/dash/local` iframe destination. It is accepted only in Vite
development; production builds retain the official HTTPS Datadog destination check.
The URL still comes from Users after staff authorization and HMAC signing. No new
client configuration, credential, metrics calculation or persistence is introduced.

## Live updates

`src/lib/live/liveGateway.ts` keeps one session socket per signed-in tab on the
Gateway's `/ws`, derived from the API prefix, following
`discordia-infra/docs/contracts/realtime-gateway-v1.md`. `SessionGate` starts it;
it reconnects with backoff, follows token renewal and closes on logout. The
client is intentionally smaller than the one in `discordia-app` (no shared code):
the Backoffice receives only content-free cues, so it keeps no sequences.

| Event                     | Sent by                                          | Screen that reads again         |
| ------------------------- | ------------------------------------------------ | ------------------------------- |
| `staff.accounts.changed`  | Users, on suspension or reactivation             | User directory (current page)   |
| `staff.servers.changed`   | Servers, on suspension or reactivation           | Server directory (current page) |
| `platform.status.changed` | Users, when an incident is published or resolved | Platform status (current page)  |

Screens subscribe with `useLiveRefresh`; they also read again when the socket
reports ready after a reconnection. Nothing is read on a timer or on focus. A
directory does not reload while a review dialog is open or a command is in
flight; confirming or closing the review reloads it. The "Refresh users" and
"Refresh status" buttons are gone; a failed status read shows "Retry". After an
unconfirmed incident command the status is read again automatically so staff can
judge whether to retry. `staff.*` events reach only sessions whose staff flag
Gateway asserted at the socket handshake.

## Declared platform status

The Platform status page publishes and resolves staff notices through Gateway.
Publication requires review and freezes its UUID/payload for explicit retries after
an uncertain result. Resolution requires confirmation. Command success is reported
separately from a later failed list refresh. The existing staff session owns renewal.

The [shared contract](../../discordia-infra/docs/contracts/platform-status-v1.md) records the flow, retry semantics,
status precedence and coordinated rollout. No environment variables are added.
