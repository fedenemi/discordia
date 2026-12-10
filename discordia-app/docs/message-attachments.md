# Message attachment logic

The Shared attachment pipeline consumes Communications' local
[private attachment contract](../../discordia-communications/docs/message-attachments.md).
It supports channel and direct-message creation, ACK/live delivery, history,
recovery and channel search. Web and Android composers expose selection, removal and file-only sending. Images render inline and PDFs offer an authenticated download or native sharing handoff. Native device acceptance remains separate from component and adapter tests.

## Preparing and sending

`prepareWebMessageAttachment` and `prepareMobileMessageAttachment` read original
bytes and calculate SHA-256 with browser crypto and the existing Expo Crypto
dependency respectively. Android receives an already-readable URI: this stage
uses the platform document picker at the presentation boundary. Neither helper transforms images.
Use a lifecycle AbortSignal so a late read cannot enter a replacement draft.

Construct a `MessageAttachmentUpload` with `createGatewayMessageAttachments`,
exactly one channel/recipient destination, the captured text and prepared files.
It snapshots bytes and metadata and assigns immutable message/file UUIDs.
JPEG, PNG, WebP and PDF are accepted, up to five files and 10 MiB
(10,485,760 bytes) per file. Backend decoding and authorization remain final.

Pass that same upload object to Shared's channel hook `sendAttachments(upload)`
or the connected DM view model's `sendAttachments(upload)`. Existing `send()`
remains text-only. Admission checks destination and connection, serializes work,
reserves files, uploads original bytes sequentially and emits the existing socket
command with ordered `attachment_ids` only after all files are ready. Empty text
is normalized for file-only sends. Empty text without files remains invalid.

The upload object's `subscribe` and stable `getSnapshot` expose readiness,
per-file completion, busy state and safe error codes for the platform presentation.
Recoverable HTTP failures preserve the reservations; explicit retry uses the same
object and skips completed uploads. A lost POST response repeats the original
reservation, including its IDs, digest, destination and message attempt.

```mermaid
stateDiagram-v2
  selected --> uploading: Send
  uploading --> failed: HTTP failure
  failed --> uploading: Explicit retry, same IDs
  uploading --> ready: All files uploaded
  ready --> submitted: Emit immutable socket command
  submitted --> confirmed: ACK or recovered message
  submitted --> ready: Definite server rejection
  ready --> cancelled: Discard before submission
  selected --> cancelled: Discard
```

## Cancellation and uncertain results

The upload object owns no routes or storage. The selection owner must keep
it while retrying and discard unsent attachments when leaving the conversation.
Abort and await in-flight preparation before calling `cancel(signal)`. Cleanup
attempts every intended reservation, including one whose response was lost;
neutral absence is already clean. Failed cleanup remains retryable. The backend's
24-hour expiration handles work which cannot be cleaned up after session loss.

After socket submission, a timeout cannot establish rejection. Keep the object,
text, destination and IDs; never cancel its references or recreate the message.
The DM session retains uncertain commands and reconciles before explicit retry.
The channel sender reuses the upload's command and recognizes recovered own rows
before resending. A confirmed attempt cannot emit another command. Definite
validation/contact/policy refusals permit cancellation again. Edits preserve
files; an active message with files may have empty edited text. Tombstones expose
no files, and absent legacy attachment fields normalize to `[]`.

Channel connection/navigation teardown aborts in-progress uploads. DM selection,
Back and background suspension abort pre-send preparation; already submitted
private attempts stay with the login-owned recovery mechanism. Both HTTP and
preparation reject results from a different login. Drafts, bytes and credentials
are never written to application storage or logs.

## Private downloads

Use `adapter.download(reference, signal)` to obtain authenticated original bytes.
Only exact relative attachment-content paths matching the reference ID are
accepted; credentials never follow a supplied external URL or redirect. The
adapter uses no-store requests, checks returned MIME and size, and bounds network
waiting. Missing/inaccessible files produce neutral `not_found`; validation,
oversize, session and provider failures have safe client errors.

The Web view must create/release its own Blob URLs. Android rendering and
an explicit save/open handoff must own their private temporary files and cleanup.
An already exported copy cannot be recalled. No provider URL is public.

## Verification and rollout

From the App root:

```sh
npm run validate
node scripts/audit-npm-vulnerabilities.mjs
bash scripts/assert-message-attachments-gateway.sh
```

The explicit runner builds the current sibling Users, Servers, Communications,
Gateway and private origin, using DIS-377's maintained isolated stack. It creates
its own Compose project, random loopback Gateway port, keys, disposable accounts
and volumes, then removes the project. Its separate Vitest config is excluded
from normal unit tests. The probe exchanges PNG/PDF in a channel and DM, verifies
live delivery/history and idempotent replay, compares downloaded byte digests and
checks that an outsider cannot download either attachment. It proves Shared
adapter integration, not browser layout, native network behavior or device UI.

Unit coverage includes malformed references, legacy rows, file-only messages,
partial failure, stable retries, cancellation, login replacement, send admission,
typed HTTP errors and original-byte preparation on both platforms.

Deploy the compatible DIS-377 services, Gateway routes and Communications
migration before exposing client controls. This App stage adds no runtime environment variables or migrations. Android adds expo-document-picker compatible with Expo 57 and requires a rebuilt APK. The probe-only optional
`ATTACHMENTS_GATEWAY_BASE_URL` selects its disposable Gateway; the runner sets it.
Existing public Gateway settings retain their meaning. Physical Android acceptance of the document selector and native file handoff remains pending.
