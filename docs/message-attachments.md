# Private message attachments

Communications owns reservations, file validation, message references and cleanup.
Gateway authenticates the caller and Users/Servers retain their existing policy
ownership. Web/Android render this additive contract in their separate feature.

## Client contract

Send Gateway-authenticated requests to `/api/v1/messages/attachments`:

| Method | Suffix | Result |
| --- | --- | --- |
| POST | empty | 201 immutable reservation metadata |
| PUT | `/{id}/content` | 200 after a raw-byte upload (no multipart) |
| GET | `/{id}/content` | 200 authorized original bytes, never a redirect |
| DELETE | `/{id}` | 204 cancellation of an owned, unattached reservation |

POST accepts this channel example; replace `channel_id` with `recipient_id` for
DMs. Both destinations together, unknown fields, repeated IDs, control characters
in filenames and metadata outside the bounds fail validation.

```json
{
  "id": "767f481c-0972-45b2-8017-b6ea09a3a4d4",
  "client_message_id": "42d6bcfa-118e-4b61-b675-f8b78687db83",
  "channel_id": "0ec3ccf1-b8c2-4a99-877d-0c6ea74d99e1",
  "filename": "notes.pdf",
  "content_type": "application/pdf",
  "size": 512,
  "sha256": "f767a1b2c3d4e5f60123456789abcdef0123456789abcdef0123456789abcdef01"
}
```

The client supplies a fresh file-attempt UUID and the same `client_message_id`
that it will use to send. Repeating a reservation with identical metadata returns
the original reference; changed metadata is rejected. A reservation never creates
a DM conversation. JPEG, PNG, WebP and PDF are supported, up to **10 MiB
(10,485,760 bytes)** each, and at most **five** attachments per message. PUT checks
actual bytes, byte count, SHA-256, decoded image format or strict readable PDF
structure. Encrypted/empty/corrupt PDFs are rejected. File validation is not an
antivirus guarantee. Images are decoded with Pillow's decompression-bomb guard.

After every PUT succeeds, use `attachment_ids` on the existing `send_message` or
`dm.send.v1` command. This optional list defaults to `[]`; content defaults to
`""`. Text-only, file-only and combined sends are valid; empty/whitespace-only
sends without files fail. Insignificant text on file-only creation becomes `""`.

```json
{
  "type": "dm.send.v1",
  "recipient_id": "08976cd9-0694-42db-ab2d-bbb960d78ab6",
  "client_message_id": "42d6bcfa-118e-4b61-b675-f8b78687db83",
  "content": "",
  "attachment_ids": ["767f481c-0972-45b2-8017-b6ea09a3a4d4"]
}
```

Acknowledgements, realtime events, history/recovery and channel search expose:

```json
{
  "attachments": [{
    "id": "767f481c-0972-45b2-8017-b6ea09a3a4d4",
    "filename": "notes.pdf",
    "content_type": "application/pdf",
    "size": 512,
    "url": "/api/v1/messages/attachments/767f481c-0972-45b2-8017-b6ea09a3a4d4/content"
  }]
}
```

Resolve the relative URL against Gateway and use normal authenticated delivery.
Images have inline disposition; PDFs have attachment disposition. All attachment
HTTP responses have `Cache-Control: no-store`; byte responses also use `nosniff`
and UTF-8 encoded filenames. Provider URLs and credentials stay in the backend.
Absence, foreign ownership and inaccessible downloads return neutral 404;
invalid lifecycle/input returns 422, an oversized body 413, and dependency failure
503. A PUT competing with another upload can return 422 while recovery is pending.
Retry the same reservation rather than inventing another object reference.

Text edits cannot change files. Persistence permits an empty edit only when the
stored active message retains attachments. Tombstones use `content: null` and
`attachments: []`; historical documents without the new fields read as `[]`.
Channel retry comparison retains the existing current-text semantics. DMs retain
their immutable original-content digest semantics after edits/deletion. Both also
compare the ordered original attachment ID list; changing it is not a replay.
A confirmed replay performs no upload, sequence allocation or metric increment.

## Authorization and atomicity

Reservation/upload repeat current channel send admission or Users directed-contact
admission. Channel scope comes from Servers, never an unverified client server ID.
The existing send workflow checks current send policy again. Association uses an
owner/attempt/destination/state/expiry predicate and updates every file in the same
MongoDB transaction as the message, sequence, metrics and applicable outbox events.
An invalid file rolls everything back. Association, cancellation and expiry write
the same reservation documents, so MongoDB resolves their races with write conflicts.

Downloads require an active message containing the reference. Channels additionally
require current view access and no channel/server fence. Private history uses the
immutable participants and remains accessible after a block, consistent with the
DM contract. These checks repeat after storage I/O to cover deletion/revocation
during fetch; they cannot retract bytes already delivered before a later revocation.

## Durable storage and cleanup

