# 0008: Fence and deliver terminal server deletion

## Decision

`DELETE /api/v1/servers/{server_id}` reuses the administrative actor validated for
DIS-241. Servers authorizes global staff before persistence and requires the current,
case-sensitive server name in `confirm_server_name`. Community ownership and role
grants never authorize this operation.

The accepting PostgreSQL transaction locks the active server root, advances its
`access_version`, records `deleted_at` and the staff actor, clears the icon reference
and owner/default pointers, and removes every Servers-owned operational child:
channels, categories, roles and permissions, memberships and assignments, mutes,
bans, ownership transfers, invitations, older channel tombstones, and obsolete
outbox rows. It retains only the non-restorable server audit root, a
`server_deletions` operation, and one `servers.server_deleted.v1` outbox row. All
supported community writers take the same active root lock, so a writer either
commits before this transaction and is included in its cleanup, or resumes afterward
and observes the terminal fence.

The source envelope has one stable outbox UUID:

```json
{
  "id": "<deletion-event-uuid>",
  "type": "servers.server_deleted.v1",
  "occurred_at": "<UTC-date-time>",
  "payload": {
    "server_id": "<server-uuid>",
    "access_version": 9,
    "requested_by_user_id": "<staff-user-uuid>",
    "requested_at": "<UTC-date-time>"
  }
}
```

Communications and Notifications delete only their owned data and publish these
separate receipts through `discordia.events`:

- `communications.server_history_deleted.v1` carries `server_id`,
  `deletion_event_id`, and `purged_at`.
- `notifications.server_state_deleted.v1` carries `server_id`, `source_event_id`,
  and `completed_at`.

Servers accepts a receipt only when its server and source event match the retained
operation and outbox row. Duplicate delivery preserves the first owner timestamp.
The operation receives `completed_at` only after both owners have acknowledged.

## Why

Calling foreign databases from the administrative request could expose a server as
active after partial deletion and would make availability depend on three services.
The local transaction is the immediate authority fence; the outbox and receipts make
remote cleanup durable and independently retryable.

A retained active-looking root without a shared mutation lock would allow a channel
or category insertion to commit after cleanup. Physically dropping the root would
discard creation idempotency and require weakening the existing outbox foreign key.
The terminal root plus one shared lock preserves both constraints while preventing
new operational children. No code path clears `deleted_at` or recreates its graph.

## Failure and recovery

- Broker failure leaves the stable outbox row pending. The publisher retries with
  bounded backoff and the same event UUID.
- Invalid or incompatible receipts go to the existing Servers dead-letter queue.
  Transient database failures requeue the message; Servers acknowledges only after
  its receipt transaction commits.
- An HTTP retry with the same name returns the retained operation and event UUID.
  A mismatched confirmation remains `409`, including after deletion completed.
- Staff discovery and every member/internal access path exclude terminal roots.
  Retrying the original creation request returns `410`; it cannot restore the server.
- The icon reference is removed, but this operation does not delete provider bytes.
  Existing immutable-storage orphan handling remains a separate provider concern.
- Deploy Communications and Notifications consumers and declare their queues before
  enabling the Servers producer. Apply migration `0008_server_deletion` before the
  new Servers image. Once any deletion is retained, downgrade is deliberately refused;
  repair the new version forward rather than clearing fences, receipts, or history.
