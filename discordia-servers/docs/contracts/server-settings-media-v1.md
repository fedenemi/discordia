# Server settings media contract v1

Status: approved data/storage contract for DIS-301, under parent
[DIS-36](https://linear.app/discordia-is2/issue/DIS-36). This document specifies
the approved behavior. Servers persistence and atomic name/icon/banner endpoints
are implemented; Shared/platform and live delivery acceptance remain separate.
The [implementation guide](../server-settings.md) records availability and verification.
Existing creation behavior remains in
[the creation ADR](../adr/0005-server-icon-creation.md).

[DIS-300](https://linear.app/discordia-is2/issue/DIS-300) owns endpoint paths,
the full HTTP request/response/error envelopes, name validation, settings-read
authorization, capability hints, and member refresh/focus behavior. Its separately
delivered [HTTP/live contract](../adr/0010-server-settings-contract.md) and this
profile must be reviewed together and agree before dependent implementation
starts. DIS-300 remains the policy and live-contract authority; this document
does not implement that boundary.
No new route, permission, broker event, entitlement, or retention service is
introduced by this contract.

## Ownership and implementation boundaries

Servers owns decoded-image validation, current authorization, server metadata,
provider selection, immutable uploads, and the final PostgreSQL transaction.
App Shared owns future screen-facing inputs, operation validation, Gateway
mapping, and save/reconciliation state. Web and Android own selection, previews,
cropping, and platform file serialization. Clients call only Gateway; Gateway
identity and UI hints never replace Servers' current permission checks.

| Owner / issue                 | Required change, implemented separately                                                                              |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Servers / DIS-304             | ORM columns, one new migration, compatible read projections, schema-aware readiness, and terminal reference clearing |
| Servers / DIS-305             | Settings read/save policy and server-fenced name/revision handling, following DIS-300                                |
| Servers / DIS-306             | Decoded banner validation and atomic media saves using existing storage adapters                                     |
| App Shared / DIS-307          | Lossless revision and media-operation types, Gateway mapping, validation and form state                              |
| App Web and Android / DIS-308 | Coherent settings controls, adjustable banner crop editor, file adapters and platform acceptance                     |

The source starting points are `app/modules/community/models.py`,
`schemas.py`, `service.py`, `repository.py`, `server_icons.py`, and
`server_deletion_repository.py`; `app/integrations/object_storage/`;
`app/core/health.py`; and `alembic/versions/`. App reuses
`packages/shared/src/servers/servers.ts`, `gatewayServersAdapter.ts`, and
`apps/mobile/src/core/{mobileServerIconPicker,mobileServersAdapter}.ts`.
These paths identify owners, not a request to edit their runtime code in DIS-301.

## Stored fields, read projections, and compatibility

| Field              | PostgreSQL representation                                 | Wire representation / behavior                                                                          |
| ------------------ | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `name`             | Existing normalized server name                           | Existing creation rules remain unchanged; DIS-300 defines settings-name validation                      |
| `icon_url`         | Existing nullable `TEXT`                                  | Public URL string or `null`; keep the current reference until an authorized replacement/removal commits |
| `banner_url`       | New nullable `TEXT`, SQL default `NULL`                   | Public URL string or `null`; old rows and iconless/new creation start without a banner                  |
| `settings_version` | New non-null `BIGINT`, server default `1`, positive check | Canonical decimal string from `"1"` through `"9223372036854775807"`                                     |

Accept only positive decimal revisions without whitespace, signs, leading zeros,
fractions, or overflow. JSON numbers, including apparently small numbers, are
invalid revision inputs. App must retain strings or lossless integers and never
round revisions through JavaScript `Number`. At the maximum bigint value a
changing save cannot wrap, reset, or commit; it must fail without writes. A
current-revision no-op remains possible.

One settings save increments `settings_version` exactly once if the normalized
name or either persisted URL changes, regardless of the number of changed
fields. An accepted replacement gets a fresh immutable URL even for equal bytes,
so it is a change. An identical normalized name with both images kept, or
removal of an already-null reference, is a checked no-op. Check current authority
and revision before accepting a no-op; a stale no-op still conflicts. Unrelated
role/access and category/channel-order changes do not increment this revision.
Settings saves do not increment `access_version` or `order_version` or emit an
access-invalidation event. DIS-300 separately defines its metadata-change outbox
intent; that intent belongs in the same final save transaction, not a later write.

Add `banner_url` and `settings_version` alongside `icon_url` in each existing
server object: `CreateServerResponse.server`, each member server-list item, and
`ServerNavigationResponse.server`. Keep the creation acknowledgement, list
pagination, detail envelope, channels, owner/default fields, and ordering
revision in their existing locations. Future settings responses also return the
committed name, both nullable image references and settings revision together.
The member server list is not the privileged membership roster; no imagery is
added to member/role or staff discovery responses by this contract.

Older clients can ignore these additive fields. A newer App maps an absent or
null banner from an older backend to no banner, retaining existing icon
fallbacks. It must not invent a revision of `1` for a backend that omitted the
revision: settings writes stay disabled until a settings read supplies a valid
revision. Creation still acknowledges identity separately from the authoritative
navigation read. An old creation replay returns current stored references; it
must not restore the creation-time image or reset the revision.

Preserve both existing creation forms and their request-ID replay rules.
In particular, legacy JSON creation currently accepts `icon_url`; this contract
does not remove or tighten it. Creation multipart still accepts only its current
`name`, `request_id`, and optional `icon` file. Do not add banners, action fields,
or a required settings revision to creation requests. The stricter server-owned
image-reference rule below applies to the new settings command.

## Image operations and transport fragments

The settings command always carries the observed `settings_version`. Optional
`name` belongs to DIS-300's strict settings envelope. Each image independently
uses this matrix, so a single save can keep the icon and remove the banner,
replace both, or combine image operations with a rename:

| Operation | Action field                              | Corresponding file                                   | Persisted result                            |
| --------- | ----------------------------------------- | ---------------------------------------------------- | ------------------------------------------- |
| Keep      | Omitted or `keep`                         | Absent                                               | Retain the current URL or null              |
| Replace   | `replace`                                 | Exactly one file                                     | Persist the provider's validated public URL |
| Remove    | `remove`                                  | Absent                                               | Persist SQL null                            |
| Invalid   | Null, empty, unknown, or duplicate action | Any                                                  | 422; no upload or metadata write            |
| Invalid   | Omitted, `keep`, or `remove`              | Present                                              | 422; no upload or metadata write            |
| Invalid   | `replace`                                 | Missing, repeated, or a text value instead of a file | 422; no upload or metadata write            |

Actions are the exact lowercase strings above. Settings accepts JSON for
name/keep/remove operations; replacement requires multipart. JSON null is not a
removal alias. JSON must not contain `icon` or `banner` file placeholders.

Multipart text parts are `settings_version`, optional `name`, optional
`icon_action`, and optional `banner_action`; file parts are `icon` and `banner`.
Each field occurs at most once, with exactly one revision. The complete
allowlist is those six names. Reject unknown fields, repeated fields, wrong
part types, and client-supplied `icon_url`, `banner_url`, storage keys, or provider
IDs. Bound parsing to two files and four text fields, read no more than 5 MiB +
1 byte per file for limit detection, and close all temporary uploads on every
exit. Validate both files before starting either upload. Let the browser/Expo
encoder set the multipart boundary; do not set it manually.

Valid JSON fragment to remove a banner while keeping the icon:

```json
{ "settings_version": "7", "banner_action": "remove" }
```

Valid multipart parts for a combined rename and two replacements:

```text
settings_version = 7
name = Study Lounge
icon_action = replace
banner_action = replace
icon = <one image/png file, 512 x 512, 40 KiB>
banner = <one image/jpeg file, 1200 x 400, 200 KiB>
```

The revision part above is text `7`, not a JSON number. Successful changed
persistence produces this settings-data fragment; DIS-300 owns its containing
response and route:

```json
{
  "server_id": "00000000-0000-4000-8000-000000000301",
  "name": "Study Lounge",
  "icon_url": "https://images.example/server-icons/new-icon.png",
  "banner_url": "https://images.example/server-icons/new-banner.jpg",
  "settings_version": "8"
}
```

Example URLs are illustrative public references, not accepted settings inputs or
provider-provisioning instructions. Stored references come only from the selected
adapter's existing URL validation and destination policy. Removal needs no
provider configuration.

### Future Shared types and platform files

The following is a type contract fragment, not a new implementation or export in
DIS-301. Reuse the existing `ServerIconUpload` shape for either image; its name
does not require a second equivalent storage/input abstraction:

```ts
type ServerImageOperation =
  | Readonly<{ action: "keep" }>
  | Readonly<{ action: "replace"; upload: ServerIconUpload }>
  | Readonly<{ action: "remove" }>;

type ServerSettingsInput = Readonly<{
  settingsVersion: string;
  name?: string;
  icon?: ServerImageOperation;
  banner?: ServerImageOperation;
}>;
```

An omitted operation maps to keep. A Web upload remains
`{kind: 'web', data: Blob, fileName, mimeType, size}`; an Android upload remains
`{kind: 'native', uri, fileName, mimeType, size}`. The URI is a local selection or
crop result, not a server storage reference. The Web adapter appends the Blob;
the Android adapter appends `new File(upload.uri)` from `expo-file-system`, as
the existing Expo fetch path requires Blob-compatible files rather than RN URI
objects. Platforms append the corresponding action and file names above.

Shared maps nullable wire references to optional `iconUrl` and `bannerUrl` and
keeps `settingsVersion` as a string. The future dedicated settings read/result
must carry a valid revision even if older summary/detail inputs omit it. File
size and MIME checks provide early feedback only; Servers validates the bytes.

## Decoded validation and banner cropping

| Rule                       | Icon                    | Banner                         |
| -------------------------- | ----------------------- | ------------------------------ |
| Encoded formats            | JPEG, PNG, WebP         | JPEG, PNG, WebP                |
| Maximum non-empty file     | 5 MiB (5,242,880 bytes) | 5 MiB (5,242,880 bytes)        |
| Maximum decoded pixel area | 16,000,000              | 16,000,000                     |
| Minimum width and height   | Both positive           | Width 960 px and height 320 px |
| Aspect ratio               | Unrestricted            | Inclusive 2:1 through 4:1      |

Reuse `server_icons.py`'s MIME-to-detected-format match, bounded size/pixel checks,
Pillow container verification, and fresh full decode. Banner validation adds
dimension predicates without tightening creation/icon behavior. Require
`2 * height <= width <= 4 * height` as well as both minimum dimensions; a
permitted ratio alone is insufficient. No second validation/storage framework
or new decoder dependency is needed. This does not add an animation capability
or a stronger all-frame validation promise than the existing validator.

Web and Android must offer an adjustable crop within that same ratio interval.
Validate the source's supported format, byte/pixel limits, and decodability
before opening the crop editor; the banner aspect/minimum rules apply to the
result. Decode/display orientation consistently before choosing a crop, and
export the displayed crop into actual pixels so server dimension validation
does not depend on an EXIF orientation hint. Do not upscale. Revalidate the
exported result's format, byte size, decoded area, dimensions, and ratio.
The server validates only the final upload; it does not crop or transform it.

For example, a 1200 x 1200 source can yield a 1200 x 400 crop. A 600 x 600
source cannot yield the minimum 960 x 320 crop without upscaling and is rejected.
A square is a valid crop source, but sending the square itself as a banner is
invalid. Permit repositioning and adjustment through 2:1 to 4:1 while enforcing
the minimum output dimensions; a 4:1 output needs at least 1280 x 320 pixels.

Cancelling selection/cropping preserves the prior draft selection and stored
image; it is not a remove command. A rejected candidate blocks saving until it
is replaced or explicitly discarded, following the current icon-selection
behavior. Retire late callbacks and previews on scope/unmount changes; release
Web object URLs and temporary native crop resources when no longer used.
Preserve the pinned Android activity-result/lifecycle repairs. The current
creation picker deliberately disables native editing after an unsupported SVG
crashed its cropper; do not re-enable editing on unvalidated assets or change
that creation flow. DIS-308 must implement and demonstrate safe crop failure,
cancellation, backgrounding and activity-recreation behavior on both platforms.
Any justified crop dependency belongs to that implementation and its lockfile
review, not to DIS-301.

## Storage and the atomic save fence

Keep `ServerIconStorage.upload(ValidatedServerIcon) -> str`. Its immutable value
already supplies content bytes, verified MIME type and fixed extension; storage
does not need to know whether the caller will persist an icon or banner. Reuse
the Cloudinary `server-icons` folder and local origin naming/public URL rules;
no banner-specific folder or new provider method is necessary.

Complete Cloudinary credentials select Cloudinary; otherwise the existing fully
configured local origin is available only outside production. Partial credential
groups retain their startup-validation errors. No provider is needed unless a
replacement is requested. Direct Servers runtimes use the existing
`CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and `CLOUDINARY_API_SECRET` group,
or `CDN_UPLOAD_URL`, `CDN_PUBLIC_URL`, and `CDN_UPLOAD_CREDENTIAL`. Preserve the
optional `CDN_ALLOWED_LAN_IPV4` development-only opt-in. Infra maps its existing
`SERVERS_CLOUDINARY_*` values into the unprefixed runtime group; credentials
remain server-only. This contract changes none of these variables.

Preserve unique create-only object identities,
Cloudinary `overwrite=False`, no implicit upload retries, two concurrency slots
per adapter instance, and the existing two-second network I/O timeouts. These
timeouts are not an end-to-end deadline for a request waiting for a slot.
Reuse the shared bounded-worker helper: cancellation of an await does not stop
the synchronous provider thread, release its slot early, or close its borrowed
input stream before completion.

The application service performs this order:

1. Validate the entire request, name under DIS-300, operations, and both files.
2. Lock and refresh the active server root. Check current membership,
   administration authority and the supplied settings revision. End this
   transaction without changing metadata before external I/O.
3. Upload replacements sequentially: icon, then banner. Keep/remove operations
   do not call storage. Keep uploaded references only in request-local state.
4. Open a fresh transaction, lock and refresh the same active server root, and
   re-read current membership, ownership and explicit grants. Recheck authority
   and then settings revision, without trusting pre-upload ORM state or UI hints.
5. Apply every requested name/icon/banner change to that locked row, advance
   settings revision once for a change, and commit before returning success.
   Include DIS-300's required metadata outbox intent in that same transaction.
   A checked no-op returns the unchanged values and revision without an intent.

Administration authority must align with DIS-300's current-owner/explicit
`administrator` policy; `manage_roles`, role names, platform staff status, or a
cached capability alone are insufficient. The fence is the existing server row
lock shared with role writers, ownership transfer, membership changes,
suspension and deletion. Never retain the lock/session transaction across
external storage I/O, and never reconstruct a deleted graph during save.
Without replacements, perform the final checks and save in one fenced
transaction; the separate pre-upload transaction is unnecessary.

```mermaid
sequenceDiagram
    actor Client as Web or Android
    participant Gateway
    participant Servers
    participant DB as Servers PostgreSQL
    participant Storage as Existing image adapter
    Client->>Gateway: Settings envelope, revision and optional files
    Gateway->>Servers: Protected request with trusted actor
    Servers->>Servers: Validate all fields and decode both files
    Servers->>DB: Lock active root and check authority and revision
    DB-->>Servers: End read/check transaction and release fence
    opt Icon replacement
        Servers->>Storage: Create immutable icon object
        Storage-->>Servers: Validated public URL
    end
    opt Banner replacement
        Servers->>Storage: Create immutable banner object
        Storage-->>Servers: Validated public URL
    end
    Servers->>DB: Fresh transaction with locked and refreshed active root
    Servers->>DB: Recheck current authority and settings revision
    alt Checks pass and commit succeeds
        Servers->>DB: Commit all metadata and one revision change
        Servers-->>Gateway: Committed settings values
        Gateway-->>Client: Mutation acknowledgement
    else Authority, revision or commit fails
        Servers->>DB: Roll back metadata transaction
        Servers-->>Gateway: Safe failure preserving prior settings
        Note over Servers,Storage: Completed uploads may remain unreferenced
    end
```

Validation failure is 422, missing replacement storage is 503, and a confirmed
provider failure is 502, following the existing safe media error boundary.
Inaccessible, suspended or terminal servers remain non-disclosing 404;
membership-authorized callers lacking administration receive 403. A stale
settings revision returns 409. DIS-300 defines exact full error envelopes and
Gateway/session error handling; provider internals must not leak into them.

No failed validation, denied authority, stale save, failed upload, or confirmed
failed database commit can partially persist the name, image references or
revision. If icon upload succeeds but banner upload fails, leave the old row
intact and accept the possibility of an orphan icon. The same applies after a
post-upload denial/conflict, timeout, cancellation or rolled-back final commit.
Do not automatically delete old or unreferenced objects, compensate uploads,
overwrite existing objects, or retry storage under a new identity.

Cancellation before the final transaction cannot write metadata, but an
interruption during commit or a lost HTTP acknowledgement may leave its outcome
unknown. Reconcile through a fresh authorized read; do not claim rollback or
automatically resubmit a possibly committed save. An acknowledged save followed
by failed refresh remains successful persistence. DIS-300 specifies the member
reload/focus lifecycle and its separately approved live contract; this media
profile defines no additional realtime protocol.

Terminal deletion must clear `banner_url` with `icon_url` in its existing
accepting transaction. It retains the terminal audit/event behavior and does not
delete immutable provider bytes. If deletion or suspension commits during an
upload, the final active-server check rejects the save. A permission or ownership
change cannot be undone: authorize from the final current state. A former owner
who still independently holds `administrator` may remain authorized; ownership
transfer alone does not imply denial. No settings writer changes ownership,
membership, permission, suspension or deletion state.

## Schema rollout and rollback owned by DIS-304

The schema uses one additive revision, `0010_server_settings`, after
`0009_channel_ordering`. Its media/data portion contains
`servers.banner_url TEXT NULL DEFAULT NULL`,
`servers.settings_version BIGINT NOT NULL DEFAULT 1`, and
`ck_servers_settings_version CHECK (settings_version > 0)`. Preserve existing
names, icons, owners, ordering/access revisions and operational/audit rows.
Applied migrations must never be rewritten. Confirm the actual migration head
again at DIS-304 implementation; if another revision lands first, append to that
lineage rather than creating or silently accepting divergent heads.

Update the ORM and readiness in the same implementation. Readiness must require
the new single exact Alembic revision, both columns with the intended types,
nullability/defaults, and the positive-version constraint, retaining all current
required objects. Reject a forged new revision with missing/incompatible objects
as well as the old schema. Terminal reference clearing must ship with the schema
and projection changes, before enabling settings writers.

The pre-settings binary requires exactly `0009_channel_ordering`; adding nullable
columns does not by itself make that binary's readiness forward-compatible.
Drain/stop old processes for a coordinated migration and new-image startup;
do not promise an unchanged old/new rolling deployment. Enable settings
consumers only after both contracts agree, the new schema is ready, and the
corresponding endpoint/media implementations exist. Old creation/list/detail
clients continue against the upgraded service using the compatible envelopes.

For rollback, stop settings writers and retire outstanding edit forms first.
An older binary cannot simply be restarted against the new schema because of
its exact-revision readiness requirement. Prefer a compatible forward repair
that retains stored fields. A schema downgrade is allowed only when every
`banner_url` is null and every `settings_version` is still 1; refuse it otherwise
rather than silently dropping saved references or resetting edit history.
Any deliberate disposition of those values requires a separately approved data
operation. A permitted downgrade drops only the new fields/check and restores
the prior revision; existing names/icons remain and provider bytes are untouched.

DIS-300's separately approved live contract also requires a new outbox event
type. The same migration and readiness profile admit
`servers.settings_changed.v1`; the column list above is not the complete
combined API/live migration. This storage admission does not enable a producer
or publisher. A downgrade also refuses while retained
rows use it, preserving pending delivery intents rather than silently dropping
them. DIS-300 remains the authority for event payloads, publication and consumers;
DIS-301 does not implement or independently redefine them.

## Acceptance examples and implementation evidence

These are required scenarios/fixtures for dependent implementations, not claims
that DIS-301 ran a settings API or crop editor:

| Situation                                                                                                                | Required observation                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| Revision 7; valid name, 512 x 512 PNG icon and 1200 x 400 JPEG banner                                                    | All three values commit together; revision becomes `"8"`; another member sees those stored values on the agreed fresh read |
| 1600 x 400 or 1200 x 400 banner, otherwise valid                                                                         | Both accepted (4:1 and 3:1); 960 x 320 and 960 x 480 also exercise minimum/2:1 boundaries                                  |
| 1200 x 1200 supported source cropped to 1200 x 400                                                                       | Adjustable crop previews/exports that region on Web and Android; no source upload or server transformation                 |
| 600 x 600 source, 959 x 320 output, or 1280 x 319 output                                                                 | Cannot meet output minima; no upscaling and no upload                                                                      |
| Raw 1200 x 1200 banner or 1601 x 400 output                                                                              | 422 for ratio; name/icon/revision unchanged and storage not called                                                         |
| Empty file, GIF/SVG, truncated PNG, JPEG bytes declared PNG, file over 5 MiB, or decoded area over 16 million            | Safe 422; both images validated before any upload; no metadata changes                                                     |
| Remove existing icon/banner at revision 7                                                                                | Corresponding references become null together; revision `"8"`; no provider calls or object deletion                        |
| Remove already-null banner with no other change                                                                          | Authorized current-revision no-op retains revision and references                                                          |
| `replace` without a file; file with keep/remove; duplicate action; JSON null action; client URL field; JSON revision `7` | 422; no upload or writes                                                                                                   |
| Alice and Bob both read revision 7; Alice commits first                                                                  | Alice gets revision `"8"`; Bob receives 409, even for equal requested values; Bob reloads before explicitly resubmitting   |
| Revision/grant mismatch already present before upload                                                                    | Conflict/denial before any provider call                                                                                   |
| Another edit commits while upload runs                                                                                   | Final revision check returns 409; no stale metadata overwrite; uploaded object may be unreferenced                         |
| Administrator grant revoked while upload runs                                                                            | Final authority check returns 403 for a remaining non-administrator member; metadata unchanged                             |
| Ownership transferred while upload runs                                                                                  | Final current authority decides; former owner without administrator cannot save or restore ownership                       |
| Suspension or terminal deletion commits during upload                                                                    | Final check returns non-disclosing 404; terminal references remain cleared; no server resurrection                         |
| Icon upload succeeds, banner fails; or provider response URL is unsafe                                                   | Safe storage failure; old name/references/revision remain; earlier object may be orphaned                                  |
| Final flush or commit demonstrably fails                                                                                 | Transaction rolls back name, both references and revision together; uploaded objects may remain                            |
| Await cancelled while provider thread is running                                                                         | Provider slot/input stay owned until worker exits; no premature resource release or automatic retry                        |
| Commit acknowledgement or HTTP result is lost                                                                            | Outcome treated as uncertain; fresh read/reconciliation instead of automatic resubmission                                  |
| Save acknowledged, subsequent navigation read fails                                                                      | Report save success and separate refresh failure; never resend the acknowledged mutation                                   |
| Existing JSON/multipart creation and request-ID replay                                                                   | Existing requests still work; banner defaults null, revision starts at `"1"`; replay does not overwrite later settings     |
| Old client reads upgraded service; new client reads old service                                                          | Additive fields do not break old parsing; absent banner maps to no banner; absent revision disables new settings writes    |

DIS-304 must prove migration from the current head with existing populated and
terminal rows, unchanged old fields, ORM/Alembic agreement, readiness rejection
for incompatible schemas, allowed/blocked downgrade, and terminal clearing.
DIS-306 must prove the failure/race cases with PostgreSQL and controlled provider
boundaries, and preserve current creation/cancellation regressions. DIS-307
must exercise operation mapping, exact revision parsing above JavaScript's safe
integer range, validation, no-op/conflict and uncertain-save recovery. DIS-308
must record real-Gateway browser and rebuilt Android APK evidence separately,
including crop behavior, cancellation, invalid assets and activity recreation;
bundle export alone is not device evidence.

Environment variables added/changed by DIS-301: **None**. Runtime dependencies:
**None**. New migrations: Servers **0**, App **0**. The one future Servers
migration belongs to DIS-304. Existing provider configuration remains sufficient;
no Infra, Gateway, event consumer or provider-retention implementation is added.
