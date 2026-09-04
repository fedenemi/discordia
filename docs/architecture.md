# Gateway architecture

The gateway is the only public network entry point to Discordia backend APIs.
Clients use stable paths under `/api/v1`; Kong removes the service prefix and
forwards the remaining path to the backend that owns the domain.
- Gateway DOES NOT have business inside.
- Kong DOES NOT query business DBs.

Besides routing, it can also:
- Validate auth
- Propagate identity and context for traceability.
- Apply rate limits and restrictions.
- Normalize errors.
- Combine multiple responses.
- Register metrics.

```text
Mobile app / web app / backoffice
                 |
                 v
        Kong API Gateway
        - routing
        - authentication
        - rate limiting
        - CORS and request IDs
                 |
       +---------+---------+
       |         |         |
       v         v         v
     Users    Servers   Messaging ...
       |         |         |
       v         v         v
   service-owned databases and integrations
```

## Security boundary

Authentication and authorization are deliberately different responsibilities.

- The gateway will authenticate a session token: signature, issuer, audience,
  expiration, and the minimal identity claims agreed by the team.
- A backend authorizes an operation against its current domain state. For
  example, Servers decides whether an identity can administer a channel; Voice
  decides whether an already-authorized identity receives LiveKit credentials.
- Backends must not trust identity headers received directly from the public
  network. Kong must remove any client-supplied versions before forwarding
  verified identity context.
- The gateway never queries service databases and never implements server roles,
  membership, ownership, moderation, or billing rules.

JWT validation is intentionally not active in the initial configuration. It
depends on an approved contract for issuer, algorithm, key distribution and
rotation, audiences, claims, and public routes. Enabling a plugin before those
decisions would provide misleading security.

## Routing boundary

| Public prefix | Owner | Notes |
| --- | --- | --- |
| `/api/v1/users` | Users | Account and session operations |
| `/api/v1/profiles` | Profiles | Public and private profile data |
| `/api/v1/servers` | Servers | Servers, channels, membership, roles, and permissions |
| `/api/v1/messaging` | Messaging | HTTP and WebSocket traffic |
| `/api/v1/notifications` | Notifications | Notification state and preferences |
| `/api/v1/voice` | Voice | Voice-session control and LiveKit credentials |

The gateway does not aggregate responses from multiple services. A synchronous
cross-service composition belongs in a deliberately designed backend flow, not
in Kong configuration.

## Rate limiting

Kong uses Redis so multiple gateway replicas share counters. The initial limit
is only a general capacity guard keyed by client IP. Login, password recovery,
WebSocket connection attempts, and other sensitive operations require narrower
route-specific policies once their routes and authenticated identity rules are
defined.

Redis is not a source of business truth. Losing its counters must not affect
service-owned data. The current policy fails requests when Redis is unavailable
instead of silently disabling protection.

## Health

`/livez` maps to Kong's local process status. `/readyz` maps to Kong's readiness
status, which confirms that a non-empty declarative configuration and all Kong
workers and plugins loaded successfully. It does not fan out to every backend:
one unavailable service must not remove unrelated APIs from rotation.
