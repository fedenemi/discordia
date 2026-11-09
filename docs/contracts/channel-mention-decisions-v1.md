# Channel mention decisions v1

Servers owns authoritative mention authorization and channel recipient resolution
(DIS-366). Communications consumes this endpoint before storing mentions and
publishing the message event (DIS-367). Web and Android resolve autocomplete
selectors through the [minimal channel options endpoint](channel-mention-options-v1.md)
(DIS-369), with profile enrichment owned by App.

## Policy

- **Permission**: A single server-level permission, `mention_everyone`, authorizes
  both `@role` and `@everyone` mentions. Keeping a single permission avoids
  unnecessary catalog complexity.
- **Role assignment**: The permission is managed through the standard role editor.
  It is not granted automatically to new members (not part of the default role)
  and cannot be overridden per channel (`channel_role_overrides` does not support it).
- **Owner and Administrator bypass**: Community owners and members holding the
  `administrator` role grant bypass the explicit `mention_everyone` permission
  requirement, provided they have effective authority to send messages in the channel.
- **Author prerequisites**: The author must be a current server member, the channel
  must be an active text channel in that server, the server must not be deleted or
  suspended, the author must possess effective `send_messages` authority (accounting
  for channel role overrides), and the author must not be subject to an active mute.
  If any of these prerequisites fails, Servers responds with `404 {"allowed": false}`.

## HTTP transport

- **Method & Path**: `POST /internal/v1/channel-mention-decisions`
- **Authentication**: Requires the internal service credential header
  (`INTERNAL_SERVICE_AUTH_HEADER` matching `INTERNAL_SERVICE_CREDENTIAL`).
- **Caching**: All responses carry `Cache-Control: no-store`.
- **Status codes**:
  - `200 OK`: Valid author and successfully evaluated mention decisions.
  - `401 Unauthorized`: Missing or invalid internal service credential.
  - `404 Not Found`: Server/channel missing, foreign, suspended, or author cannot send (`{"allowed": false}`).
  - `422 Unprocessable Entity`: Invalid request shape, target count out of bounds, or invalid target IDs.

### Request schema

Between 1 and 20 mention targets may be requested per message. Targets are
deduplicated preserving first appearance order:

```json
{
  "user_id": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
  "server_id": "8a52e728-6617-4a0b-9c76-2e9124482c31",
  "channel_id": "b304df34-4b52-4752-b8bb-01c0cf94e015",
  "targets": [
    {
      "kind": "user",
      "target_id": "c1a2e3f4-0000-4000-8000-000000000001"
    },
    {
      "kind": "role",
      "target_id": "d1a2e3f4-0000-4000-8000-000000000002"
    },
    {
      "kind": "everyone"
    }
  ]
}
```

Target constraints:
- `kind: "user"`: Requires `target_id` (UUID). Selects one member if currently visible in the channel.
- `kind: "role"`: Requires `target_id` (UUID). Selects members assigned to that role with channel visibility.
- `kind: "everyone"`: `target_id` must be null or omitted. Selects all channel members with channel visibility.

### Response schema

Returns a decision (`allowed` or `plain_text`) per requested target in deduplicated
input order, plus a deduplicated, sorted list of distinct recipient user UUIDs:

```json
{
  "targets": [
    {
      "kind": "user",
      "target_id": "c1a2e3f4-0000-4000-8000-000000000001",
      "decision": "allowed"
    },
    {
      "kind": "role",
      "target_id": "d1a2e3f4-0000-4000-8000-000000000002",
      "decision": "allowed"
    },
    {
      "kind": "everyone",
      "target_id": null,
      "decision": "plain_text"
    }
  ],
  "recipients": [
    {"user_id": "c1a2e3f4-0000-4000-8000-000000000001", "membership_id": "a1a2e3f4-0000-4000-8000-000000000001"},
    {"user_id": "e5f6a7b8-0000-4000-8000-000000000003", "membership_id": "a1a2e3f4-0000-4000-8000-000000000003"}
  ]
}
```

## Snapshot and recipient resolution

1. **Atomic read-only snapshot**: Author sending permission, server-level mass-mention
   authority, and recipient channel visibility are evaluated in the same read-only
   database snapshot.
2. **Channel visibility**: Recipients must have effective visibility (`view_channels`)
   in the text channel. Channel role overrides (allow/deny) apply in role hierarchy
   order, with owner and administrator bypass. An active mute on a recipient restricts
   message sending and speaking, but does not remove channel visibility.
3. **Foreign or missing targets**:
   - A user mention for an unknown user or a member who cannot view the channel
     receives `decision: "plain_text"`.
   - A role mention for an unknown role or a role belonging to another server
     receives `decision: "plain_text"`.
   - A role that exists and belongs to the server, but currently has zero members
     with channel visibility, receives `decision: "allowed"` with zero recipients.

## Quotas and excess handling

- **Target ceiling**: At most 20 targets requested per message.
- **Recipient ceiling**: At most 1,000 distinct recipient user IDs per message.
- **Priority**: Individual mentions (`@user`) take precedence and are evaluated first.
- **Mass mention evaluation**: Mass mentions (`@role`, `@everyone`) are evaluated in
  their order of appearance in the deduplicated target list.
- **Audience excess**: If adding a mass mention's audience would cause the total union
  of distinct recipients to exceed 1,000 users, that mass mention is degraded to
  `decision: "plain_text"` in its entirety (no partial audience), and evaluation
  continues with the remaining targets.
- **Bounded PostgreSQL expansion**: Mass mention queries use a PostgreSQL ceiling of
  `LIMIT 1001` per mass target (via a lateral join for role queries). If 1,001 rows
  are returned, Servers immediately recognizes audience excess and marks the target
  as `plain_text` without unbounded row loading into memory.

## Consumer integration (DIS-367)

- **Operational errors vs plain text**: Network timeouts, connection drops, or HTTP 5xx
  responses from Servers must NOT be converted to `plain_text`. They represent
  transient operational failures and should be retried or rejected as delivery errors.
  Only an explicit `decision: "plain_text"` in a `200 OK` response indicates that a
  mention should be treated as unformatted raw text.

## Membership identity across asynchronous delivery

The response's `recipients` list contains `{user_id, membership_id}` pairs, sorted by user UUID.
The selected current memberships are read in the same repeatable-read snapshot as authorization
and visibility, using one bounded lookup for the final audience. Communications must preserve each
pair in its transactional outbox; it must never resolve membership again during publication or retry.
A delayed event then belongs to the original incarnation even if the user leaves and rejoins.
The Notifications [consumer contract](../../../discordia-notifications/docs/contracts/channel-mentions-v1.md)
owns projection, read progress, recipient-specific invalidations and lifecycle cleanup.
