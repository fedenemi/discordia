# Moderation reports v1

Servers owns report lifecycle, current member/moderator authorization, duplicate
prevention, and review state. Communications owns server-message existence and
authorship. Clients use the public Servers contract through Gateway and never
construct reports from local moderation or message state.

## Public routes

All routes are below `/api/v1/servers/{server_id}/moderation/reports`, require the
existing Gateway-authenticated user identity, and return `Cache-Control: no-store`.
Request and response models reject unknown fields.

### Create a report

`POST /api/v1/servers/{server_id}/moderation/reports`

User target:

```json
{
  "request_id": "00000000-0000-4000-8000-000000000001",
  "target": {
    "type": "user",
    "user_id": "00000000-0000-4000-8000-000000000002"
  },
  "reason": "Description of the inappropriate behavior"
}
```

Message target:

```json
{
  "request_id": "00000000-0000-4000-8000-000000000001",
  "target": {
    "type": "message",
    "channel_id": "00000000-0000-4000-8000-000000000003",
    "message_id": "00000000-0000-4000-8000-000000000004"
  },
  "reason": "Description of the inappropriate behavior"
}
```

The reason is a strict string. Servers trims leading/trailing whitespace, rejects
blank text and null bytes, and accepts at most 500 characters after trimming.

A new committed report returns `201`; an exact retry by the same reporter with the
same `request_id`, target, and normalized reason returns the retained report with
`200`. Reusing that request ID for different input returns
`409 {"detail":"report_request_conflict"}`. A different request against the same
exact target while an earlier report remains pending returns
`409 {"detail":"report_already_pending"}`. Database partial unique indexes are the
final concurrent-writer backstop for both user and message targets.

Creation requires a current active member. A user target must be another current
member of the same server. A new message report additionally requires current
visibility of the supplied text channel and a positive Communications metadata
decision for the exact server, channel, and message. Self/user and own-message
targets return `422 {"detail":"invalid_report_target"}`. Missing or neutral target
outcomes return `404 {"detail":"moderation_report_unavailable"}`. An unavailable or
malformed Communications decision returns
`503 {"detail":"message_report_validation_unavailable"}` and commits no report.

An exact committed message retry requires current membership but does not requery
Communications or require the message/channel to remain available. This makes a
lost-response retry recoverable without changing retained evidence.

### List pending reports

`GET /api/v1/servers/{server_id}/moderation/reports?limit=50&cursor=<report-uuid>`

The default limit is 50 and the accepted range is 1–100. The result contains only
pending reports in descending `(created_at, id)` order:

```json
{
  "server_id": "00000000-0000-4000-8000-000000000010",
  "reports": [],
  "next_cursor": null
}
```

The UUID cursor is an opaque, server-scoped position. It may refer to a report that
was resolved after the prior page so pagination can continue from its immutable
creation position. It is not an authorization lease or a frozen snapshot. Every
page rechecks current owner, explicit administrator, or `ban_members` authority.
Unknown and foreign cursors return the same neutral
`422 {"detail":"invalid_moderation_report_cursor"}` response.

### Resolve a report

`PATCH /api/v1/servers/{server_id}/moderation/reports/{report_id}` accepts exactly:

```json
{"status":"reviewed"}
```

or:

```json
{"status":"dismissed"}
```

It requires the same current moderation authority as listing. The first transition
retains its resolver and timestamp. An authorized repeat of that same terminal state
returns the retained row unchanged; an attempt to replace it with the other state
returns `409 {"detail":"report_already_resolved"}`. Resolving a report performs no
ban, mute, kick, message deletion, permission change, or event publication.

## Public report shape

Every creation, retry, and resolution response has this strict common shape:

```json
{
  "id": "00000000-0000-4000-8000-000000000020",
  "server_id": "00000000-0000-4000-8000-000000000010",
  "reporter_user_id": "00000000-0000-4000-8000-000000000021",
  "request_id": "00000000-0000-4000-8000-000000000001",
  "target": {
    "type": "message",
    "channel_id": "00000000-0000-4000-8000-000000000003",
    "message_id": "00000000-0000-4000-8000-000000000004",
    "author_user_id": "00000000-0000-4000-8000-000000000022",
    "message_created_at": "2026-11-07T12:00:00Z"
  },
  "reason": "Description of the inappropriate behavior",
  "status": "pending",
  "created_at": "2026-11-07T12:01:00Z",
  "resolved_at": null,
  "resolved_by_user_id": null
}
```

A user target contains only `type` and `user_id`. Retained records never contain
message content, attachments, profile names, emails, account state, client-provided
permission claims, internal credentials, or upstream error bodies. Stable UUIDs
remain after membership removal or message deletion. Terminal server deletion
removes every server-scoped report through the existing deletion lifecycle.

## Internal Communications decision

Servers calls this credential-protected endpoint for each new message report:

`POST /internal/v1/message-report-target-decisions`

Request:

```json
{
  "server_id": "00000000-0000-4000-8000-000000000010",
  "channel_id": "00000000-0000-4000-8000-000000000003",
  "message_id": "00000000-0000-4000-8000-000000000004"
}
```

Success is exactly:

```json
{
  "server_id": "00000000-0000-4000-8000-000000000010",
  "channel_id": "00000000-0000-4000-8000-000000000003",
  "message_id": "00000000-0000-4000-8000-000000000004",
  "author_user_id": "00000000-0000-4000-8000-000000000022",
  "message_created_at": "2026-11-07T12:00:00Z"
}
```

Communications returns a neutral `404` for an absent, deleted, direct, or mismatched
server/channel message. Servers rejects extra fields, naive timestamps, and echoed
identifiers that differ from its request. Any other status, invalid response,
timeout, or transport failure fails closed as provider unavailability. Servers sends
the existing internal service credential and never sends the reporter, reason, or a
permission claim. This is a current metadata observation, not a lease against later
message deletion.

## Transaction and rollout contract

Creation and resolution use the existing server-root lock before mutable local
authorization and report rows. Message creation performs a read-only local preflight,
rolls it back before network I/O, and then repeats every local check under that lock.
Provider failure therefore cannot leave a partial report. PostgreSQL owns committed
retry identity, pending uniqueness, retained metadata, and terminal review state.

Apply the integrated head `0016_merge_reports_words`, which preserves migration
`0015_moderation_reports`, before starting this Servers image. Deploy a compatible
Communications internal decision before enabling message-report UI.
Without `COMMUNICATIONS_BASE_URL`, user reports and moderator review still operate,
but new message reports fail safely with `503`. The migration is additive and empty;
its downgrade is allowed only while no report exists. After first use, preserve the
table and use forward repair rather than deleting moderation evidence.
