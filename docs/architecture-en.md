> English translation of [`architecture.md`](architecture.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# Gateway architecture

Kong is the only public network entry point to Discordia backend APIs. Clients
use stable paths under `/api/v1` plus `/ws` for realtime connections. Kong
preserves those paths when proxying so each backend owns its complete public API
contract.

The gateway owns routing, session-token validation, rate limiting, CORS,
security headers, and request IDs. It does not implement business rules, query a
business database, or aggregate domain responses.

```text
Mobile / web / backoffice
            |
            v
      Kong API Gateway
            |
     +------+------+----------------+
     |      |      |                |
     v      v      v                v
   Users  Servers  Communications  Notifications
    SQL     SQL       MongoDB          SQL
```

## Security boundary

Authentication and authorization are different responsibilities.

- Kong validates the access token's RS256 signature, configured `kid`, issuer,
  audience, timestamps, maximum lifetime, and identity-claim shapes.
- After local verification, Kong calls Users for current account and session
  state on every protected HTTP request and WebSocket handshake. Successful
  decisions are not cached, so logout and suspension affect the next operation.
- The backend that owns a resource authorizes the requested operation against
  current domain state.
- Kong removes the client `Authorization` header and all reserved identity
  headers before proxying. It injects only `X-Discordia-User-Id`,
  `X-Discordia-Session-Id`, `X-Discordia-Security-Version`, and
  `X-Discordia-Is-Staff` from the exact Users response.
- Browser `/ws` handshakes offer a fixed `discordia.auth.v1` subprotocol plus
  `discordia.jwt.<access-token>`. Kong rejects ambiguous credential sources,
  removes the client subprotocol header before proxying, and returns only the
  fixed protocol after a successful upgrade. Native Bearer handshakes remain
  supported. See [ADR 0004](adr/0004-browser-websocket-authentication-en.md).
- Users owns account and profile policy; Servers owns membership, roles, and
  channel permissions; Communications enforces approved access when admitting
  realtime connections.

Malformed, forged, expired, or Users-rejected sessions receive the same generic
`401 invalid_session`. A missing public key, unavailable Users service, timeout,
or invalid Users response receives `503 session_validation_unavailable`. This
keeps invalid credentials indistinguishable while not telling clients to log in
again during an infrastructure failure.

The public-key ring supports overlapping keys selected by `kid`. Users alone
receives the private signing key. Rotation adds the new public key, switches
Users to the matching private key and `kid`, retains the old public key for the
access-token lifetime plus clock tolerance, then removes it.

See [ADR 0002](adr/0002-session-enforcement-en.md) for alternatives and the
[session walkthrough](session-authentication-walkthrough.md) for the complete
request path. Password-recovery edge policy is recorded in
[ADR 0003](adr/0003-password-recovery-edge-policy-en.md).

## Public bootstrap routes

"Public" means the route does not require an access token. Users still validates the
route's own credential or recovery proof, request shape, origin policy, and current
account state where applicable.

| Method and path | Why public |
| --- | --- |
| `POST /api/v1/users` | Creates an account and its initial session before the client can hold an access token |
| `POST /api/v1/users/sessions` | Exchanges email/password for a session or 2FA challenge; limited to 10 attempts/minute/IP, 8 KiB, and never retried by Gateway |
| `POST /api/v1/users/sessions/two-factor` | Consumes one Users-owned 2FA challenge with a TOTP or recovery code; limited to 10 attempts/minute/IP, 8 KiB, and never retried by Gateway |
| `POST /api/v1/users/sessions/federated/google/challenges` | Creates a five-minute Google login attempt |
| `POST /api/v1/users/sessions/federated/google` | Users verifies Google proof and any required first-link password |

| `POST /api/v1/users/sessions/pin` | Exchanges one device credential and PIN for a native session; limited to 10 attempts/minute/IP and never retried by Gateway |
| `POST /api/v1/users/sessions/refresh` | Uses exactly one refresh credential source to rotate the session credential |
| `DELETE /api/v1/users/sessions/current` | Uses the refresh credential and stays idempotent even when it is missing or invalid |
| `POST /api/v1/users/password-recovery-requests` | Accepts a bounded recovery request without revealing account state; limited to 5 requests/minute/IP |
| `POST /api/v1/users/password-resets` | Authenticates the recovery link in Users and replaces the password without creating a session |
| `GET /livez`, `GET /readyz` | Gateway orchestration probes |

All `OPTIONS` requests bypass session authentication so the CORS plugin can
answer browser preflights. Public routes still pass through trusted-header
replacement: public means no access JWT is required, not that clients may bypass
Gateway or provide identity themselves.

## Registration outcome recovery

`POST /api/v1/users` has its own `users-registration` service. Its connection and
write timeouts remain five seconds, its read timeout is fifteen seconds, and its
retry count is zero. The exact `POST` route retains the existing ten-per-minute,
per-IP limit, public-route handling, and Users request/response contract.

Registration is a mutation. If Users commits the account, profile, and initial
session but its `201` reaches Kong after the read deadline, Gateway returns `504`
without knowing whether the transaction committed. Kong must not replay that request:
a second registration would make a delivery failure look like a duplicate-account
result or, in a weaker downstream implementation, risk another mutation.

```mermaid
sequenceDiagram
    participant Client
    participant Gateway
    participant Users

    Client->>Gateway: POST /api/v1/users
    Gateway->>Users: Forward registration once
    Users->>Users: Commit account, profile, and initial session
    Users-->>Gateway: 201 with initial session
    Gateway--xClient: 504 after the read deadline
    Client->>Gateway: POST /api/v1/users/sessions once
    Gateway->>Users: Authenticate the same credentials
    Users-->>Gateway: 201 with a new session
    Gateway-->>Client: Usable session
```

The client-owned recovery is deliberately narrow. The shared Web/Mobile client makes
one login only after the exact registration `504`, validates the complete session
using its requested cookie or response-body delivery, and never submits another
registration request. A failed or malformed recovery login becomes
`registration_uncertain`; it does not activate a local session. Other `5xx` results
do not trigger login, while `409 email_in_use` and the established `422` results keep
their existing meanings.

Users stores only a hash of the initial refresh credential, so neither Gateway nor a
client can reconstruct the session whose response was lost. A successful recovery
creates a distinct normal login session; the inaccessible initial session follows its
ordinary lifetime. No endpoint, payload, or status code changes. The durable
alternative analysis is in [ADR 0005](adr/0005-registration-outcome-recovery-en.md).

## Routing boundary

| Public path | Owner | Notes |
| --- | --- | --- |
| `/api/v1/users` | Users | Accounts, authentication, sessions, and recovery; only exact bootstrap routes are public |
| `/api/v1/profiles` | Users | Public and private profile data |
| `/api/v1/servers` | Servers | Servers, membership, channels, roles, and permissions |
| `/api/v1/messages` | Communications | Durable messaging operations |
| `/api/v1/voice` | Communications | Voice-session coordination |
| `/ws` | Communications | Messaging events and WebRTC signaling |
| `/api/v1/notifications` | Notifications | Notification state and preferences |

WebRTC media does not pass through Kong or Communications. Only signaling uses
the proxied WebSocket connection.

The local declarative configuration sends Communications HTTP requests and
WebSocket handshakes through an explicit round-robin upstream with two targets.
Kong chooses the process only when opening the connection; it does not migrate an
established WebSocket. Communications therefore uses its RabbitMQ fan-out boundary
to copy persisted live events to subscribers attached to either process, while
MongoDB remains the durable recovery source.

## Rate limiting

Kong uses the `local` policy with counters in node-local memory. The general
limit remains 120 requests per minute per client IP and backend service. Registration
has a narrower 10 requests per minute per-IP limit. Password login and 2FA challenge
completion each use a dedicated no-retry service, a 10-per-minute/IP edge bound, and
an 8 KiB body cap. Users independently persists 2FA challenge attempts and consumes
the challenge and factor with final session creation. PIN login uses the same edge
bound and body cap; Users independently persists per-device failures and lock time.
Recovery requests
use 5 requests per minute per IP plus Users' separate one-accepted-issuance-per-minute
account rule. An account-keyed edge limiter was not added: Kong has no trusted account
identity before credential verification, and parsing an email into a rate-limit key
would add sensitive body handling at the edge. Both recovery request bodies are capped
at 8 KiB before Users applies its field-level schemas.

"Per IP" means the client address Kong resolves, not always the TCP peer. Behind
Render the peer is a Render proxy, so the entrypoint trusts Render's hops there and
takes the first address they did not add from the right of `X-Forwarded-For`; a
gateway with no proxy in front ignores that header. Without this every client shares
one bucket. See [ADR 0008](adr/0008-client-address-behind-render-en.md).

Users adds the per-account half of login limiting: five consecutive wrong passwords
lock password login for that account for 15 minutes, whatever addresses the attempts
came from. Gateway only sees Users' unchanged `401`.

The local deployment uses one gateway instance. Counters reset when that
instance restarts and are not shared between replicas. Revisit counter
coordination before scaling the gateway horizontally. See the
[local rate-limit policy](https://developer.konghq.com/plugins/rate-limiting/examples/rate-limit-with-local-policy/).

## Health

`/livez` maps to Kong process status. `/readyz` confirms that Kong loaded its
declarative configuration and plugins. It deliberately does not query every
backend: failure of one service must not remove unrelated APIs from rotation.

Google challenge/exchange routes share a 10/minute/IP node-local limit and a
16 KiB body cap. Only those exact POST paths bypass access-token authentication.
Users still verifies proof, browser Origin and account state; see the
[Google contract](../../discordia-users/docs/google-login.md).

## Declared platform status

`/api/v1/platform-status` routes to Users through the existing session-auth plugin.
It is not a public bootstrap route. Users owns staff authorization, incident data
and aggregation; Gateway adds no status business logic or cache.

The [shared contract](../../discordia-infra/docs/contracts/platform-status-v1.md) records the flow, retry semantics,
status precedence and coordinated rollout. No environment variables are added.


### Private message attachments

The specific `/api/v1/messages/attachments` prefix selects
`communications-attachments`, ahead of general messaging. It shares the existing
local two-target upstream, authentication, CORS and identity replacement; the only
new edge policies are a 10 MiB request cap, 60-second read/write timeouts and zero
upstream retries. A lost response must be recovered with Communications' attempt
contract. Production rendering replaces both Communications service URLs and removes
all Compose-only targets. Communications owns content validation, authorization,
noncacheable proxied downloads and durable cleanup; see its
[contract](../../discordia-communications/docs/message-attachments.md).
