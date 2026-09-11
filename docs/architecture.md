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

- Kong will validate session-token signature, issuer, audience, expiration, and
  agreed identity claims.
- The backend that owns a resource authorizes the requested operation against
  current domain state.
- Backends must not trust identity headers supplied by public clients. Kong must
  remove client-provided identity headers before adding verified context.
- Users owns account and profile policy; Servers owns membership, roles, and
  channel permissions; Communications enforces approved access when admitting
  realtime connections.

JWT validation remains disabled until the team approves the issuer, algorithm,
key rotation, audiences, claims, and public-route contract.

## Routing boundary

| Public path | Owner | Notes |
| --- | --- | --- |
| `/api/v1/users` | Users | Accounts, authentication, and sessions |
| `/api/v1/profiles` | Users | Public and private profile data |
| `/api/v1/servers` | Servers | Servers, membership, channels, roles, and permissions |
| `/api/v1/messages` | Communications | Durable messaging operations |
| `/api/v1/voice` | Communications | Voice-session coordination |
| `/ws` | Communications | Messaging events and WebRTC signaling |
| `/api/v1/notifications` | Notifications | Notification state and preferences |

WebRTC media does not pass through Kong or Communications. Only signaling uses
the proxied WebSocket connection.

## Rate limiting

Kong uses the `local` policy with counters in node-local memory. The existing
limit remains 120 requests per minute per client IP and backend service. This
general capacity guard does not implement the required login and recovery
limits per IP and account; those remain pending their authentication contracts.

The local deployment uses one gateway instance. Counters reset when that
instance restarts and are not shared between replicas. Revisit counter
coordination before scaling the gateway horizontally. See the
[local rate-limit policy](https://developer.konghq.com/plugins/rate-limiting/examples/rate-limit-with-local-policy/).

## Health

`/livez` maps to Kong process status. `/readyz` confirms that Kong loaded its
declarative configuration and plugins. It deliberately does not query every
backend: failure of one service must not remove unrelated APIs from rotation.
