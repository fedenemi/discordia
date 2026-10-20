# Settings reads and name-save stage

The [canonical settings v1 contract](adr/0010-server-settings-contract.md) defines
the complete HTTP/live target. The [media profile](contracts/server-settings-media-v1.md)
defines image operations and storage. The current implementation exposes only
the name/keep portion; media saves and the settings socket/client delivery path
remain pending. Do not enable clients expecting the complete contract yet.

## Available HTTP surface

Clients use `GET` and `PATCH /api/v1/servers/{server_id}/settings` through Gateway.
Current active membership plus ownership or an explicit `administrator` grant is
required. Other management grants, staff status and UI hints provide no authority.
Channel visibility is unnecessary; mutes do not withdraw settings authority.
GET has no body or query fields and reads authority and metadata in one read-only
repeatable-read snapshot. That snapshot is not a lease for a later mutation.

Both methods return exactly `server_id`, `name`, nullable `icon_url`, nullable
`banner_url`, and canonical decimal-string `settings_version`. PATCH accepts JSON
or multipart text fields: required `settings_version`, optional `name`, and
optional `icon_action`/`banner_action` with only `keep`. Omission preserves imagery.
Name normalization and revision limits follow the canonical contract exactly.

Every file or remove/replace action rejects the entire request with the canonical
safe settings 422, including a combined rename. Duplicate/unknown fields, null
names, numeric revisions and malformed input also reject without mutation. Files
are rejected at multipart headers before spooling; text fields and part counts
are bounded. All parsed form resources are closed on exit. The existing creation
JSON/multipart contracts are unchanged.

Authorization precedes stored revision checks. Nonmembers and missing, suspended
or terminal servers share the same non-disclosing 404; ordinary members receive
403. Stale saves conflict even for identical names. A current no-op retains the
timestamp, revision and outbox. A real rename commits name, edit timestamp, one
settings revision increment and one minimal outbox intent together. Imagery,
ownership, membership and access/order revisions are preserved. The canonical
maximum-version rule allows current no-ops but rejects changes without writes.
Expected Servers errors and successes use `Cache-Control: no-store`.

Navigation adds `can_manage_server_settings` as a presentation hint within its
existing snapshot. Internal membership-only navigation admission adds the
independent string `settings_version` in the same statement as membership and
access revision. Zero-role members remain admitted without metadata edit rights.

## Publication and rollout

The existing worker selects `servers.settings_changed.v1` and retains stable IDs,
publisher confirms and retry behavior. Payload is only `server_id` and string
`settings_version`; time is supplied by the envelope. The common outbox access
column retains the current unchanged access revision. A successful HTTP save
proves the local commit, not publication, client refresh or image delivery.

Deploy compatible Communications parsing before the additive admission response.
The parser accepts old responses without a settings revision and strictly
validates present revisions; this alone does not implement settings subscriptions.
All required settings consumers must exist before production publication, and
complete media/client support must precede full feature rollout. No new flag is
introduced. Environment variables: **None**. Dependencies: **None**. New migrations:
**Servers 0; Communications 0**; the existing settings schema is reused.

Preserve committed settings and outbox data on rollback; prefer compatible forward
repair. Lost commit/HTTP acknowledgements require a fresh authorized read rather
than automatic mutation retry. A failed subsequent refresh cannot undo an
acknowledged save. The canonical contract contains the complete save-to-refresh
sequence, consumer ownership and schema rollback restrictions.

## Verification

Run Servers' full `scripts/validate.sh` against an isolated test database. The
settings tests cover strict transport, normalization/revision boundaries, current
authority, no-ops, actual PostgreSQL lock waits and transactional rollback.

Verify real Users sessions, Gateway saves, another member's list/detail reload
and existing navigation watches with:

```bash
bash scripts/assert-settings-contract.sh /absolute/path/to/discordia-infra \
  /absolute/path/to/DIS-305/discordia-communications
```

The runner invokes unchanged Infra `local-up.sh` from a private temporary copy
and waits for every healthchecked service. It then stops its own startup process
group, excluding the unrelated APK packaging phase. Both issue images use isolated ports,
keys, networks and volumes; the developer environment and running project are
preserved. A stale missing App context falls back to the primary App checkout in
the generated definition only. Cleanup removes only the test project and its
images/volumes; failed diagnostics remain private. The runner proves HTTP and
existing watch compatibility, not the pending settings socket protocol or Web/
Android settings UI acceptance.
