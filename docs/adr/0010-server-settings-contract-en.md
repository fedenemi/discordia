> English translation of [`0010-server-settings-contract.md`](0010-server-settings-contract.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# Server settings HTTP and live consistency contract v1

Status: accepted v1 contract. Atomic name/icon/banner HTTP saves, settings outbox
publication and navigation-admission compatibility are implemented. Settings
socket delivery and platform integration remain pending. This document
is normative for the complete capability; the [implementation guide](../server-settings.md)
and current OpenAPI describe the available stage. Do not enable clients expecting
the full live contract before its consumers and platform integration are available.

Servers owns settings, authorization, revisions and the transactional outbox.
App Shared owns transport mapping, draft state and observation reconciliation;
Web and Android own presentation and platform file/lifecycle integration.
Communications delivers membership-authorized invalidations, not settings data.
Gateway retains routing and session enforcement. Notifications has no consumer.

## Context

A server's owner or administrator edits its name, icon and banner, and every
member sees that metadata in lists, sidebars and open views, including servers
they have not opened. Two editors can save at the same time, so a stale save
must not overwrite a newer one or discard an unsaved draft. Replacement images
are uploaded to an external provider outside the database, and authority,
ownership or the server itself can change during that upload. The existing navigation watch covers one
server per socket and tracks access revisions, so it cannot carry independent
settings revisions for many visible servers.

## Decision and existing boundaries

Live refresh covers every visible server entry, including an unopened server in
a sidebar. Saves reject stale revisions, and a remote save preserves dirty
drafts until explicit reload. Reload alone cannot satisfy this live behavior.
The current navigation watch has one server per socket and uses access revisions;
settings need independent revisions and multiple scopes.

Reuse the existing server-first mutation fence, operation-scoped sessions,
member navigation reads, immutable image storage, community outbox, per-instance
Communications queues and authenticated Gateway `/ws`. Do not reinterpret
`access_version`, `order_version` or `servers.permissions_changed.v1` as metadata.
The existing [navigation contract](https://github.com/discordia-is2/discordia-infra/blob/main/docs/contracts/server-navigation-v1.md)
continues to govern channel visibility and its separate watch.

The sibling [media/data contract](../contracts/server-settings-media-v1.md),
owned by DIS-301, defines stored banner data, decoded media validation, image
input/cropping, provider bounds, schema/readiness and migration rollback. That
profile and this HTTP/live contract must be reviewed together and agree before
dependent implementation begins.
This document owns endpoint paths, HTTP envelopes/actions, authorization, names
and live consistency; the sibling must not define a second settings transport.

## Protected HTTP interface

Clients call only Gateway. It supplies authenticated identity from the current
Users session; request fields never supply actor, owner, staff status, image URL,
provider identity or trusted headers. The paths are:

| Method and path                              | Request                        | Success                            |
| -------------------------------------------- | ------------------------------ | ---------------------------------- |
| `GET /api/v1/servers/{server_id}/settings`   | Bodyless, no query fields      | `200`, complete settings           |
| `PATCH /api/v1/servers/{server_id}/settings` | Strict JSON or multipart below | `200`, complete committed settings |

`server_id` is a UUID. Every success and expected Servers-owned validation,
identity or domain error uses `Cache-Control: no-store`. Gateway keeps its
existing `invalid_session`, `session_validation_unavailable` and ingress errors.
Malformed trusted identity retains `401 {"detail":"Invalid user identity"}`.

### Complete response and revisions

GET and PATCH return exactly this unwrapped shape; URLs are examples, not uploads:

```json
{
  "server_id": "7a4e1543-7718-469d-8a54-28d19950ac71",
  "name": "Study Group",
  "icon_url": "https://images.example.test/server/icon-a.png",
  "banner_url": null,
  "settings_version": "7"
}
```

All five fields are required. URLs are server-owned references or null. The
revision is a canonical decimal JSON string from `"1"` through
`"9223372036854775807"`: no signs, leading zeros, whitespace, zero, fraction,
numeric JSON value or overflow. Preserve it as a string or lossless integer;
never pass it through JavaScript `Number`. A new/legacy row starts at 1 as
specified by DIS-301/DIS-304. Access, ordering and role revisions are unchanged.

### Request and field/action matrix

JSON accepts exactly `settings_version` (required), optional `name`, optional
`icon_action`, and optional `banner_action`. Multipart accepts those same text
parts and optional binary `icon` and `banner` parts. Every part name occurs at
most once; multipart revisions are literal text, without JSON string quotes.
Only `application/json` and `multipart/form-data` are supported. Unsupported
media type returns `415 {"detail":"Expected a JSON or multipart settings request"}`.

| Input                                                           | Meaning and validation                                               |
| --------------------------------------------------------------- | -------------------------------------------------------------------- |
| `name` omitted                                                  | Preserve current name.                                               |
| `name` present                                                  | Strict string; normalize/validate below. Null never removes a name.  |
| Image action omitted or `"keep"`                                | Preserve reference; a corresponding file is forbidden.               |
| Image action `"remove"`                                         | Set reference to null; a corresponding file is forbidden.            |
| Image action `"replace"`                                        | Multipart only; exactly one corresponding nonempty file is required. |
| Null/unknown action, URL input, extra field, duplicate part/key | Reject with 422; do not persist any setting.                         |

Apply the image rules independently to icon and banner. JSON cannot replace an
image; strings containing file paths, URLs or the word `null` are not file parts.
Reject a file with no replace action and a replace action without its file.
Web Blob and Android URI/File inputs map to this same wire representation in
the existing platform multipart adapters; a native URI is never sent as JSON.

Name/removal example:

```json
{
  "settings_version": "7",
  "name": "  Study Group  ",
  "banner_action": "remove"
}
```

This preserves the icon. The following multipart part inventory replaces both
images and the name in one save; actual file bytes follow DIS-301:

```text
Content-Type: multipart/form-data; boundary=settings-example

--settings-example
Content-Disposition: form-data; name="settings_version"

7
--settings-example
Content-Disposition: form-data; name="name"

Study Group
--settings-example
Content-Disposition: form-data; name="icon_action"

replace
--settings-example
Content-Disposition: form-data; name="banner_action"

replace
--settings-example
Content-Disposition: form-data; name="icon"; filename="icon.png"
Content-Type: image/png

<valid icon bytes, omitted from this illustrative inventory>
--settings-example
Content-Disposition: form-data; name="banner"; filename="banner.png"
Content-Type: image/png

<valid banner bytes, omitted from this illustrative inventory>
--settings-example--
```

The inventory is not a literal valid image request. Do not set the browser
multipart boundary manually; the platform constructs it.

### Exact name normalization

Match current `CreateServerRequest.name` in `community/schemas.py`, including
its order rather than adopting role-name rules:

1. Require a string of 1–100 Unicode code points **before** trimming.
2. Reject a null byte anywhere in that original string.
3. Apply Python `str.strip()` to outer whitespace; reject an empty result.
4. Require every remaining code point to satisfy Python `str.isprintable()`;
   reject remaining carriage returns, line feeds and tabs.

Preserve capitalization and internal printable spacing. Names are not unique.
For example, `"  Study Group  "` stores `"Study Group"`, internal `"Study\nGroup"`
fails, and an outer newline/tab is stripped under the existing creation rule.
A 101-code-point input fails even if trimming would shorten it. Clients must
match Unicode code-point counting and whitespace/printability semantics, not
JavaScript UTF-16 length or a narrower ASCII-only rule. Do not change creation
validation as part of settings implementation.

## Authority, lifecycle and transaction ordering

GET and PATCH require a current membership in an active server and either that
membership being `owner_membership_id` or `administrator` in its current explicit
assigned-role grant union. Default-role selection is not an implicit assignment.
There is no `manage_server` permission. `manage_roles`, `manage_channels`, role
names, hierarchy, creator identity and platform staff status are insufficient.
No `view_channels` grant is required. A mute does not withdraw settings authority.

Missing, suspended or terminal servers and nonmembers all receive
`404 {"detail":"Server not found"}`. A current member without settings authority
receives `403 {"detail":"Missing required permission"}`. Authorize before
checking a stored revision or revealing settings. Structural validation may
reject malformed input first but must not perform resource discovery.

GET uses one read-only repeatable-read transaction for membership, authority,
settings and revision, reusing the existing navigation/member-read discipline.
The response is one observation, not a lease for a future save.

For saves without replacement files, acquire and refresh the active server root,
then read current membership/owner/grants and compare the supplied settings
revision. The server-first fence must serialize with ownership acceptance,
assignment/grant revocation, membership departure/ban, suspension and deletion.
Do not reuse facts loaded before waiting for the lock.

For replacement saves:

1. Parse the complete request and enforce bounded input/decoded validation from
   DIS-301 before any provider upload. Do not upload after an invalid field.
2. Under the server fence, check active lifecycle, current authority and revision;
   release that transaction/session resources before external I/O.
3. Upload immutable replacement objects through the existing Servers storage
   boundary, with DIS-301's timeout, cancellation and no-overwrite rules.
4. Start the final operation transaction, lock/refresh the server and repeat
   lifecycle, membership, authority and revision checks. No earlier grant is a lease.
5. Persist all requested name/icon/banner changes, one revision increment and
   one settings outbox intent in that transaction. Return only after commit.

A concurrent deletion cannot be undone by late upload completion. Loss of settings
authority ordered first causes the final check to fail; a former owner who still
independently holds `administrator` remains authorized. A save ordered first
commits before that change. A second upload or commit failure rolls back
every settings reference and the name. Uploaded objects can remain unreferenced,
including after a stale final check; no automatic compensation, overwrite,
provider purge or orphan-cleanup project is introduced.

Compare the revision before detecting a no-op. With the current revision,
omitted/keep fields, removal of an already-null image, or an unchanged normalized
name return the complete current representation without changing revision,
`updated_at` or outbox. Replacing an image creates a new immutable reference and
is a real change even if its bytes match the old image. Any real save advances
the revision once, regardless of how many fields changed. Access/order revisions
do not advance. At the maximum revision, a real change returns
`409 {"detail":"Server settings version exhausted"}` without uploading or writing;
a checked no-op remains valid.

### Error, conflict and refresh examples

| Situation                                                                                 | Exact Servers response                                     | Persisted effect |
| ----------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ---------------- |
| Blank name, invalid media, numeric revision, extra/duplicate field or inconsistent action | `422 {"detail":"Invalid server settings request"}`         | None             |
| Missing/foreign membership, suspended or deleted server                                   | `404 {"detail":"Server not found"}`                        | None             |
| Current ordinary member or staff-only member                                              | `403 {"detail":"Missing required permission"}`             | None             |
| Stale revision, including an otherwise identical save                                     | `409 {"detail":"Server settings version conflict"}`        | None             |
| Replacement provider unavailable                                                          | `503 {"detail":"Server settings uploads are unavailable"}` | None             |
| Replacement provider failure before final commit                                          | `502 {"detail":"Server settings upload failed"}`           | None             |

Validation responses never echo uploaded bytes or rejected sensitive input.
Client validation can identify fields early; the safe server 422 gives global
validation feedback and preserves the draft. Unexpected persistence failures and
generic Gateway/network failures do not promise a known mutation outcome.

Example stale save: Alice and Bob read revision `"7"`. Alice's name/removal
request above commits name `"Study Group"`, banner null and revision `"8"`.
For a real change, the exact PATCH 200 response is:

```json
{
  "server_id": "7a4e1543-7718-469d-8a54-28d19950ac71",
  "name": "Study Group",
  "icon_url": "https://images.example.test/server/icon-a.png",
  "banner_url": null,
  "settings_version": "8"
}
```

Bob's `{"settings_version":"7","name":"Old Draft"}` returns the conflict
response; none of Bob's fields are saved. Even resending Alice's identical
request with `"7"` conflicts. A checked retry with `"8"` and the same values is a
200 no-op returning revision `"8"`.

A PATCH 200 at revision `"8"` followed by a failed navigation GET means the save
was acknowledged and refresh failed. Keep the acknowledged metadata and show
stale/read feedback; retry the GET only. A later GET can legitimately return
revision `"9"` after another save. If the PATCH response was lost, cancelled or
malformed, show an uncertain outcome, reconcile through a fresh authorized read
and never automatically resend. Equality with desired values is an observation,
not proof of which actor committed them. There is no request-ID replay history.

## Read projections and App mapping

Member list items and detail's existing nested `server` retain `id`, `name`,
`icon_url` and `owner_membership_id`, adding nullable `banner_url` and required
decimal-string `settings_version`. Their existing shapes and paging remain.
Detail adds top-level boolean `can_manage_server_settings`, computed with the
same current owner/admin facts as the read snapshot. Current members with zero
roles still see server metadata and empty channel/category arrays as today.
Staff listing retains its existing shape and reads current names naturally.

Creation JSON/multipart inputs and the acknowledgement/replay envelope retain
their existing fields and semantics. DIS-301 adds banner/revision fields to
`CreateServerResponse.server` as well as list/detail server objects; creation
does not begin accepting a banner or require clients to submit a revision.
Replay reads current references/revision, never restores creation-time values.
Open detail after creation for authoritative navigation. Do not parse creation's
bootstrap channels as full navigation. Normal server objects keep `id`; the
complete settings endpoint representation above uses `server_id`.

Shared maps new projection fields to `bannerUrl`, `settingsVersion` and
`canManageServerSettings` alongside current summary/detail fields. For older
backends, absent banner means no banner, absent capability means false, and
absent revision means unavailable rather than fabricated `"1"`. Reject invalid
present fields and malformed complete settings responses. Disable settings/live
capabilities when their backend contract is unavailable; existing creation and
ordinary list/detail reads remain usable. Older clients ignore additive fields.

DIS-307 adds a dedicated settings read/save adapter surface alongside the existing
`ServersAdapter` operations: `readSettings(serverId)` and
`updateSettings(serverId, input)`, returning the complete Shared settings result
(`serverId`, `name`, optional `iconUrl`/`bannerUrl`, `settingsVersion`). Its input
reuses DIS-301's `ServerSettingsInput` and `ServerImageOperation` fragments.
Both methods validate untrusted responses at runtime; the update captures its
input/revision until acknowledgement or read-based reconciliation. No new Shared
exports or methods are added by this document.

The capability is presentation only. Entering the editor obtains a fresh
authorized settings GET, and every save reauthorizes on Servers. Live notices
never authorize editing. A clean editor may replace its baseline on a fresh
settings read. A dirty editor retains its inputs and original revision when a
newer observation arrives, flags the conflict and blocks save until explicit
reload/discard. An in-flight save keeps its captured input/revision even when a
notice arrives. Live denial withdraws protected editor state; session replacement
retires pending reads, saves, previews and protected observations.

## Settings event and socket controls

The new routing key and type are `servers.settings_changed.v1` on existing
`discordia.events`. A real save commits one outbox row using a stable event UUID;
publication is later, retryable and at least once. The exact payload has only
`server_id` and `settings_version`; the maintained envelope supplies time:

```json
{
  "id": "2a7c0df1-5bc3-48d3-94c1-0b771c001002",
  "type": "servers.settings_changed.v1",
  "occurred_at": "2026-10-19T21:00:00Z",
  "payload": {
    "server_id": "7a4e1543-7718-469d-8a54-28d19950ac71",
    "settings_version": "8"
  }
}
```

No names, URLs, grants or recipient lists travel in the event. The existing
publisher explicitly selects this envelope-only timestamp event without adding
payload timestamp keys. Its legacy event mappings retain their existing payload
timestamp normalization. The settings migration admits the type; storage
admission, publication and complete consumer delivery remain distinct capabilities.

Every Communications instance binds the new key to its existing unique durable
revocation queue; never use a shared competing queue for local socket delivery.
Its settings coordinator selects local subscribed scopes only, validates the
envelope, and rechecks current active membership and its incarnation through
Servers before delivery. Extend the existing internal
`POST /internal/v1/server-navigation-access-decisions` success additively with
decimal-string `settings_version`; keep its access revision and existing denial
shape unchanged. No channel visibility or settings-admin grant is required to
observe metadata. A revision is neither membership authority nor an access fence.

### Exact v1 controls

Use the existing Web credential subprotocol/native bearer handshake on Gateway
`/ws`. No client control supplies user/session/membership identity. Controls are
strict objects: reject extra fields, malformed UUIDs or invalid counters.

| Direction | Type                              | Exactly the fields besides `type`       |
| --------- | --------------------------------- | --------------------------------------- |
| Client    | `server.settings.subscribe.v1`    | `server_ids`: 1–100 unique UUID strings |
| Client    | `server.settings.unsubscribe.v1`  | `server_ids`: 1–100 unique UUID strings |
| Server    | `server.settings.ready.v1`        | `server_id`, `settings_version`         |
| Server    | `server.settings.invalidated.v1`  | `server_id`, `settings_version`         |
| Server    | `server.settings.unsubscribed.v1` | `server_id`                             |
| Server    | `server.settings.unavailable.v1`  | `server_id`                             |

Subscribe adds scopes rather than replacing others; at most 500 unique active
or pending scopes per socket. Check structural validity and the resulting cap
before changing any subscriptions. Reject the whole malformed/over-cap batch
with the existing safe `error` frame, code `validation_error`. Repeated subscribe
rechecks admission and sends ready without duplicating the scope. Unsubscribe
is idempotent and acknowledges each requested ID even if it was not subscribed.
Use per-scope results for a valid batch: denied/absent/suspended/deleted scopes
receive the same `unavailable` control while other scopes remain usable.

Register pending scopes before admission awaits and serialize ready before queued
changes. Admission returns the current settings revision; an event racing with
it is buffered/coalesced to the highest pending revision. Before a notice,
recheck current membership, exact incarnation and existing lifecycle fences.
Confirmed denial retires that scope and emits unavailable, without revealing the
reason or closing unrelated scopes. Membership removal/session revocation retain
their existing socket-cleanup behavior; suspension/deletion cleanup must also
include settings subscriptions. Late results cannot restore retired scopes.

Provider failure is not confirmed denial. Suppress delivery, propagate transient
failure to the existing durable consumer retry path, and report safe
`error`/`delivery_unavailable` feedback with the affected `server_id` when known.
Clients mark that scope stale and reestablish its authorized baseline. Malformed
broker events use the existing failed-event handling; they cannot create notices.
Use at most eight concurrent delivery admission calls per process. All socket
writes share the existing writer lock and four-second deadline; failed writes
close the socket and clear subscriptions so reconnect repairs its observations.
Loss of the local broker consumer/queue closes settings feed sockets and requires
rebinding before a new ready baseline. HTTP remains usable.

### Visible-scope reconciliation and lifecycle

App Shared owns one session-scoped metadata coordinator and shared observations
used by lists, sidebars and open detail/channel views. Watch the union of all
rendered server IDs plus the selected server, deduplicated across consumers.
Remove a scope only when its last visible consumer releases it. Send batches of
100; partition more than 500 scopes into additional sockets, each with its own
bounded scope set. Do not silently omit visible entries or enumerate all user
memberships merely to subscribe.

Ready compares against an authoritative HTTP observation's settings revision.
An equal/newer observation can be reused; otherwise issue the existing detail
GET. An invalidation newer than the observation marks the scope dirty and requests
that GET. Compare revisions losslessly and ignore duplicate/older notices.
The detail response updates matching summary, sidebar and open-view metadata
together; it does not substitute metadata for channel authorization. Never let
an older list/detail response overwrite a newer acknowledged or observed revision.

Serialize reads per scope with at most eight concurrent refreshes across the
coordinator. A notice during a read sets one follow-up flag. If a response is
older than the highest requested revision, keep the scope dirty and reconcile;
do not mark it current from that earlier snapshot. Preserve list paging/cursors
when replacing a matching summary. Do not automatically replace a dirty editor's
draft with the shared observation. A successful save immediately merges its
complete acknowledgement, then reconciles navigation independently.

On temporary HTTP/socket failure retain metadata with stale feedback and offer
read retry. Confirmed unavailable/404 removes that protected scope from visible
observations and editor state. Hidden Web tabs and backgrounded Android retire
feed connections; return/focus establishes fresh admission and reconciles visible
scopes. Token renewal replaces the connection and baseline without changing
same-session save identity; logout/login replacement retires old generations.
Reuse navigation's socket reconnect delays of 1, 2, 4, then 30 seconds and
ten-second ready deadline. These timers reconnect sockets, never poll HTTP.

Healthy committed changes refresh all visible entries without member action.
Publication/delivery and image download are asynchronous: there is no zero-latency
or bounded-delivery promise during broker/provider/network failure. A connected
socket is not proof that the publisher has caught up. Focus/reconnect/manual
reads remain recovery paths, and delayed events cause current reads rather than
restoring old values. Live metadata is independent of unread gates and counts.

```mermaid
sequenceDiagram
    actor Admin
    participant Gateway
    participant Servers
    participant DB as Servers PostgreSQL
    participant Broker as Existing RabbitMQ
    participant Comms as Each Communications instance
    participant App as Shared Web / Android observations
    App->>Gateway: /ws settings subscribe for visible server IDs
    Gateway->>Comms: Trusted session and scope request
    Comms->>Servers: Current membership/incarnation/revision admission
    Comms-->>App: Per-scope ready, then queued invalidations
    Admin->>Gateway: PATCH settings with observed revision and actions
    Gateway->>Servers: Trusted actor, strict settings request
    Note over Servers,DB: Replacement uploads use precheck, release, upload, final fenced recheck
    Servers->>DB: Commit all settings, revision and one outbox intent
    Servers-->>Admin: 200 complete committed settings
    Servers->>Broker: Retryable servers.settings_changed.v1
    Broker->>Comms: Durable copy to every instance
    Comms->>Servers: Recheck subscribed membership incarnation
    Comms-->>App: Content-free settings invalidated revision
    App->>Gateway: Existing detail GET for changed scope
    Gateway->>Servers: Fresh membership-authorized read
    Servers-->>App: Current settings projection
    Note over Admin,App: Merge visible metadata, retain dirty drafts, failed refresh never resends PATCH
```

## Delivery ownership, compatibility and evidence

| Owner / issue                                         | Required implementation and evidence                                                                                                                                                                  |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Servers DIS-304 + DIS-301                             | Banner/revision schema, event vocabulary/readiness, additive projections and terminal reference cleanup; migrate old rows without changing existing creation contracts.                               |
| Servers DIS-305                                       | Owner/admin GET and name save, snapshot/fence policy, conflicts/no-ops, atomic revision/outbox and internal admission revision.                                                                       |
| Servers DIS-306                                       | Coordinated multipart/removal, two authorization phases and atomic media/name save; provider/commit/race failure evidence.                                                                            |
| App DIS-307                                           | Runtime types/adapters, shared draft/recovery state, visible-scope metadata coordinator and lossless merging.                                                                                         |
| App DIS-308                                           | Web and Android bindings, visible list/sidebar/detail presentation and two-platform acceptance; media editor follows DIS-301.                                                                         |
| Communications DIS-319 | New event binding, internal-admission parsing, multi-scope socket controls, lifecycle cleanup and multi-instance delivery. Required before live acceptance. |

Deploy the compatible schema/Servers revision support before enabling settings
clients; deploy all Communications consumers before settings event production is
enabled. Name-only and media implementations must honor one contract, not expose
a partially implemented save as complete. There is no new feature flag specified
here: coordinate the producer/client rollout so required consumers are present.
Old clients keep ordinary reads; old Communications cannot provide settings live
delivery. Reverting the client removes proactive metadata refresh. A backend
rollback must retain committed settings/outbox data and follow DIS-301's schema
compatibility limits; do not roll the schema back as automatic compensation.

Communications' current admission parser accepts an optional settings revision
for old/new Servers compatibility, but does not implement the multi-scope settings
controls, event binding or delivery above. DIS-319 owns that implementation;
parser compatibility alone does not satisfy live acceptance.

The contract changes future HTTP/event/socket interfaces, but DIS-300 edits
documentation only. No source symbols/docstrings, configuration, dependencies or
migrations change here. Environment variables: **None**. Migrations added:
**Servers 0, App 0**. Existing image and broker configuration is reused; future
schema/readiness changes must be reported by their owning implementation.

Contract review and implementation acceptance must cover:

- Exact JSON/part/action matrix, name order/Unicode boundaries, nullable imagery,
  revision maximum/unsafe-number rejection and older-client compatibility.
- Owner and explicit admin success; ordinary, staff-only and manage-role-only
  denial; zero-role member metadata visibility; suspended/terminal no-write cases.
- Two editors at revision 7: one commit and one conflict; stale identical save,
  checked no-op, dirty-draft preservation and explicit reload before resave.
- Invalid second image, unavailable provider, failed second upload, failed commit,
  permission revocation/ownership change/deletion during upload: no partial save
  or resurrection; unreferenced upload limitations remain explicit.
- Acknowledged save plus failed refresh, lost response and session replacement:
  no automatic mutation retry, no stale callback restoring protected state.
- Two Communications instances with distinct queues and real Gateway sessions:
  another member on the other instance observes changes both to the open server
  and an unopened visible sidebar server, on Web and installed Android builds.
- Batches at 100, 500 scopes/socket, additional visible-scope partitioning,
  duplicate/old events, admission/event races, revoked incarnations, reconnect,
  broker outage and read-during-invalidation follow-up without HTTP polling.

For this documentation change, check relative/cross-repository links, JSON and
multipart examples, the matrix and Mermaid syntax, then run the documented
Servers full validation and App `npm run validate`. Record commands, exit codes
and unavailable checks. Those checks validate the existing implementation and
document structure; they do not prove the future runtime feature or DIS-36 done.

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision above is unchanged._

**Recorded** marks an option this record or a linked document already rejects;
the reason is lifted from there. No comparable option outside the record is
added here.

- **Recorded — refreshing settings only on reload.** Live refresh must cover
  every visible server entry, including an unopened one in a sidebar; reload
  alone cannot satisfy that ("Decision and existing boundaries").
- **Recorded — reusing the navigation watch, or reading `access_version`,
  `order_version` or `servers.permissions_changed.v1` as a metadata revision.**
  The navigation watch has one server per socket and uses access revisions;
  settings need their own revision and several scopes.
- **Recorded — a `manage_server` permission.** There is none; only the current
  owner or an explicit `administrator` grant authorizes settings ("Authority,
  lifecycle and transaction ordering").
- **Recorded — replacing an image through JSON, a URL or a file path.** A
  replacement is multipart only with exactly one file; request fields never
  supply an image URL or provider identity.
- **Recorded — holding the database transaction open during the provider
  upload.** The save checks under the server fence, releases the transaction
  before external I/O, then repeats every check in the final transaction; no
  earlier grant is a lease.
- **Recorded — automatic compensation or orphan cleanup for unreferenced
  uploads.** Unreferenced objects can remain; no overwrite, provider purge or
  cleanup project is introduced.
- **Recorded — request-ID replay history for saves.** There is none; after a
  lost response the client reconciles through a fresh authorized read and never
  resends automatically.
- **Recorded — names, URLs, grants or recipient lists in the event.** The event
  carries only `server_id` and `settings_version`; clients read current settings
  through the authorized HTTP route ("Settings event and socket controls").
- **Recorded — one shared competing queue for socket delivery.** Each
  Communications instance owns different sockets, so each binds the key to its
  own durable queue.
- **Recorded — HTTP polling, or subscribing to every membership.** Timers only
  reconnect sockets, and the client watches the rendered server IDs instead of
  enumerating all memberships ("Visible-scope reconciliation and lifecycle").
- **Recorded — role-name normalization for server names.** The rule matches the
  existing `CreateServerRequest.name` order so creation and settings agree
  ("Exact name normalization").

Source has moved since this record was written, without changing the decision:
Communications now implements the multi-scope settings controls and binds
`servers.settings_changed.v1` (`app/modules/realtime/settings.py` and
`app/integrations/rabbitmq.py` in `discordia-communications`), so the status
lines that call socket delivery pending describe an earlier stage.

## Consequences

- Each real save commits all requested changes, one `settings_version`
  increment and one content-free `servers.settings_changed.v1` intent together;
  checked no-ops change nothing. At the maximum revision a real change returns
  `409` instead of writing.
- A stale save conflicts instead of overwriting, and a remote save leaves dirty
  drafts in place until an explicit reload.
- Replacement uploads happen outside the database transaction, so uploaded
  objects can remain unreferenced after a failed or stale save; no automatic
  cleanup is introduced.
- Live refresh is asynchronous and at least once, with no bounded-latency
  promise during broker, provider or network failure; focus, reconnect and
  manual reads remain the recovery paths.
- All Communications consumers must be deployed before settings events are
  produced. A backend rollback keeps committed settings and outbox data and must
  not roll the schema back as compensation.