`message_attachments` records a generated immutable object name before provider I/O.
Its states are reserved, uploading, ready, attached, cleanup and deleted. No binary
is stored in MongoDB or the Communications filesystem. Raw requests are bounded in
memory and decoding/provider SDK calls run off the event loop.

Upload claims last 120 seconds; provider HTTP/SDK operations have 50-second timeouts.
The worker recovers abandoned uploading intentions after their lease expires: it
reads the known object, validates its original digest and marks it ready, or makes
a missing object reservable again. Temporary provider failures preserve the recovery
state and defer the next attempt with backoff; confirmed invalid bytes enter cleanup.
Unattached files expire 24 hours after reservation.
Cancellation and scope purge allow a 120-second settling interval before deletion.
This prevents ordinary in-flight requests from racing an immediate provider delete.

Message deletion atomically clears public references and stages cleanup. Channel
and server purges retire bounded reservation batches before deleting message rows;
references remain durable even when provider deletion is unavailable. The deletion
receipt means owned message history was purged and provider cleanup was staged,
not that a remote provider is available or has completed all deletes.

Every instance polls bounded batches of 50 using shared 120-second leases and
unique lease IDs. Provider deletion is idempotent; failure retries indefinitely
with exponential delay capped at one hour. A restart resumes from persisted state.
Metadata is not TTL-deleted before byte cleanup; deleted lifecycle rows retain
minimal attempt metadata for safe cancellation/recovery. No new RabbitMQ topology
is required.

Cloudinary uses authenticated delivery. Images are image resources; PDFs are raw
resources whose public ID includes `.pdf`. Signed API download URLs remain internal;
no CDN URL is returned. Upload, read and destroy use the same resource/delivery type.
See [Cloudinary access controls](https://cloudinary.com/documentation/control_access_to_media).
Use a development account to verify its PDF delivery policy with the optional test.
The local adapter uses authenticated `/private/attachments/{generated-name}` reads,
writes and deletes; existing public avatar/icon routes are unchanged. Keep the
original provider available for all retained references when changing configuration:
this feature does not migrate existing objects between providers or accounts.

## Configuration and rollout

Infra maps `COMMUNICATIONS_CLOUDINARY_CLOUD_NAME`,
`COMMUNICATIONS_CLOUDINARY_API_KEY`, `COMMUNICATIONS_CLOUDINARY_API_SECRET` to
`CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` only in the
Communications runtime. Complete Cloudinary credentials win. Partial groups fail
startup. Development may instead configure `CDN_UPLOAD_URL` (origin base URL) and
`CDN_UPLOAD_CREDENTIAL` (shared internal secret); Compose supplies both. Any local
origin configuration is forbidden in production. Without either group the existing
messaging service starts, but attachment operations return unavailable.

Deploy in a maintenance window: reconcile the MongoDB runtime role and compatible
private origin first, stop both older Communications writers, apply **one migration**
`0014_message_attachments` once with the migration identity, then start both new
instances and confirm `/readyz` before enabling clients. Runtime receives only
find/insert/update/listIndexes on the new collection; migrations own schema/index
administration. Readiness requires the exact history and attachment index shapes.
Infra and Gateway add no migrations. Once recorded, recover forward; older writers'
exact-history readiness is incompatible. Do not remove migration history or revert
validators after attachment-bearing rows exist.

This migration follows `0013_notification_history`. Databases that already
recorded the earlier work-branch version `0013_message_attachments` have a
different migration history and cannot use this rollout directly. Stop and
plan a data-preserving forward recovery for those environments; do not delete
their migration records or attachment data to force startup.

Gateway routes the more specific attachment prefix to the existing two-target
upstream with a 10 MiB body cap, 60-second read/write deadlines and no automatic
retries. Production rendering substitutes the remote Communications URL for both
services and removes Compose-only upstream targets.

## Verification

```bash
uv run ruff check .
uv run ruff format --check .
uv run pytest --cov=app --cov-report=term-missing
TEST_DATABASE_ENV_FILE=/absolute/path/.env.test RUN_MONGODB_INTEGRATION_TESTS=1 RUN_RABBITMQ_INTEGRATION_TESTS=1 uv run pytest tests/integration
bash tests/integration/assert-attachments-flow.sh
# Optional: dedicated development Cloudinary credentials in this runtime's .env.
RUN_CLOUDINARY_INTEGRATION_TESTS=1 uv run pytest tests/integration/test_attachment_cloudinary.py
```

The isolated runner owns real Users, Servers, Gateway, MongoDB, RabbitMQ, a local
origin and two Communications instances, using disposable keys and storage. It
checks image/PDF sends, private reception on both instances, no empty conversation,
replay, history, channel search/reconnect, retained blocked history, unauthorized
downloads and post-deletion cleanup after an origin outage. MongoDB tests
cover concurrent sends, invalid references with full rollback, empty edits,
transactional deletion, shared cleanup leases, restart takeover and readiness.
The unit suite covers malformed files, false MIME, empty/exact/oversized files,
hashes, zero/five/six files, ownership and HTTP headers/body bounds.
