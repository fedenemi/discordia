# Platform status v1

Users owns staff-declared incidents. Gateway authenticates every request using the
existing token and current-session check; Users independently checks current staff
permission for writes. Clients never receive author or resolver identifiers.

```mermaid
sequenceDiagram
    participant Staff as Backoffice
    participant Edge as Gateway
    participant Owner as Users
    participant DB as Users PostgreSQL
    participant App as Web / Android
    Staff->>Edge: Confirm publication + access token + stable UUID
    Edge->>Owner: Validate current session; forward authorized request
    Owner->>Owner: Require current staff permission
    Owner->>DB: Commit incident
    Owner-->>Staff: Saved incident
    App->>Edge: Read status with existing session
    Edge->>Owner: Validate session; read active incidents
    Owner-->>App: Aggregate status + bounded page
    Staff->>Edge: Confirm resolution
    Edge->>Owner: Validate session; resolve with current staff permission
    Owner->>DB: Retain first resolution actor/time
    App->>Edge: Next foreground poll
    Owner-->>App: Resolved notice omitted
```

## HTTP

All routes start with `/api/v1/platform-status` and return `Cache-Control: no-store`.

| Method / suffix | Permission | Result |
| --- | --- | --- |
| GET `/` (no trailing slash required) | Current authenticated account | 200 snapshot |
| POST `/incidents` | Current platform staff | 201 incident, including identical replay |
| POST `/incidents/{id}/resolution` | Current platform staff | 200 resolved incident |

Publish fields: UUID `id`, trimmed `title` (1–120), `description` (1–2000), `kind`
(`degraded` or `maintenance`), and 1–5 distinct `services`. The fixed service IDs are
`gateway`, `users`, `servers`, `communications`, `notifications`; they identify the
health-check services, never arbitrary probe URLs. Control characters are rejected
except line breaks and tabs. Unknown fields are rejected.

An incident returns those fields plus UTC `created_at` and nullable `resolved_at`.
A snapshot returns `status`, `active_count`, active `incidents`, `next_cursor` and the
`services` catalog (`id`, `name`). Any active degradation wins over maintenance;
zero active incidents means operational. This is declared state, not probe health.

GET accepts `limit` (1–50, default 20) and UUID `cursor`. Pages order by UUID, not date.
The summary counts all active records in the same database statement as that page.
A cursor remains usable after its incident is resolved. Pages are separate reads,
so concurrent publication/resolution may change later pages; refresh starts over.

An identical publication UUID/content/author returns the existing record, even after
resolution. Changed content or author returns 409. Concurrent resolution keeps the
first actor/time. Missing resolution target returns 404; invalid input 422; nonstaff
403; invalid session 401; database failure 503. Errors must not invent operational
status. No edit, delete, history endpoint or automatic health-probe publication.

## Clients and rollout

> Superseded in part: [realtime gateway v1](realtime-gateway-v1.md) replaces the
> 30-second and foreground polls below with `platform.incident.*` events. The
> HTTP snapshot stays as the first load and the reconnect repair. Polling remains
> in force until DIS-391 ships.

Web/Android reuse existing session renewal. Read immediately on login, token renewal
and foreground return, then 30 seconds after each read completes. Reads time out after
8 seconds; no overlapping polls. Background/logout cancels the loop. Failed reads
retain an explicitly stale snapshot, or show unavailable when none exists. Pagination
and old notices reset when the login changes. Backoffice writes require explicit review;
uncertain publication retries keep the same frozen UUID and payload.

Deploy Users migration `0009_platform_incidents` before compatible Users/Gateway and
clients. **One new Users migration; no new environment variables or dependencies.**
Runtime receives SELECT/INSERT/UPDATE, not DELETE. Roll back presentation while keeping
records/schema; migration downgrade refuses to discard retained incidents. Do not run
an old schema-sensitive readiness check against the newer head.

Run `bash scripts/assert-platform-status.sh` with Users and Gateway source paths to
create an isolated database/Gateway fixture and test real session, permission and
retry behavior. It removes only its own temporary Compose project on exit.
