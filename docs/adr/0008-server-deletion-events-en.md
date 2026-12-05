> English translation of [`0008-server-deletion-events.md`](0008-server-deletion-events.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# 0008: Fence and deliver terminal server deletion

## Context

Deleting a server touches data owned by three services: Servers, Communications
and Notifications. The deletion must take effect at once and must never leave a
partially deleted server looking active, yet it cannot depend on all three
services being available in one request. Community writers keep running while
the deletion commits, so a channel or category insertion must not slip in after
the cleanup. The server root row also carries creation idempotency and is
referenced by the outbox foreign key, so simply dropping it is not free.
Both platform staff and community owners need the operation, with an explicit
name confirmation and a safe way to recover a lost response.

## Decision

The staff command, [owner API](#owner-api-v1), private recovery and durable purge
flow below are implemented. Servers owns authorization and operation progress;
shared client lifecycle decisions belong to the App contract.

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

<a id="agreed-owner-api-v1--awaiting-dis-310"></a>

## Owner API v1

### Transport and explicit confirmation

Clients call only Gateway. The new owner command is
`POST /api/v1/servers/{server_id}/deletion`; recovery is bodyless
`GET /api/v1/servers/{server_id}/deletion`. Both use the existing protected Servers
prefix, so no Gateway routing change is required. The staff
`DELETE /api/v1/servers/{server_id}` keeps its authorization, confirmation, `202`
response, numeric `access_version`, and administrative replay behavior.

The owner POST accepts exactly one required JSON string:

```json
{"confirm_server_name":"  Study group  "}
```

Reuse `DeleteServerRequest` confirmation semantics: raw string length is 1–100
characters before trimming; reject null bytes anywhere, then apply Python
`str.strip()`, reject blank or remaining non-printable content, and preserve case,
internal spaces, and Unicode code points. There is no case folding or Unicode
normalization. Consequently outer whitespace accepted by `strip()` is ignored,
while an internal tab or newline is invalid. Missing/null/non-string fields,
extra fields, blank input and excessive raw length receive safe `422` responses.
An empty request cannot accept a deletion. Cancelling before submission sends no
command. Cancelling local I/O after submission cannot roll back a possible server
commit; keep that outcome uncertain until read-only recovery establishes it.

The normalized confirmation must equal the current stored server name after the
mutation lock is acquired. A mismatch is:

```json
{"detail":"Server name confirmation does not match"}
```

This is `409`, exposes no replacement name, and makes no change. Read the current
server again and require another explicit confirmation; do not automatically
replace the submitted name. Existing creation normalization and these confirmation
rules are the baseline. A future settings/rename writer agreed in DIS-300 must
take the same server lock; DIS-302 does not add a rename endpoint or name revision.

### Authorization and ordering

Gateway supplies the current authenticated user. Never accept actor IDs,
membership IDs, staff flags or audit facts in the body. New owner commands require
a current membership whose ID equals the active server's `owner_membership_id`.
The owner may have zero role grants; `administrator`, `manage_roles`, role names
and platform staff authority do not substitute for ownership on the owner route.
An active server has neither suspension nor terminal deletion state.

The following matrix describes a well-formed POST before terminal deletion:

| Actor / server state | Owner POST | Existing staff DELETE |
| --- | --- | --- |
| Current owner, active server, correct confirmation | `202`, one terminal operation | `403` unless also current staff |
| Current non-owner administrator or role manager | `403 Current owner required` | `403` unless also current staff |
| Ordinary current member | `403 Current owner required` | `403` unless also current staff |
| Former owner who remains a member | `403 Current owner required` | `403` unless also current staff |
| Former member, foreign user or nonmember | `404 Server not found` | Staff policy applies independently |
| Current staff who is a non-owner member | `403 Current owner required` | Existing confirmed deletion is allowed |
| Current staff who has no membership | `404 Server not found` | Existing confirmed deletion is allowed |
| Suspended server, including its current owner | `404 Server not found` | Current staff can delete it |
| Missing server | `404 Server not found` | Existing `404` after staff authorization |

Servers must resolve the current membership and owner again under the existing
server-first mutation lock, after any wait and before name comparison or writes.
Do not authorize from App hints or a pre-lock membership snapshot. Check active
server/membership before reporting owner denial, and ownership before comparing
the name. Expected owner POST errors use these exact safe bodies:

```json
{"detail":"Current owner required"}
```

```json
{"detail":"Server not found"}
```

The first is `403`; the second is `404` for missing, suspended or inaccessible
servers and nonmembers. Malformed UUID/body inputs are `422`. Invalid trusted
user identity uses the existing `401` contract. The recovery GET also validates
the existing single canonical trusted staff header to decide current staff
access; a malformed/missing/duplicate staff header is the existing `401`.
Gateway session/ingress errors retain their existing meanings. All new successes
and expected Servers validation, identity and domain errors are
`Cache-Control: no-store`; error responses never echo submitted confirmation.

If an ownership-transfer acceptance commits first, its former owner can no longer
start deletion: a retained membership receives `403`, an absent one receives
`404`. If deletion acquires the lock first, its commit removes the pending
transfer with the graph; transfer acceptance cannot resurrect the server. A
rename committed first from `Study group` to `Study group II` makes the old
confirmation return `409`. If deletion commits first, a later rename fails the
terminal fence. The contract confirms the current name, not a reserved historical
revision; renaming back to the identical name does not independently conflict.

### Result and safe recovery

A new owner POST returns `202` only after the terminal local transaction commits.
An authorized exact terminal replay also returns `202`, even if purge has already
completed. Recovery GET returns `200`. Both new routes return the same unwrapped
six-field operation representation:

```json
{
  "server_id":"00000000-0000-4000-8000-000000000025",
  "deletion_event_id":"00000000-0000-4000-8000-000000000302",
  "access_version":"9007199254740993",
  "status":"pending",
  "requested_at":"2026-10-19T21:00:00Z",
  "completed_at":null
}
```

UUIDs are strings; timestamps are aware UTC instants. `access_version` is a
canonical decimal string from `"1"` through `"9223372036854775807"`: no signs,
leading zeros, whitespace, fractions or overflow. App must retain it as a string
or lossless integer, never round it through JavaScript `Number`. This projection
does not change the stored bigint, existing staff numeric response, or numeric
event payload. `requested_at` is the recorded request instant, not an assertion
that the transaction committed at that exact instant.

`status` is exactly `pending` with `completed_at: null`, or `completed` with a
non-null `completed_at` no earlier than `requested_at`. These are the only fields:
no retained name, actor IDs, per-consumer timestamps or operational graph. After
both correlated receipts commit the same operation may read:

```json
{
  "server_id":"00000000-0000-4000-8000-000000000025",
  "deletion_event_id":"00000000-0000-4000-8000-000000000302",
  "access_version":"9007199254740993",
  "status":"completed",
  "requested_at":"2026-10-19T21:00:00Z",
  "completed_at":"2026-10-19T21:00:08Z"
}
```

The retained `ServerDeletion.requested_by_user_id`, not membership, authorizes
the original requester after cleanup clears `owner_membership_id` and removes
memberships. No historical-owner lookup or new audit field is required.

| Actor after terminal deletion | Recovery GET | Owner POST replay with retained matching name |
| --- | --- | --- |
| Retained requester with a valid current session | `200`, stable operation | `202`, stable operation, no writes |
| Current staff who is not the requester | `200`, stable operation | `404`; use the existing staff DELETE for administrative replay |
| Former owner/member, neither requester nor current staff | Non-disclosing `404` | Non-disclosing `404` |
| Other user who knows the server or event UUID | Non-disclosing `404` | Non-disclosing `404` |
| No retained operation | Non-disclosing `404` | Evaluate the fresh active-owner command rules |

GET has no request body, name confirmation, event ID parameter or side effects.
The server UUID is sufficient for lost-response recovery; the event UUID is an
operation identity, never a bearer credential. GET returns the same
`404 {"detail":"Server deletion not found"}` for no operation and unauthorized
access. It does not fall back to server, membership or staff-list discovery.

Terminal owner POST first checks the retained requester identity. Other actors
receive that same non-disclosing deletion `404` before any retained-name
comparison; knowing the name does not confer access. Only the requester may
compare confirmation with `server_name` and receive the existing mismatch `409`.
This also permits the recorded requester of a staff-initiated deletion to replay
the already terminal operation; it grants no authority to start owner deletion.
Existing staff DELETE continues to allow any currently authorized staff actor
to replay with the retained name. Current staff authority is checked on each
request; losing staff status removes GET access unless that user is the requester.

Concurrent owner requests serialize on the existing server fence. After a failed
active lock, re-read the retained operation so a same-requester confirmed duplicate
returns the winner's UUID. Owner/staff races retain one operation for the server;
the winner becomes `requested_by_user_id`. A losing owner who is not that requester
cannot discover a staff-initiated operation. GET can briefly return `404` while an
accepting transaction is uncommitted; this does not prove the command failed.

For example, Alice confirms deletion, the commit succeeds, and the HTTP response
is lost. After signing in again as the same user she may explicitly GET using the
server UUID, despite having no membership. It returns the pending or completed
operation without sending another destructive command. Bob, a non-staff former member,
receives only `404` from both terminal recovery and replay, even with the old
name. If no response, malformed success data or `404` leaves Alice uncertain,
the client must not claim success or automatically resend POST. A separate new
attempt requires fresh authoritative owner/server data and explicit confirmation.
DIS-303 owns the detailed state, callback retirement and platform cleanup rules.

### Durable cleanup, compatibility and rollback

Reuse `server_deletion.py`, `server_deletion_repository.py`, the retained server
root and `ServerDeletion` row. One accepting transaction advances the access
version once, removes the Servers-owned graph, records the requester and retained
name, and stages one outbox event whose UUID equals `deletion_event_id`. There is
no new request-ID namespace, second purge workflow, direct foreign-database
deletion, or restoration path.

The existing event/receipt wire shapes and queues above remain unchanged.
`requested_by_user_id` means the authenticated initiating user, now potentially
an owner as well as staff. Communications validates it as UUID; Notifications
validates it as UUID and retains it in its fence. Neither consumer queries staff
authority or makes this field an authorization decision. Servers is the source
of command authorization. Consumer comments describing this as a staff user do
not create a runtime staff requirement. Event versions do not change.

For the same operation, the unchanged source event carries a numeric revision
and the owner's user UUID as the requester:

```json
{
  "id":"00000000-0000-4000-8000-000000000302",
  "type":"servers.server_deleted.v1",
  "occurred_at":"2026-10-19T21:00:00Z",
  "payload":{
    "server_id":"00000000-0000-4000-8000-000000000025",
    "access_version":9007199254740993,
    "requested_by_user_id":"00000000-0000-4000-8000-000000000101",
    "requested_at":"2026-10-19T21:00:00Z"
  }
}
```

For the example operation, the existing Communications receipt is:

```json
{
  "id":"00000000-0000-4000-8000-000000000226",
  "type":"communications.server_history_deleted.v1",
  "occurred_at":"2026-10-19T21:00:04Z",
  "payload":{
    "server_id":"00000000-0000-4000-8000-000000000025",
    "deletion_event_id":"00000000-0000-4000-8000-000000000302",
    "purged_at":"2026-10-19T21:00:04Z"
  }
}
```

The existing Notifications receipt uses its different correlation key:

```json
{
  "id":"00000000-0000-4000-8000-000000000227",
  "type":"notifications.server_state_deleted.v1",
  "occurred_at":"2026-10-19T21:00:08Z",
  "payload":{
    "server_id":"00000000-0000-4000-8000-000000000025",
    "source_event_id":"00000000-0000-4000-8000-000000000302",
    "completed_at":"2026-10-19T21:00:08Z"
  }
}
```

Either receipt may arrive first; the operation remains `pending`. Duplicate
delivery preserves the first recorded acknowledgement for that owner, and a
duplicate after completion preserves `completed_at`. Only both matching
`server_id` and source-event UUID receipts can complete the operation. An
unknown/wrong-source receipt is rejected through the existing dead-letter path,
not treated as progress for another server. Servers records local acknowledgement
times at receipt handling; it does not copy the payload times into its audit.

For example, RabbitMQ is unavailable after the local commit. POST still returns
`202 pending`, the community is terminal, and the stable outbox row remains
retryable. The publisher later delivers that same UUID. Notifications can finish
first while Communications retries; GET stays pending until both receipt
transactions commit. Publisher confirms and WebSocket `server_deleted` signals
are not evidence of full purge. An acknowledged POST or authorized operation GET
establishes local terminal absence and permits retiring that workspace; only a
validated `completed` operation permits displaying completed remote purge.

No environment variable, dependency, schema/index migration or new realtime
notification is required by this contract. Existing audit fields also support
recovery of old staff operations without backfill. Deploy the new routes before
clients use them; preserve the current consumer-before-producer deployment
requirement. Rolling back endpoint code removes owner/status availability without
undoing terminal roots, purges, audit, receipts or pending outbox work. Never
clear them to restore availability: recovery after deletion is forward-only.

### Verification

The deletion policy, HTTP and PostgreSQL tests cover strict response projection,
staff regressions, private retained recovery, receipt correlation and server-lock
races. `bash scripts/validate.sh` runs the complete Servers checks against an
isolated test database. The disposable
`scripts/assert-owner-server-deletion-contract.sh ENV_FILE COMPOSE_FILE` runner
uses real Users sessions, Gateway, RabbitMQ and both consumers to prove local
acceptance during a broker outage, eventual purge, correlated completion and
preservation of a neighboring community. It records the source revisions used.
The canonical sequence is maintained in
[Servers architecture](../architecture-en.md#administrative-and-owner-server-deletion).

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision above is unchanged._

**Recorded** marks an option this record or a linked document already rejects;
the reason is lifted from there. No comparable option outside the record is
added here.

- **Recorded — deleting the other services' data from the administrative
  request.** Calling foreign databases could expose a server as active after a
  partial deletion and would make availability depend on three services
  ("Why").
- **Recorded — keeping an active-looking root without a shared mutation lock.**
  A channel or category insertion could commit after the cleanup ("Why").
- **Recorded — physically dropping the server root row.** It would discard
  creation idempotency and require weakening the outbox foreign key ("Why").
- **Recorded — a new request-ID namespace, a second purge workflow, direct
  foreign-database deletion or a restoration path for the owner API.** The owner
  route reuses the existing deletion service, retained root, operation row and
  event ("Durable cleanup, compatibility and rollback").
- **Recorded — resending the destructive POST automatically after a lost
  response.** Recovery is a read-only GET by server UUID; the client must not
  claim success or resend without fresh data and explicit confirmation ("Result
  and safe recovery").
- **Recorded — the deletion event UUID as a bearer credential for recovery.** It
  is an operation identity; recovery is authorized by the retained requester or
  current staff authority.
- **Recorded — a historical-owner lookup or a new audit field to authorize
  recovery.** The retained `ServerDeletion.requested_by_user_id` is enough after
  memberships are removed.
- **Recorded — publisher confirmation or the WebSocket `server_deleted` signal
  as proof of purge.** Only both correlated receipts complete the operation.
- **Recorded — downgrade or restoration as rollback.** Once a deletion is
  retained, downgrade is refused and recovery is forward-only ("Failure and
  recovery").

## Consequences

- Deletion is terminal. The retained root blocks every member, staff discovery
  and internal access path, and no code path restores the server; retrying the
  original creation request returns `410`.
- Acceptance proves only the local fence. The operation stays `pending` until
  both matching owner receipts commit; publisher confirmation and the WebSocket
  `server_deleted` signal are not evidence of purge.
- Remote cleanup is at least once. A broker outage leaves the stable outbox row
  pending, and the same event UUID may be delivered again.
- The icon reference is cleared, but provider bytes are not deleted by this
  operation.
- Deployment order is fixed: consumers and their queues before the producer,
  and the migration before the new Servers image. Once a deletion is retained,
  downgrade is refused and recovery is forward-only.
