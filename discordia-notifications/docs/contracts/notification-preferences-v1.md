# Notification preferences v1

Notifications owns personal server/text-channel alert modes. Servers remains the visibility
and membership authority; Communications supplies activity and membership-aware mention facts.
Clients consume this policy through Gateway. No new event, routing, provider or push service is added.

## HTTP and precedence

Authenticated current members may PUT `/api/v1/notifications/servers/{server_id}/preference`
or `/api/v1/notifications/servers/{server_id}/channels/{channel_id}/preference` with
`{"mode":"all"}`, `{"mode":"mentions"}` or `{"mode":"none"}`. The required key may be
explicitly null to remove the override: `{"mode":null}`. Unknown modes and non-string/non-null
values are rejected. Identity comes exclusively from trusted Gateway headers.
Responses return the authoritative alert-state shape. Invalid input is 400, missing/malformed
trusted identity 401, inaccessible scopes 404, and provider/projection failures sanitized 503.
Both writes and snapshot exposure reuse `CHANNEL_UNREAD_ENABLED` and existing service credentials.

`GET /api/v1/notifications/servers/{server_id}/unread?include_alert_state=true&include_mentions=true`
adds `server_preference` (default `all`) and `channel_preferences` (explicit visible-channel
UUID-to-mode map) inside `alert_state`. Absence from the map means inherit. Channel overrides
precede server modes, including a channel `all` override under server `none`.
Independent DIS-76 hard mutes remain dominant: silencing the server pauses every channel's
alerts until unmuted, retaining its modes; an individual channel mute similarly pauses that channel.
Preferences never mark messages read or remove unread/mention badges.

All mode permits ordinary activity and mention notices; mentions permits only new mention
high-waters; none permits neither. First, recovery, changed-policy and membership-replacement
observations establish a quiet baseline. A snapshot/invalidation may coalesce multiple messages;
this is eligibility for foreground notices, not an exact per-message delivery ledger.
The existing future-push owner must consult the same persisted policy and hard mutes before
sending; this issue does not implement OS push, registration or notification history.

```mermaid
sequenceDiagram
    participant A as Web / Android
    participant G as Gateway
    participant N as Notifications
    participant S as Servers
    participant P as PostgreSQL
    A->>G: PUT scoped preference
    G->>N: Validated session identity
    N->>S: Current visible channels and membership
    N->>P: Server fence + exact membership + override + recipient invalidation
    P-->>N: Commit
    N-->>A: Authoritative alert state
    Note over A,N: Existing unread invalidation refreshes other active sessions
```

## Persistence and lifecycle

V6 adds `notification_preferences` with a membership/server-qualified foreign key, scope key,
mode constraint and channel/server cleanup indexes. Runtime has SELECT/INSERT/UPDATE/DELETE, never DDL
or TRUNCATE. Writes share the server/membership/channel fence with mutes and lifecycle events.
Exact retries are no-ops; conflicting concurrent choices serialize and the last committed value
wins. Override and recipient invalidation commit atomically; outbox-capacity failure rolls back
both. Snapshot reads are bounded to 10,001 explicit overrides and filter current visible channels.
Membership departure/replacement retires the scope; old settings never transfer to a rejoin.
Channel and server deletion use batches of at most 100 preference rows before acknowledgement.

## Deployment and compatibility

Apply **one Notifications migration, V6**, outside API startup, then deploy the API and clients.
Readiness requires the revision, table and both cleanup indexes. New environment variables: **None**.
New dependencies: **None**. App and Infra migrations: **None**.
Older clients ignore additive policy fields; they cannot enforce new modes, so upgrade alerting
clients together with exposing the feature. New clients receiving older snapshots retain unread
and mute support but hide mode controls. Missing/malformed policy never enables new alerts.
Keep V6 on rollback. Prefer rolling forward or hiding the new controls; keep V6-aware lifecycle
cleanup deployed while preference rows exist. Do not downgrade the cleanup owner and claim the
same acknowledgement/retirement guarantees.

Run the repository full validation, migration/readiness/role tests, preference contract and
PostgreSQL integration tests. Test Web and installed Android independently through compatible
Gateway/Servers/Communications/Notifications; exports alone are not native runtime acceptance.
