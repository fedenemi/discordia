> English translation of [`0005-server-icon-creation.md`](0005-server-icon-creation.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# Optional server icons during creation

Status: accepted. Servers owns icon validation, storage selection, and the
persisted server icon reference.

Editing existing server imagery is specified separately by the
[server settings media contract v1](../contracts/server-settings-media-v1.md).
That approved contract defines future banner/revision fields and atomic
keep/replace/remove behavior; it does not change the implemented creation flow
or mean the dependent settings implementations are available.

## Context

Server creation already writes a nullable `icon_url` with the server bootstrap.
Web and Android need to send an optional file while preserving iconless creation
and the existing JSON API. Gateway already routes the creation endpoint and
supplies the authenticated identity; clients must continue to use that boundary.

The bootstrap transaction creates the server, owner membership, default role,
default channels, and membership outbox event together. Image storage is an
external side effect and cannot join that PostgreSQL transaction. The flow must
reject invalid input and resolve a prior idempotent result before creating a
new object, while avoiding a partially created server if storage is unavailable.

## Decision

Keep one `POST /api/v1/servers` endpoint. Continue accepting the existing JSON
contract unchanged. When a client has selected a file, accept
`multipart/form-data` containing `name`, `request_id`, and optional `icon`;
the multipart form does not accept a client-supplied `icon_url`. OpenAPI
describes both forms. Creation still returns 201 and an idempotent replay
returns 200 with the stored icon URL.

Servers validates the uploaded JPEG, PNG, or WebP bytes against the declared
MIME type, fully decodes the image, and limits it to 5 MiB and 16 megapixels.
It validates the name and image before storage. For an icon request it checks
for an existing result for the same user and request ID, then ends the read
transaction before external I/O. After a successful upload, the existing
community service creates the bootstrap in a new transaction. A simultaneous
request that loses the named owner/request uniqueness race rolls back and reads
the winner's committed result; other integrity errors still surface as errors.

Servers owns a small `ServerIconStorage` contract and its provider adapters.
Complete Cloudinary credentials select Cloudinary; otherwise a fully configured
local CDN can be used outside production. Non-loopback HTTP public delivery must
match the exact optional `CDN_ALLOWED_LAN_IPV4` host selected by Infra; the opt-in
defaults to blank and is rejected in production. Private upload DNS is unchanged.
The provider uses unique create-only
objects, bounded per-process concurrency, a two-second network timeout, and no
implicit retry. Provider URLs are validated before persistence. Upload failures
produce a safe error and do not start server creation. Iconless JSON or
multipart requests do not require a provider.

## Consequences

- The existing server row and nullable `icon_url` field are reused; no
  migration or Gateway route change is required.
- Clients use multipart only when they have a file, so older JSON clients and
  iconless creation continue to work.
- Servers remains the owner of the data row and of image validation; Users'
  storage modules are not imported or shared as service code.
- A provider failure happens before the bootstrap transaction and cannot create
  a server. A successful upload followed by a database failure can leave an
  unreferenced object. Storage is immutable, and this decision adds no orphan
  cleanup or upload retries.
- Concurrent retries of one user/request pair return the same server, while
  separately generated object names ensure uploads never overwrite an existing
  icon. A losing concurrent upload may therefore also leave an unreferenced
  object.
- When no provider is configured, icon uploads return 503 while requests
  without an icon continue to create servers.

## Alternatives considered

- **Separate upload endpoint:** rejected because it would create an unattached
  object before server creation and require a second public operation and
  lifetime/cleanup rules. One multipart request keeps selection and persistence
  under the existing creation request ID.
- **Replace the JSON contract:** rejected because existing clients already use
  it and iconless creation needs no file handling.
- **Store provider credentials or file bytes in client metadata:** rejected
  because storage credentials are server-only and Servers owns the persisted
  reference.
