# Notification muting v1

Notifications owns membership-scoped personal server/channel mute preferences. Web and Android
expose personal controls to every current member. A server mute dominates channel unmute;
turning off server mute preserves individual channel mutes. Muting never writes read progress,
removes unread channel IDs, or suppresses unread invalidations. OS/background push remains DIS-78;
its future implementation must consult Notifications-owned policy, not client storage.

## Authenticated Gateway HTTP

`PUT /api/v1/notifications/servers/{server_id}/mute` and
`PUT /api/v1/notifications/servers/{server_id}/channels/{channel_id}/mute` accept
`{"muted":true}` or `{"muted":false}`. Boolean coercion/null is rejected. Identity comes only
from Gateway's trusted user header. Canonical UUIDs are required. Each operation reads current
Servers visibility, rejects inaccessible text channels with 404, and fences writes against the
exact active membership and terminal server/channel deletion. Empty text channels may be muted.
Repeated writes are idempotent; changed preferences emit an existing recipient-specific
`membership` unread invalidation to refresh other connected devices. No new broker event is added.

A successful PUT returns the current alert state, shown below. Failure is sanitized Problem Details:
400 malformed input, 401 absent/malformed trusted identity, 404 inaccessible/deleted scope,
503 provider/projection/persistence unavailability. Session validation remains Gateway/Users-owned.
No user ID, credential, message content or author is accepted from or returned to this client API.

`GET /api/v1/notifications/servers/{server_id}/unread?include_alert_state=true` keeps existing
`server_id`, `has_unread`, and `unread_channel_ids` and adds `alert_state`:

```json
{
  "membership_id": "13000000-0000-4000-8000-000000000001",
  "server_muted": false,
  "muted_channel_ids": ["11000000-0000-4000-8000-000000000001"],
  "channel_sequences": {"11000000-0000-4000-8000-000000000001":"7"}
}
```

The object above is `alert_state` on GET and the complete PUT result. Channels are currently
visible text channels only, at most 10,000; sequences are nonnegative signed-64-bit decimal strings.
A visible channel without activity has sequence `"0"`. The existing 512 KiB response bound remains.
GET without the query retains its original three fields. Old APIs omit alert state: new clients
retain unread badges and disable muting/highlights until the compatible API is available.
Unread and alert state are separately fenced local reads, not one cross-service database snapshot.

## Foreground behavior

Existing Communications invalidations cause the same authorized HTTP snapshot reads. A successful
ordinary live invalidation read may publish one generic foreground toast when a previously known,
still-visible unread channel advances its sequence in the same membership incarnation and neither
its previous nor current state is muted. Comparing sequences detects activity even when it was
already unread; read-progress changes cannot create message activity. No message body is exposed.
A burst may coalesce into one toast. This is best-effort foreground feedback, not delivery history.

Initial snapshots, newly visible channels, reconnect, token replacement, recovery, focus retries
and failed reads produce no historical alerts. Unmuting establishes a fresh baseline; it never
replays activity accumulated during silence. Hidden Web pages and background Android do not publish
toasts. Changing preferences requires a confirmed write and reread; pending controls remain disabled.
Failed writes permit retry and reconcile uncertainty without claiming success.

```mermaid
sequenceDiagram
  participant Client as Web / Android
  participant Gateway
  participant Notifications
  participant Servers
  Client->>Gateway: PUT selected mute boolean
  Gateway->>Notifications: Trusted current user
  Notifications->>Servers: Current text-channel visibility
  Servers-->>Notifications: Membership and visible channels
  Notifications->>Notifications: Lock and update membership-owned mute
  Notifications-->>Client: Current alert state
  Note over Client,Notifications: Existing unread invalidation path triggers snapshot refresh
  Client->>Gateway: GET unread with include_alert_state=true
  Gateway->>Notifications: Authorized snapshot request
  Notifications-->>Client: Unread truth + activity high-waters + mute policy
  Client->>Client: Compare fresh live activity and present allowed toast
```

## Persistence and rollout

Apply Notifications Flyway V4 before starting the compatible API. It adds `notification_mutes`,
a membership foreign key with cascade, a channel cleanup index, and runtime SELECT/INSERT/DELETE
grants. Readiness now requires V1–V4 and the new table/index. No environment variable, runtime
dependency, Gateway route, Communications change or migration outside Notifications is added.
Channel purge deletes at most 100 mute rows per transaction before acknowledgement; server purge
removes preferences through membership cascade. Preferences belong to one membership incarnation;
leaving/rejoining cannot reuse the old scope. Inactive preferences are inaccessible and may remain
until membership/server cleanup.

Deploy migration, API, then clients. Rolling back client code is safe. The preceding API can keep
using the additive schema; retain V4 history/table rather than dropping preferences or modifying
an applied migration. A rollback API does not enforce these foreground preferences itself; use
compatible clients/API together when the feature is required. Physical Android and browser
acceptance are separate from automated tests and bundle exports.
