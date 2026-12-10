# Moderation report message targets v1

Communications owns durable server messages and exposes one internal, metadata-only
decision so Servers can validate a message report. Servers remains responsible for
the reporter's current membership, channel visibility, report persistence,
duplicate prevention, and moderator workflow.

## Internal HTTP contract

Servers calls:

```text
POST /internal/v1/message-report-target-decisions
X-Service-Authorization: <shared internal credential>
Content-Type: application/json
```

The header name is configurable through `INTERNAL_SERVICE_AUTH_HEADER`; the value
comes from `INTERNAL_SERVICE_CREDENTIAL`. Communications authenticates the exact
internal path before FastAPI parses the body or resolves a database dependency.
Missing, invalid, or empty configured credentials return a generic `401` with
`Cache-Control: no-store` and do not reflect request data.

The strict request accepts canonical lowercase UUID strings and no extra fields:

```json
{
  "server_id": "00000000-0000-4000-8000-000000000010",
  "channel_id": "00000000-0000-4000-8000-000000000020",
  "message_id": "00000000-0000-4000-8000-000000000030"
}
```

An exact active server message returns `200` and only stable report metadata:

```json
{
  "server_id": "00000000-0000-4000-8000-000000000010",
  "channel_id": "00000000-0000-4000-8000-000000000020",
  "message_id": "00000000-0000-4000-8000-000000000030",
  "author_user_id": "00000000-0000-4000-8000-000000000040",
  "message_created_at": "2026-11-07T12:00:00Z"
}
```

Malformed input receives generic `422 {"detail":"Invalid request"}`. An absent,
deleted, direct, foreign-server, foreign-channel, or terminally fenced target
receives neutral `404 {"detail":"message_report_target_not_found"}`. These outcomes
deliberately do not distinguish why the supplied target is unavailable.

Every response uses `Cache-Control: no-store`.

## Snapshot and privacy boundary

One primary MongoDB transaction with snapshot read concern observes:

1. the supplied server has no terminal deletion fence;
2. the supplied channel stream belongs to that server and has no deletion fence;
3. the exact message ID belongs to that server and channel and is not a tombstone.

The message query projects only `_id`, `author_id`, and `created_at`. It never reads
or serializes content, attachments, edit history, reactions, profile data, access
tokens, or permission claims. Direct messages are stored in `direct_messages`, not
the server-scoped `messages` collection, so they cannot satisfy this lookup.

The decision is read-only and creates no reservation. A deletion committed after
the transaction snapshot does not invalidate a report that Servers already
committed using the returned stable identifiers. A later call observes the deletion
and returns `404`.

## Rollout and recovery

This endpoint is additive and requires no migration, dependency, broker topology,
or new environment variable. It reuses the existing internal service credential
already used by the exact-sequence endpoint.

Deploy Communications DIS-371 before enabling message report creation in Servers
DIS-370 or its clients. The Servers consumer accepts exactly the five success fields,
requires an aware timestamp, and rejects echoed scope that differs from its request.
If Communications is absent, unavailable, or returns malformed metadata, Servers
fails closed and commits no message report; user reports and existing moderation
report reads remain independent.

Rolling back Communications removes only new message-target validation. It does not
alter messages or reports already retained by Servers.

## Verification

Focused unit and real replica-set tests cover authentication before parsing,
canonical identifiers, strict schemas, exact metadata, missing/deleted/wrong-scope
targets, direct-message rejection, channel/server fences, read-only behavior, and a
deletion race whose first response uses one consistent snapshot and whose next read
observes the tombstone. Compare the provider schema and execute the actual Servers
HTTP adapter tests against a compatible DIS-370 checkout with:

```bash
uv run python scripts/assert-moderation-report-target-contract.py \
  /absolute/path/to/discordia-servers
```
