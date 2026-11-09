# Channel mention options v1

App's shared Web/Android selector consumes this Servers-owned discovery contract
through Gateway. It does not require management permissions and does not expand
the privileged member directory. Communications still calls the
[authoritative mention decisions provider](channel-mention-decisions-v1.md) on send.

## HTTP contract

`GET /api/v1/servers/{server_id}/channels/{channel_id}/mention-options`

Gateway validates the current session, strips client identity headers and supplies
the trusted actor. Clients must use Gateway and never supply trusted identity or
service credentials. The existing protected Servers prefix routes this endpoint;
no Gateway configuration change is needed.

| Query | Contract |
| --- | --- |
| `kind` | Required: `user` or `role` |
| `limit` | Integer 1–50, default 50 |
| `cursor` | Optional opaque continuation, at most 1,024 characters |

Unknown query fields are rejected. Example first request:

```http
GET /api/v1/servers/00000000-0000-4000-8000-000000000100/channels/00000000-0000-4000-8000-000000000200/mention-options?kind=user&limit=50
Authorization: Bearer <current-session-access-token>
```

```json
{
  "options": [
    {"kind": "user", "target_id": "00000000-0000-4000-8000-000000000300"}
  ],
  "next_cursor": null,
  "can_mention_everyone": false
}
```

A role option is exactly `{ "kind": "role", "target_id": "<UUID>", "name": "Engineers" }`.
User options contain no profile, membership audit, assignments or permissions.
App resolves names with its existing profile reader and uses UUID fallbacks when
names are unavailable. `everyone` is not a pageable option: App can offer it when
`can_mention_everyone` is true. This hint never promises audience quota admission.
Roles with no visible recipients are still valid targets, as in DIS-366.

All successful and expected validation, identity, cursor and authorization failures
are `Cache-Control: no-store`. Invalid query/path input returns the fixed
`422 {"detail":"Invalid mention options query"}` without echoing rejected data.
Malformed/foreign cursors return `422 {"detail":"Invalid mention options cursor"}`.
Unavailable resources, foreign scope, voice channels and denied sending share
`404 {"detail":"Mention options unavailable"}`. Gateway/session failures retain
the existing edge contract. Unexpected database failures are not disguised as empty
pages or policy denials; callers must retain their draft and explicitly retry.

## Policy, pagination and lifecycle

Every page reuses DIS-366's sending decision: current membership, active server,
text channel, effective visibility and sending grants, channel overrides and no
active author mute. Owner/administrator bypass does not bypass mute, membership,
server lifecycle or channel kind.

User options include only current memberships with effective channel visibility,
using DIS-366's shared SQL predicate before LIMIT. Recipient mutes do not remove
visibility. Role options and the everyone hint require server-level
`mention_everyone` or owner/administrator bypass. Without that authority, a valid
role request returns an empty terminal page and false hint. This permission stays
outside channel overrides. No administrative roster policy is changed.

One read-only repeatable-read transaction covers authorization and options; rollback
releases its connection on success, failure or cancellation. SQL transfers at most
`limit + 1` rows, without profile calls, total counts or per-option queries. User
pages reuse `(server_id, joined_at, id)` ordering/index; roles use the existing
server/hierarchy ordering. Keyset positions survive deletion of an anchor row.

Cursors bind kind, server, channel and actor membership incarnation. They are
positions, not secrets, authorization capabilities or frozen snapshots. Each page
uses current policy; grants, visibility, joins and role order may change between
requests. Clients restart discovery after scope/session changes and refreshes,
discard old in-flight results, and avoid merging pages across those lifecycles.
After leave/rejoin, a previous incarnation's cursor is rejected. Role reordering
can move options across positions: refresh from the first page rather than treating
a completed scan as an immutable catalog. Only a null cursor signals completion
of the current scan; clients filter names over loaded pages, not server-side.

## Reusable fixtures and verification

`tests/fixtures/mention-options-v1.json` supplies deterministic user, role, denied
and empty pages for downstream client fixtures. Names are fixture-only profile
reader results, never extra fields on user options. These examples do not replace
runtime validation or claim that their IDs exist in a real backend.

Run policy/HTTP tests and real PostgreSQL tests with the repository environment:

```bash
.venv/bin/pytest tests/modules/community/test_mention_options.py -q
RUN_POSTGRES_INTEGRATION_TESTS=1 TEST_DATABASE_ENV_FILE=<isolated-env-file> \
  .venv/bin/pytest tests/integration/test_mention_options.py -q
bash scripts/assert-mention-options-contract.sh \
  ../discordia-infra/.env.test.example ../discordia-infra/compose.test.yaml
```

The Gateway runner builds current Users/Servers/Gateway providers into a uniquely
named disposable project with tmpfs databases and random loopback ports. It reuses
the maintained role fixture preparation and tests ordinary-writer discovery,
pagination, administrative-directory denial, identity forgery at Gateway and direct
ingress, current mass grants, current mutes and revoked sessions. Other routes use
an echo fixture only to satisfy Kong's unrelated upstream configuration; none of
those providers is used as mention authority. No deployment or user stack is used.

Full validation is `TEST_DATABASE_ENV_FILE=<isolated-env-file> bash scripts/validate.sh`
with workspace `uv` on PATH. Results for this implementation are recorded in the
handoff, rather than treated as a permanent guarantee in this contract.

New environment variables, migrations and dependencies: **None**. The existing
DIS-366 `0017_mention_everyone` migration and compatible provider are prerequisites;
this endpoint adds no migration. Deploy Servers before enabling App discovery.
Rolling back this read-only endpoint requires no data rollback; App must handle
an unavailable selector without changing stored messages or inventing authority.

### Local verification record — 2026-11-08

- Policy and transport: `.venv/bin/pytest tests/modules/community/test_mention_options.py -q`
  exited 0, **27 passed**.
- Real PostgreSQL: `RUN_POSTGRES_INTEGRATION_TESTS=1 TEST_DATABASE_ENV_FILE=/tmp/dis369-db.env
  .venv/bin/pytest tests/integration/test_mention_options.py -q` exited 0,
  **16 passed**. The isolated database used PostgreSQL 17.9 and distinct migration/runtime roles.
- Real Gateway: `bash scripts/assert-mention-options-contract.sh
  ../discordia-infra/.env.test.example ../discordia-infra/compose.test.yaml` exited 0.
  The run includes real logout/session revocation.
- Full validation: `PATH="/home/ariel/Facultad/Discordia/.bin:$PATH"
  TEST_DATABASE_ENV_FILE=/tmp/dis369-db.env VALIDATION_IMAGE=discordia-dis369-validation:local
  bash scripts/validate.sh` exited 0: lock/dependency checks, Ruff, formatting,
  **2,356 tests passed**, **90.59% coverage**, no skips or warnings, runtime image build
  and non-root/no-dev-tool checks.
- Reusable fixture pages validate against `MentionOptionsPage`; the runner passes
  `bash -n`; new production/probe functions meet the 50-line limit.

This verifies Servers against the local DIS-366 prerequisite; App shared logic and
Web/Android visual acceptance remain separate work. No commits or publication were performed.
