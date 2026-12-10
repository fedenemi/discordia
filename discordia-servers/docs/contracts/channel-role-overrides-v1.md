# Channel role overrides v1

Servers owns this policy and API. Shared/Web/Android consume it through Gateway;
Communications and Notifications keep using the existing internal access provider.
The API and policy are implemented; platform editor integration remains separately owned.

## Policy

Each explicitly assigned role may allow or deny a permission for one channel.
For each permission, inspect assigned roles by authoritative hierarchy: smaller
positive positions are stronger and the position-zero base role is last. The
first explicit allow or deny wins; an absent entry inherits to the next lower
role. The server role-grant union applies only if no assigned role has an
explicit decision. No default role is inferred. Owners and explicit administrators bypass
these grants, never current membership, server availability, channel kind or mutes.
Sending, moderation, reactions, voice connection and speaking still require view.

Only `view_channels`, `send_messages`, `manage_messages`, `add_reactions`,
`connect_voice` and `speak` can be overridden. Text actions are rejected for voice
channels and voice actions for text channels. No server administration power can
be granted here. Overrides do not modify the role's server-wide permissions.

Reads require current owner, administrator or `manage_roles` authority. Writes
reuse that authority. Limited managers must hold the target role's server grants
and all permissions named by its old/new channel rules; named channel permissions
must also be currently usable by that manager in this channel. Removing a deny is
a grant-bearing edit too. Role assignment/default selection/deletion must account
for channel rules in their existing delegation ceiling. Hierarchy reordering
checks every crossed role so a limited manager cannot change precedence for a
channel power they could not otherwise delegate.

## HTTP

`GET`, `PUT`, `DELETE`
`/api/v1/servers/{server_id}/channels/{channel_id}/role-overrides/{role_id}`.

PUT replaces the complete allow/deny sets for that pair:

```json
{"allow":["view_channels"],"deny":["send_messages"],"version":"1"}
```

DELETE accepts exactly `{"version":"1"}` and clears that pair. PUT with empty
sets has the same effect. Arrays accept only the names above; duplicates normalize
as sets, their intersection must be empty, and unknown fields are rejected.
GET is bodyless. Every success returns 200 with exactly these fields:

```json
{
  "server_id":"00000000-0000-4000-8000-000000000001",
  "channel_id":"00000000-0000-4000-8000-000000000002",
  "role_id":"00000000-0000-4000-8000-000000000003",
  "allow":[],
  "deny":["send_messages"],
  "version":"2",
  "access_version":"12"
}
```

Arrays are sorted and unique. Both revisions are canonical positive signed-64-bit
decimal strings, never JSON numbers. `version` belongs to the channel's complete
override configuration, starts at 1 and advances once per changed save/clear,
including edits of another role in that channel. It never resets after clearing.
An absent pair reads as empty sets with the current channel revision. Role.version
and the channel metadata version are independent and unchanged.

Authorization and same-server targets are checked under the existing server lock,
before revision conflicts and no-op recognition. Real edits commit rules, channel
revision, Server.access_version and one existing permissions_changed outbox row
together. Checked no-ops change none of them; stale no-ops still conflict.
Response loss is uncertain: read current state before another deliberate save.

| Status | Exact detail or meaning |
| --- | --- |
| 401 | Existing Gateway session/Servers trusted-identity contract. |
| 403 | `Missing required permission` |
| 404 | `Server not found`, then `Channel not found`, then `Role not found`, after authority checks. |
| 409 | `Channel permissions version conflict` or `Channel permissions version exhausted` |
| 422 | Safe validation failure, including disallowed channel-kind permission. |

Successes and expected Servers errors carry `Cache-Control: no-store`.
Filtered navigation preserves stored channel positions, so gaps are valid; clients
keep their order and must not demand dense positions. Categories retain their existing
shape and positions. Navigation adds `can_manage_channel_permissions`, derived from current owner,
administrator or manage_roles authority. It is a UI hint, never a grant or promise
that the actor passes a particular edit's ceiling. Existing hints remain unchanged.

## Delivery and rollout

Navigation and both internal provider forms apply the same per-channel predicate.
Current members retain server discovery even with no visible channel. Existing
membership-only navigation watches can announce restored visibility.
The unchanged four-field permissions_changed event invalidates the whole server;
it carries no permissions. Each Communications instance rechecks local text/voice
resources, removes denied channel resources, and refreshes navigation watches.
The login socket and unrelated resources stay usable. Text delivery also asks
Servers before sending protected content; provider failure stops that delivery.
An already-running decision may finish against its earlier snapshot.
Role reordering uses the unchanged server-wide invalidation event; the next
authoritative provider query evaluates the committed hierarchy.

One Servers migration adds scoped override rows and a persistent channel edit
revision. Integration uses the no-op `0014_merge_channel_overrides` revision to
join the independent metrics and override histories without rewriting either. Drain old Servers writers, migrate, start the compatible Servers image,
deploy both compatible Communications instances, then enable editors. No new
environment variables, broker topology or dependencies. Prefer forward repair;
downgrade refuses retained rules or advanced revisions instead of discarding them.

Verification: PostgreSQL scope/constraint/rollback and concurrent-edit tests;
navigation and both provider forms; real Gateway sessions and two Communications
instances with open subscriptions, broker delay/recovery and unrelated scope kept.

```mermaid
sequenceDiagram
    participant Manager
    participant Gateway
    participant Servers
    participant DB as PostgreSQL
    participant Broker as RabbitMQ
    participant Comms as Each Communications instance
    Manager->>Gateway: Replace channel/role rules with edit revision
    Gateway->>Servers: Current authenticated identity
    Servers->>DB: Lock server, recheck authority and revision
    Servers->>DB: Commit rules, revisions and outbox together
    Servers-->>Manager: Committed pair and revisions
    Servers->>Broker: Later permissions_changed notice
    Broker->>Comms: Independent durable copy
    Comms->>Servers: Recheck current local channel resources
    Note over Comms,Servers: Every protected text delivery also checks current access
```
