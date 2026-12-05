> English translation of [`0018-server-deletion-client-lifecycle.md`](0018-server-deletion-client-lifecycle.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0018: Confirm server deletion and retire only its client resources

> **Status note (DIS-395).** The client implementation this decision describes
> was replaced when both UIs were rebuilt; files and components named here no
> longer exist. The decision is kept as history. Current behavior is in the
> [Web](../../apps/web/docs/architecture-en.md) and
> [Android](../../apps/mobile/docs/architecture-en.md) documents.

## Status and responsibility

Agreed client contract for [DIS-303](https://linear.app/discordia-is2/issue/DIS-303)
and [DIS-25](https://linear.app/discordia-is2/issue/DIS-25) CA1–CA3. The interfaces
below are implemented Shared exports. Shared transport and lifecycle are implemented
in `serverDeletion.ts`, `gatewayServerDeletionAdapter.ts` and `useServerDeletion.ts`.
[DIS-311](https://linear.app/discordia-is2/issue/DIS-311) owns Shared transport,
validation and state. [DIS-312](https://linear.app/discordia-is2/issue/DIS-312) owns
both platform presentations, storage adapters and resource effects, with separate
browser and rebuilt Android APK evidence.

Platform composition is implemented in the
[deletion UI guide](../server-deletion-ui.md).
`useServerDeletionWorkspace` retains account-scoped presentation owners and inert
recovery references, while `useServerDeletionPresentation` closes unfinished
consent/checks when its workspace changes. These hooks add no command transport or
terminal registry. `useRetiredServerIds` exposes the existing login fence read-only
for route/history and matching-resource guards.

The [owner API v1](../../../discordia-servers/docs/adr/0008-server-deletion-events-en.md#owner-api-v1)
is authoritative for HTTP, authorization, normalization, audit and purge semantics.
Its agreed documentation is in DIS-302; new routes require DIS-310's backend implementation. Existing staff
DELETE, events and receipts retain that contract. Client code calls only Gateway.

## Context

Server owners need to delete a whole server through the owner API that Servers
defines. Deletion is terminal but completes in stages: Servers commits it at once,
while Communications and Notifications purge their data later and report receipts.
The requester can lose the HTTP response, log out or restart before learning the
outcome, and other members only observe the deletion through existing signals.
Every client resource tied to the server (list pages, navigation, notification
scope, chat, presence and voice) must be retired without affecting other servers or
the login.

## Decision and alternatives

Read current server identity/name and own membership before offering deletion.
Only `membership.isOwner === true` for that server presents an enabled command;
an administrator, staff flag or role grant does not substitute for ownership.
Servers reauthorizes under its mutation lock, so this is presentation, not a lease.
Bind both reads to the current login and server; inconsistent owner membership
IDs require a fresh read rather than guessing ownership.

Require explicit name entry and confirmation. A validated acknowledged operation
means Servers has committed terminal deletion, even while remote purge is pending.
Retire that workspace immediately through existing resource owners. Do not copy
[membership departure](0017-server-departure-confirmation-en.md): its follow-up
membership absence check protects a possible rejoin, whereas deletion is terminal.
Neither a missing membership nor an arbitrary 404 proves a deletion operation.

Retain a minimal per-account recovery reference before sending. An in-memory-only
intent would strand a requester after logout, restart or loss of the HTTP response;
requiring the user to save and enter a UUID was rejected. Persist only server UUIDs,
never confirmation text, names, tokens, event IDs, timestamps or operation results.
References support explicit reads, not a retry queue or a deletion history service.

## Shared interfaces

These examples use screen-facing camelCase. The adapter alone maps the six-field
wire operation to this discriminated result. UUIDs and timestamps are validated
strings; `accessVersion` remains the original canonical decimal string.

```ts
export type ServerDeletionOperation = Readonly<{
  serverId: string;
  deletionEventId: string;
  accessVersion: string;
  requestedAt: string;
}> &
  (
    | Readonly<{ status: 'pending'; completedAt: null }>
    | Readonly<{ status: 'completed'; completedAt: string }>
  );

export type ServerDeletionAdapter = Readonly<{
  confirm(
    serverId: string,
    input: Readonly<{ confirmServerName: string }>,
    signal: AbortSignal,
  ): Promise<ServerDeletionOperation>;
  status(
    serverId: string,
    signal: AbortSignal,
  ): Promise<ServerDeletionOperation>;
}>;

export type ServerDeletionFailure = Readonly<{
  code:
    | 'owner_required'
    | 'server_unavailable'
    | 'invalid_confirmation'
    | 'session_expired'
    | 'outcome_uncertain'
    | 'recovery_unavailable'
    | 'recovery_storage_unavailable';
  message: string;
}>;

export type ServerDeletionRecoveryStore = Readonly<{
  read(userId: string): Promise<readonly string[]>;
  remember(userId: string, serverId: string): Promise<void>;
  forget(userId: string, serverId: string): Promise<void>;
}>;
```

The existing `ServersAdapter` exposes `deletion?: ServerDeletionAdapter`; absence
means this capability is not configured, not that the user lacks ownership. Reuse
its current authorization function and `membership.current`/`open` reads. Do not
make unrelated fixtures implement deletion or change the staff transport.

```ts
export type ServerDeletionPhase =
  | 'closed'
  | 'loading'
  | 'confirming'
  | 'submitting'
  | 'accepted_pending'
  | 'completed'
  | 'denied'
  | 'invalid_confirmation'
  | 'outcome_uncertain';

export type ServerDeletionState = Readonly<{
  serverId: string;
  serverName: string | null;
  isOwner: boolean | null;
  confirmation: string;
  phase: ServerDeletionPhase;
  operation: ServerDeletionOperation | null;
  error: ServerDeletionFailure | null;
  checking: boolean;
}>;

export type ServerDeletionActions = Readonly<{
  open(): Promise<void>;
  editConfirmation(value: string): void;
  confirm(): Promise<void>;
  cancel(): void;
  checkStatus(): Promise<void>;
}>;
```

`useServerDeletion(serverId, servers, recoveryStore, onTerminal)` exposes that
state and those actions. `onTerminal(operation)` is a scoped, at-most-once local
retirement notification per mounted server/login intent, not a broker receipt.
Status progress remains in state; repeated reads must not repeatedly navigate.
Retirement effects are idempotent because another independently mounted recovery
intent can observe the same operation.
`operation` is null before acknowledged acceptance; accepted/completed phases
carry the matching operation variant. `checking` is separate so a failed read
cannot erase known acceptance or turn a completed operation back into pending.
Platforms render controls, navigate and implement storage; Shared imports no
DOM, React Native, Expo Router or platform storage API.

### Transport, validation and errors

| Method    | Gateway path                                | Request                                                      | Expected result                                     |
| --------- | ------------------------------------------- | ------------------------------------------------------------ | --------------------------------------------------- |
| `confirm` | `POST /api/v1/servers/{server_id}/deletion` | Exactly `{ "confirm_server_name": input.confirmServerName }` | 202 with a validated pending or completed operation |
| `status`  | `GET /api/v1/servers/{server_id}/deletion`  | Bodyless; no confirmation or event ID parameter              | 200 with the same validated representation          |

Use current authenticated authorization for every request, `cache: 'no-store'`,
caller cancellation and a 15-second deadline including body decoding. Validate
the exact six wire fields, matching server UUID, event UUID, UTC-aware timestamps,
canonical access revision in `1..9223372036854775807`, and status/timestamp pairing.
Completion cannot predate request time. Never pass the revision through `Number`.
For a known operation, status must retain event ID, revision and requested time;
reject conflicting results and preserve the prior knowledge. Completed is monotonic.

Confirmation follows the owner ADR's Python `str.strip()` and printable-character
rules, raw 1–100 code-point length and null-byte rejection. Preserve case, internal
spaces and Unicode code points. JavaScript `trim()` and the creation-name validator
are not automatically equivalent to that contract. For example, outer U+0085 is
stripped by Python, an internal tab is invalid, and canonically equivalent Unicode
spellings are not normalized into a match. A changed stored name requires fresh
display data and another deliberate confirmation; never fill or resend it silently.

| Observation                                                                                          | Shared failure / decision                                                                                                        |
| ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| POST 403 with `Current owner required`                                                               | `owner_required`; denied, no deletion acknowledgement                                                                            |
| POST 404 with `Server not found` or terminal `Server deletion not found`                             | `server_unavailable`; unavailable to this actor, not evidence of a successful deletion                                           |
| POST 409 with `Server name confirmation does not match`, or 422 input validation                     | `invalid_confirmation`; clear confirmation, refresh current owner/name before reconfirmation                                     |
| Definitive 401                                                                                       | `session_expired`; respect the existing session owner, never replay POST                                                         |
| POST timeout/network loss/5xx, malformed success, unexpected response, or interruption after sending | `outcome_uncertain`; keep the reference and offer only a read-only check until a separate fresh intent                           |
| GET non-success, including non-disclosing 404, timeout or malformed result                           | `recovery_unavailable` (401 uses `session_expired`); unknown remains uncertain, acknowledged acceptance/completion remains known |
| Recovery reference cannot be saved before POST                                                       | `recovery_storage_unavailable`; no POST, retain editable context                                                                 |

Recognize expected safe domain details; never display raw response bodies or
internal exceptions. A response that cannot be classified safely is not proof of
no mutation. The owner ADR permits exact authorized POST replay, but this client
uses GET for recovery and never automatically retries a destructive command.
Only the retained requester or current staff may discover status. Event UUIDs,
old ownership, a saved reference and knowledge of the name confer no authority.

## Canonical transition table

| Current state / event                                           | Next state and allowed action                                   | Workspace / reference effect                                                     |
| --------------------------------------------------------------- | --------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Closed; user opens action                                       | Loading; read current server and own membership                 | No mutation or reference yet                                                     |
| Loading; coherent current owner/name                            | Confirming; empty editable confirmation                         | No mutation                                                                      |
| Loading; non-owner or inaccessible server                       | Denied; explain current restriction                             | No deletion claim; withdraw inaccessible content through its owner               |
| Loading; transient read failure                                 | Remain loading with safe error; explicit `open` retries reads   | No POST or optimistic removal                                                    |
| Confirming; empty/invalid/mismatched text                       | Invalid confirmation; edit or cancel                            | No POST                                                                          |
| Confirming; explicit valid confirmation                         | Submitting; freeze server/login/name, save reference, then POST | One admitted command; save failure returns to confirming with error              |
| Before sending; cancel                                          | Closed; retire pending reads/storage continuation               | No POST; remove only a newly prepared reference                                  |
| Submitting; duplicate confirm/check                             | Remain submitting; ignore duplicate action                      | No second command or overlapping recovery read                                   |
| Submitting; validated acknowledged pending                      | Accepted pending                                                | Retire matching workspace; retain reference                                      |
| Submitting or checking; validated completed                     | Completed                                                       | Retire matching workspace if needed; forget reference                            |
| Submitting; definitive denial or invalid confirmation           | Denied or invalid confirmation                                  | No terminal claim; remove a new reference if no earlier unresolved intent exists |
| Submitting; response lost/invalid or cancellation after sending | Outcome uncertain while mounted                                 | Preserve context unless separately denied; retain reference                      |
| Uncertain; user explicitly checks                               | Same phase with `checking: true`; GET only                      | No POST or optimistic removal                                                    |
| Checking; validated pending/completed                           | Accepted pending/completed                                      | Same retirement and reference rules as acknowledgement                           |
| Checking; 404/failure                                           | Prior phase with safe error and `checking: false`               | Never infer absence or restore a retired workspace                               |
| Pending; user explicitly checks and still pending               | Accepted pending                                                | No repeated navigation; no completion claim                                      |
| Pending/completed; user dismisses feedback                      | Close presentation; retain acknowledged terminal knowledge      | Pending reference remains; completed reference is forgotten                      |
| Uncertain/denied/invalid; user starts a separate attempt        | Loading, then fresh owner/name and empty confirmation           | Explicit confirmation required again; no automatic resend                        |
| Any live intent; login/account/server/adapter change or unmount | Retired owner; replacement starts independently                 | Abort I/O, suppress late effects; unresolved saved reference survives            |
| Matching existing `server_deleted` signal                       | Terminal workspace retirement, independent of this form         | No operation audit or completed-purge claim for another member                   |
| Generic denial / suspension                                     | Withdraw inaccessible detail/resources; refresh discovery       | Do not label it deletion or completed purge                                      |

Editing cannot release the submitting guard. `cancel` aborts local work; after
POST starts it cannot undo a possible commit. Guard callbacks as well as aborting
because an adapter may ignore cancellation. Logical identity is
`(userId, sessionId, serverId, adapter/intent generation)`, not the access token.
Same-session renewal preserves the intent. A retired intent cannot navigate,
remove scopes or update a replacement form. Its late network callbacks cannot
forget recovery references. Cancellation finishes cleanup of a reference prepared
for an unsent command before admitting a replacement intent for that account/server;
it cannot erase an older unresolved reference.

## Recovery reference lifetime

Use a versioned per-user key, `discordia.server-deletion-recovery.v1.<userId>`,
whose value is a deduplicated JSON array of server UUIDs. Web uses local storage;
Android uses the installed Expo SecureStore through a separate adapter. The user
UUID comes from the active authenticated identity, not email or route input.
These references are non-secret locators, never authentication or terminal proof.
Do not mix them into existing session/presentation records or clear them on logout.

Load only the active account's references, validate UUIDs, and hide them from
other accounts and logged-out screens. Malformed local records confer no state
or authority. Read failure shows safe recovery feedback without altering login.
Platform storage operations are asynchronous at the Shared boundary. Serialize
updates within the current application so saving one server does not erase another.
Storage is device-local; clearing browser/app data removes this convenience.

Save before invoking POST; cancel/identity retirement before sending prevents
the POST and removes only a newly prepared reference. A definitive rejection may
remove that new reference, but never erase an older unresolved attempt. Once sent,
retain it on uncertainty, session retirement or pending purge. Forget it after a
validated completed result. If removal fails, a repeated manual GET is harmless;
do not downgrade completed knowledge. Never interpret a saved UUID as proof that
the request was sent, accepted or is still pending.

The signed-in workspace, outside selected-server detail, presents each reference
with an explicit **Check deletion** action. A new login as the same requester can
read status despite membership removal. Loading, focus, reconnect, token renewal
and restoring references do not issue deletion POSTs or automatic status polling.
Any new check uses the new session and a fresh scoped owner. Another account gets
no previous account's card, and backend recovery remains non-disclosing.

```mermaid
sequenceDiagram
    actor Person
    participant UI as Web or Android workspace
    participant Shared as Shared deletion intent
    participant Store as Account reference adapter
    participant API as Gateway / Servers
    Person->>UI: Open deletion, enter name, confirm
    UI->>Shared: Confirm current server/login intent
    Shared->>Store: Save user-scoped server UUID
    Store-->>Shared: Saved
    Shared->>API: POST confirmed deletion
    alt Validated acknowledged operation
        API-->>Shared: 202 pending or completed
        Shared-->>UI: Retire matching workspace, show known status
    else Response lost after possible commit
        Shared-->>UI: Outcome uncertain, retain reference
        Person->>UI: Sign in again as same user, Check deletion
        UI->>Shared: New intent, explicit read-only check
        Shared->>API: GET deletion status with current session
        API-->>Shared: Authorized operation or non-disclosing failure
        Shared-->>UI: Known pending/completed, or still uncertain
    end
    Note over UI,API: Only completed operation proves both remote receipts, no client retry queue
```

This diagram owns client intent/recovery only. The canonical backend purge and
receipt sequence remains in [Servers architecture](../../../discordia-servers/docs/architecture-en.md#administrative-and-owner-server-deletion).

## Resource owners and remote observations

| Current owner / source                                                                                                                                                                 | Required deletion behavior in DIS-311 / DIS-312                                                                                                                                                                                                                                                                        |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`useServerList`](../../packages/shared/src/servers/hooks.ts)                                                                                                                          | Retire in-flight first/more pages, clear old cursor and reload page one. Add terminal exclusion separate from departure's rejoin-permitting `remove`; filter every later page by acknowledged terminal UUIDs for this login. Preserve unrelated entries.                                                               |
| [`useServerNavigation`](../../packages/shared/src/servers/useServerNavigation.ts)                                                                                                      | Retire matching detail reads, socket/reconnect work and callbacks before withdrawal. Late results cannot restore data. Denied content is withdrawn; transient transport failure alone is not terminal.                                                                                                                 |
| Web workspace/navigation (former `ServersScreen.tsx`)                                                                                                                                  | Extend existing scoped departure effects. Forget only the matching selected route, remembered server/channel and history targets; preserve a selected unrelated server. A terminal UUID cannot be reopened by Back or explicit navigation in the same login. Keep recovery/status feedback outside the retired detail. |
| Android workspace (former `ServersScreen.tsx`)                                                                                                                                         | Remove matching rail/notification scope and replace matching route parameters with home; do not redirect from another server. Refresh authoritative discovery on subsequent focus. Keep recovery outside retired detail.                                                                                               |
| [`NotificationSessionProvider`](../../packages/shared/src/notifications/notificationSession.tsx)                                                                                       | Call `removeScopes([serverId])`; matching pending reads and scope registration must stay retired despite late list/detail callbacks. Keep session-wide feed and unrelated scopes; do not globally clear notification state.                                                                                            |
| [`useChannelMessages`](../../packages/shared/src/messages/useChannelMessages.ts), [`useVoicePresence`](../../packages/shared/src/voice/useVoicePresence.ts) and mounted channel owners | Unmount/retire matching history, drafts, subscriptions, presence and callbacks; retain unrelated owners. Reuse existing socket teardown rather than add a parallel cleanup service.                                                                                                                                    |
| Web `VoiceSessionProvider` (former `VoiceSession.tsx`)                                                                                                                                 | Call existing `leave` only if `voice.target.serverId` matches, including microphone/connecting attempts. Stop tracks, peers, playback and late callbacks through its owner. Browsing deletion of A while calling B preserves B.                                                                                        |
| Android voice (former `VoiceChannel.tsx`)                                                                                                                                              | Retain route-focus/foreground AppState cleanup. Matching route replacement ends capture/peers; background/blur already ends the call. Returning never silently rejoins.                                                                                                                                                |
| Shared active-session owner and platform session storage                                                                                                                               | Deletion does not log out, revoke login or clear unrelated account/session data. Logout still retires all live session-bound resources through existing owners.                                                                                                                                                        |

Extend `NavigationLiveListener.failed` compatibly with an optional second argument
`reason?: 'forbidden' | 'server_deleted' | 'server_suspended'`. Its existing
`denied: boolean` remains first, and current one-argument consumers stay valid.
The adapter forwards a recognized existing error code; malformed frames, transport
failure and a generic policy socket close must not fabricate `server_deleted`.
In DIS-311, expose `accessDenied: boolean` and optional `unavailableReason` with
that same reason union on the navigation result. Initial state has no denial or
reason. Current HTTP access denial sets the boolean without inventing a reason;
the existing socket error supplies a recognized reason. A successful current
read clears generic denial, but never reopens an already terminal exclusion.
No WebSocket frame, endpoint or backend event is added.

For another member, a matching `server_deleted` signal retires only that server.
They do not need, and must not be sent to discover, the requester's operation.
Generic forbidden/suspension/HTTP access denial clears inaccessible detail and
matching active resources and refreshes the membership-backed list. It can remove
an inaccessible server from current presentation, but must not create a deletion
audit or label purge complete. Reload/reconnect reads current authorized discovery;
mere absence from a partial page is not terminal evidence. Do not change the
existing ordinary permission-invalidation refresh behavior.

Record terminal exclusions in the current logical login, independent of route
mounts, before retiring resources or starting replacement reads. Recovery of A
while viewing B must not navigate B away or interrupt its call. A new session
rebuilds its presentation from authoritative reads; an unresolved local reference
alone must not exclude a server. Neither a stale page nor notification scope
registration may reintroduce a terminal UUID during the current login.

Existing asynchronous eviction can lag during a broker outage. Local acceptance,
socket closure, an unread-scope removal and publisher confirmation prove neither
cross-device delivery nor completed purge. Only validated `status: 'completed'`
with its timestamp permits completed-purge feedback, after both correlated
Communications/Notifications receipts under the owner API.

## Acceptance examples and verification handoff

| Scenario                                                        | Required evidence in implementation issues                                                                                                                                                                                                |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Owner cancels or leaves confirmation empty                      | Shared and both platform tests: zero POSTs; no retained new reference; server/login/resources remain.                                                                                                                                     |
| Whitespace/Unicode and renamed server                           | Adapter/validation fixtures match owner normalization, including raw length, null bytes, U+0085, internal tab, case and non-normalized spelling. 409 clears confirmation; fresh name and owner are read, never automatically resubmitted. |
| Administrator without ownership / ownership transfer wins       | Disabled owner action from current membership; forced command receives safe denial. Former owner must obtain fresh data before any new intent.                                                                                            |
| Double click and save failure                                   | Exactly one admitted POST; no POST when storage fails or cancellation wins before sending. Pending controls cannot admit another mutation.                                                                                                |
| Alice's response is lost after commit                           | Server context is uncertain; UUID remains saved. Same requester logs in again and explicitly GETs status, without membership/name/event ID or another POST.                                                                               |
| Bob knows Alice's server UUID                                   | Backend recovery 404 is non-disclosing. No operation/purge success; account switch exposes none of Alice's references. A 404 while a commit is still pending remains uncertain.                                                           |
| Delayed/out-of-order receipts or broker outage                  | Valid pending retires local workspace and says cleanup is pending. Manual GET remains pending after one receipt; only both correlated receipts produce completed feedback. Client disappearance is insufficient evidence.                 |
| Malformed or conflicting operation                              | Reject wrong server/event, rounded/numeric/overflow revision, extra/missing fields, invalid timestamps and inconsistent status pairing. Keep any earlier acknowledged operation.                                                          |
| Server switch, logout, new session, unmount, Android background | Ignored-abort late responses and storage continuations cannot mutate replacement state/resources. Same-session token renewal keeps intent; Android media still closes on blur/background.                                                 |
| Late paginated list/detail/notification results                 | Terminal server never reappears or resubscribes. Unrelated servers, their cursor repair results and active resources survive.                                                                                                             |
| Remote deletion versus generic denial                           | Existing explicit deletion signal retires the member's selected server without operation discovery; generic denial withdraws access and refreshes reads without a purge claim. Reload/reconnect cannot reopen terminal content.           |
| Web call scope / Android lifecycle                              | Delete selected A while calling A: release pending/acquired media. Delete A while calling/viewing B: preserve B. Android route replacement/AppState retires native media and return requires explicit join.                               |

Use the pending/completed JSON examples in the owner API as consumer fixtures,
including access revision `9007199254740993`; do not invent a second wire schema.
DIS-303 verifies these examples, TypeScript declarations, relative links/anchors,
Mermaid syntax and claims against current source, plus the repository's required
validation/audit/Web image checks. Passing checks here proves documentation and
baseline compatibility, not availability of owner routes or deletion UI.

DIS-311 includes adapter/hook/race tests with the implementation. The login-scoped
terminal store is independent of persisted recovery references: list pages filter
its exclusions, navigation refuses excluded reads/watches, and the notification
provider removes matching scopes through its existing coordinator and filters
subsequent registrations. The reference preparation/cleanup slot is serialized per
account/server across storage replacement; concrete platform stores still serialize account-wide writes.
This preserves old unresolved references without adding a command retry queue.

DIS-312 must prove
both platform flows, reload/restart absence, recovery, delayed cleanup and scoped
text/voice teardown through real Gateway. Record actual browser and rebuilt APK
device/emulator identities separately from bundle exports, and correlate backend
operation completion to the two data-owner receipts before claiming DIS-25 CA1.

No new environment variables, migrations, dependencies, Gateway routes, realtime
protocol, purge worker or automatic retry queue. Backend routes must be deployed
before clients enable this capability; existing purge consumers remain prerequisites.
Client rollback can remove presentation, never restore a terminal server or cancel
committed cleanup. Reference storage is a convenience, not a restoration mechanism.

## Consequences

- A validated acknowledgement retires the server's workspace at once, even while
  remote purge is pending; only a validated `completed` status permits
  completed-purge feedback.
- Each account keeps device-local server UUID references for an explicit **Check
  deletion** read. They are locators, never proof or authority, and clearing
  browser or app data removes them.
- The client never retries the destructive POST or polls status automatically;
  uncertainty is resolved only by an explicit read-only check.
- Deletion does not log out or touch other servers: a call or view on another
  server survives.
- No new environment variables, migrations, dependencies, Gateway routes, realtime
  protocol or retry queue are added, but backend routes must be deployed before
  clients enable the capability.
- Rolling back the client removes presentation only; it cannot restore a terminal
  server or cancel committed cleanup.
