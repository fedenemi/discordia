# Settings reads and atomic name/media saves

The [canonical settings v1 contract](adr/0010-server-settings-contract.md) defines
the HTTP/live target. The [media profile](contracts/server-settings-media-v1.md)
defines image operations and storage. Atomic name/icon/banner HTTP saves are
implemented; settings socket delivery and platform integration remain separate.
Full feature rollout still requires those consumers and platform acceptance.

## HTTP requests and validation

Clients use `GET` and `PATCH /api/v1/servers/{server_id}/settings` through Gateway.
Current active membership plus ownership or an explicit `administrator` grant is
required. Other management grants, staff status and UI hints provide no authority.
Channel visibility is unnecessary; mutes do not withdraw settings authority.
GET has no body or query fields and reads authority and metadata in one read-only
repeatable-read snapshot. That observation is not a lease for a later mutation.

Both methods return exactly `server_id`, `name`, nullable `icon_url`, nullable
`banner_url`, and canonical decimal-string `settings_version`. PATCH requires the
observed revision, allows an optional name, and accepts independent `icon_action`
and `banner_action` values `keep`, `remove` or `replace`. Omission means keep.
JSON permits keep/remove; replacement requires exactly one corresponding multipart
`icon`/`banner` file and its explicit replace action. A file with keep/remove or
without an action is invalid. Name normalization and revision limits follow the
canonical contract. Creation JSON/multipart requests remain unchanged.

Reject duplicate/unknown fields, wrong part types, inconsistent actions/files,
null names, numeric revisions and malformed input with the safe settings 422.
Parsing allows only six canonical names, at most two files/four text fields;
each image read is bounded to 5 MiB plus one byte for limit detection. Temporary
uploads close before provider work, including on rejection/cancellation. Both
images must pass MIME/detected-format, container verification, full decode, 5 MiB
and 16-million-pixel limits. Banners additionally require width at least 960,
height at least 320 and an inclusive 2:1-4:1 ratio. Servers does not crop, upscale
or transform uploads. A valid icon plus invalid banner cannot upload or partially
rename the server.

## Transaction and storage boundaries

Authorization precedes revision checks. Nonmembers and missing, suspended or
terminal servers share the same non-disclosing 404; ordinary members receive 403.
Stale saves conflict even for identical desired values. A current no-op retains
timestamp, revision and outbox, including removal of an already-null reference.
A real save commits all requested name/image references, edit timestamp, one
settings revision increment and one minimal outbox intent together. Replacement
always creates a fresh immutable reference even for equal bytes. Ownership,
membership and access/order revisions are preserved. At maximum revision a
changing save fails before uploading or writing; a current no-op remains valid.
Successes and expected Servers errors use `Cache-Control: no-store`.

Replacement saves first check lifecycle, authority, revision and overflow under
the refreshed server fence, then roll back the read/check transaction and release
its connection before uploading icon then banner. A fresh final transaction
reacquires the fence and repeats authority/revision checks before one commit.
Concurrent revocation, ownership change, rename, suspension or deletion cannot be
undone by a late upload. Keep/remove-only saves use just the final transaction and
need no provider. Missing replacement storage returns
`503 {"detail":"Server settings uploads are unavailable"}`; provider failure
returns `502 {"detail":"Server settings upload failed"}` without provider details.

Reuse the existing configured immutable adapters. Two slots per adapter and
two-second network I/O timeouts bound provider work, not total time waiting for a
slot. Cancellation does not stop a synchronous worker: its slot and borrowed
stream remain owned until completion. There are no upload retries, overwrites,
old-object deletions or compensating cleanup. A successful first upload followed
by a failed second upload, denied final check, cancellation or confirmed database
rollback may leave unreferenced objects while stored metadata remains unchanged.
Interruption during commit or a lost acknowledgement can leave the result
unknown: reconcile through a fresh authorized read. Acknowledged saves remain
successful even if a subsequent refresh fails; never resend them automatically.

## Publication and rollout

The existing worker selects `servers.settings_changed.v1` and retains stable IDs,
publisher confirms and retry behavior. Payload is only `server_id` and string
`settings_version`; time is supplied by the envelope. The common outbox access
column retains the unchanged current access revision. HTTP success proves the
local commit, not publication, client refresh or image delivery.

Navigation computes `can_manage_server_settings` in its existing snapshot.
Membership-only internal admission adds the settings revision in the same
statement as membership/access revision. Communications' compatibility parser
accepts old responses and strictly validates present settings revisions; this
alone does not implement settings subscriptions. Required settings consumers
must exist before production publication, and client support must precede full
rollout. No new flag is introduced. Preserve committed settings/outbox data on
rollback and prefer forward repair under the canonical schema restrictions.

New environment variables: **None**. Dependencies: **None**. New migrations:
**Servers 0**; reuse the existing `0010_server_settings` schema.

## Verification

Run `scripts/validate.sh` against an isolated database. Settings tests cover strict
transport/cleanup, decoded image boundaries, authority/no-ops, PostgreSQL lock
waits, upload-gap races and transactional rollback using the concrete local HTTP
adapter and controlled Cloudinary boundary. Existing creation and both adapters'
cancellation/concurrency regressions remain part of validation.

Verify real Users sessions, Gateway saves, another member's stored list/detail
reads, exact image bytes, provider failure/recovery and navigation watches with:

```bash
bash scripts/assert-settings-contract.sh /absolute/path/to/discordia-infra \
  /absolute/path/to/DIS-305/discordia-communications
```

The runner invokes unchanged Infra `local-up.sh` from a private temporary copy,
waits for every healthchecked service, then stops only its own startup process
group to exclude unrelated APK packaging. Both issue images use isolated ports,
keys, networks and volumes. The fixture selects local image storage privately;
its disposable broker bounds Erlang scheduler counts to avoid competing stacks
starving health checks on a many-core host. This changes no deployment settings.
Private startup grace allows slow JVM/bootstrap initialization while retaining
the real readiness probes and their request deadlines.
The runner temporarily makes only its own CDN reject upload credentials, then restores
its private definition to verify confirmed provider failure and recovery. This
avoids conflating a DNS outage with the Gateway's request deadline. Exact uploaded
bytes are read from the origin using returned URL paths. A stale missing App
context falls back to the primary checkout in the generated definition only.
Cleanup removes only test resources; failed diagnostics remain private. This
proves HTTP/provider and existing watch compatibility, not the pending settings
socket protocol or Web/Android settings UI acceptance.
