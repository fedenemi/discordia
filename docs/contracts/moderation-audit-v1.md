# Moderation audit v1

Servers owns the append-only moderation audit log and its read authorization.
Web and Android consume the public catalog through Gateway. Communications owns
message deletion and publishes the content-free event defined below; it never
writes Servers data directly.

## Public catalog

`GET /api/v1/servers/{server_id}/moderation/audit` accepts only `limit` (default
50, range 1–100) and an optional opaque `cursor`. Every page rechecks that the
caller is a current member of an active server and is the owner, an explicit
administrator, or has `ban_members`. A cursor is a server-scoped position, not
an authorization lease or a frozen snapshot.

A successful response is newest first by `(occurred_at, id)` and has exactly:

```json
{
  "server_id": "00000000-0000-4000-8000-000000000001",
  "entries": [
    {
      "id": "00000000-0000-4000-8000-000000000002",
      "action": "user_banned",
      "actor_user_id": "00000000-0000-4000-8000-000000000003",
      "target_user_id": "00000000-0000-4000-8000-000000000004",
      "occurred_at": "2026-10-31T12:00:00Z",
      "channel_id": null,
      "message_id": null
    }
  ],
  "next_cursor": null
}
```

The action vocabulary is `member_muted`, `member_mute_revoked`, `user_banned`,
`user_ban_revoked`, and `message_deleted_by_moderator`. Entries contain stable
user IDs only. They never expose profile data, reasons, deleted content, account
state, source event IDs, or broker metadata. Clients resolve names through the
appropriate Users contract.

All successes and expected errors use `Cache-Control: no-store`:

| Status | Meaning |
| --- | --- |
| 401 | Existing protected Gateway identity contract. |
| 403 | Current member lacks moderation authority. |
| 404 | Server or current membership is unavailable. |
| 422 | Query or cursor is malformed, absent, or belongs to another server. |

Pages are current observations. New entries may appear before an existing page,
and server deletion removes all entries through Servers' terminal lifecycle.

## Communications event

Communications publishes one persistent, publisher-confirmed event after a
moderator deletes another user's committed message:

```json
{
  "id": "00000000-0000-4000-8000-000000000011",
  "type": "communications.message_deleted_by_moderator.v1",
  "occurred_at": "2026-10-31T12:00:00Z",
  "payload": {
    "server_id": "00000000-0000-4000-8000-000000000001",
    "channel_id": "00000000-0000-4000-8000-000000000012",
    "message_id": "00000000-0000-4000-8000-000000000013",
    "actor_user_id": "00000000-0000-4000-8000-000000000003",
    "target_user_id": "00000000-0000-4000-8000-000000000004",
    "deleted_at": "2026-10-31T12:00:00Z"
  }
}
```

The envelope and payload reject unknown fields. `occurred_at` must equal
`deleted_at`, and actor and target must differ. Servers accepts the event only
for an active known server and rejects a known channel owned by another server.
An absent channel remains acceptable because delayed delivery may follow channel
deletion.

The envelope `id` is the stable Communications outbox identity. Servers inserts
it through a dedicated durable work queue and a unique database constraint. An
exact duplicate is a no-op; concurrent, reordered, or delayed delivery cannot
create another row. Reusing the same ID with changed facts is invalid and is
dead-lettered. Transient database failures are requeued. No message body, reason,
profile field, credential, or client-supplied permission claim is permitted.

## Transaction and rollout guarantees

Servers inserts mute/ban create and manual-revocation entries inside the existing
authoritative transaction. Rollback therefore removes both the moderation change
and its audit entry. Natural mute expiry and message self-deletion create no entry.

Migration `0015_moderation_audit` creates the table and backfills only mute and
ban actions reconstructable from retained Servers rows. Historical message
deletions are not fabricated. Drain old Servers writers, apply the migration,
start the compatible Servers image, then enable the compatible Communications
producer. Downgrade refuses retained audit history; use forward repair after use.
