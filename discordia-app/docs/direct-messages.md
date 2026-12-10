# Web and Android direct messages

Both clients use the Communications-owned [direct-message v1 contract](../../discordia-communications/docs/direct-messages.md)
through Gateway. Private messages have account, conversation and message IDs;
there are no synthetic server/channel IDs and no Notifications unread state.
The authenticated workspace offers a labeled **Mensajes directos** rail destination independently of servers, including while the rail is collapsed. The destination remains visible if its session owner is unavailable and explains how to restore the session.
Remote channel-message authors also offer **Mensaje directo**: an inline author action on Web and a message-menu action on Android. This avoids entering server administration to initiate private contact. Authorized member rows retain **Enviar mensaje** for another account, using its
Users ID rather than its membership ID. Existing conversations resolve Users names
and available avatars through the established profile-summary reader; unavailable
names do not prevent messaging. There is no global directory or UUID entry form.

## Ownership and lifecycle

`packages/shared/src/directMessages/provider.tsx` mounts one in-memory owner per
immutable login. It survives server/channel/Profile navigation and token renewal.
Web binds document visibility and online recovery; Android binds AppState and
native Back navigation. Hidden/background owners close sockets and cancel reads;
foreground admission reconciles before enabling mutations. Logout, login replacement
and provider teardown cancel work and erase messages, drafts and attempts. Late
results cannot update another login. Nothing private is stored in local storage,
native storage, logs or URLs.

```mermaid
sequenceDiagram
  participant View as Web / Android views
  participant Owner as Shared session owner
  participant Gateway
  participant Communications
  View->>Owner: Select account / open conversations
  Owner->>Gateway: Authenticated /ws (existing platform constructor)
  Gateway->>Communications: Session-authorized connection
  Communications-->>Owner: connected, dm.ready.v1
  Note over Owner: Buffer incoming message events
  Owner->>Gateway: Conversation pages, fixed-through history pages
  Gateway->>Communications: Participant-authorized reads
  Communications-->>Owner: Durable rows, including tombstones
  Note over Owner: Merge revisions and buffered events
  Owner-->>View: Connected state and confirmed rows
  View->>Owner: Send / edit / confirmed delete
  Owner->>Communications: One dm.*.v1 command at a time via Gateway
  Communications-->>Owner: Durable ACK and personal live events
```

A new recipient remains provisional until the first message is confirmed. The
conversation list retains the backend's creation ordering; messages do not reorder
existing conversations. History is ascending, starting at zero; **Cargar más
mensajes** follows the next page with the same captured `through`. All sequence
positions remain decimal strings with BigInt comparisons, including values above
JavaScript's safe integer range. The durable cursor advances only over contiguous
creation positions, including tombstones. Identity collisions or invalid runtime
responses fail safely rather than silently accepting inconsistent private state.

## Recovery and commands

Personal admission must deliver `dm.ready.v1` before any HTTP reconciliation.
Initial selection reads one history page. Reconnect rereads loaded conversation
histories from zero in bounded pages through one captured boundary per history;
this refreshes existing edits/deletions as well as missed creations. This deliberate
simple strategy can read more than the previously visible page on reconnect.
Events arriving during HTTP reads or name enrichment remain buffered until all
reads finish, then merge by ID and greatest revision. Creation gaps and
`dm.recovery_required.v1` request serialized recovery. New arrivals cannot extend
an in-progress fixed-through walk. A bounded event buffer forces fresh admission
if recovery cannot keep up; transport failures reconnect with capped backoff.

Only one mutation can be pending because ordinary `dm.error.v1` envelopes do not
identify a command. A command timeout or ambiguous `unavailable` retires its socket;
a late response cannot settle a later command. Reconciliation must finish before
another mutation. An uncertain send retains exactly its original recipient,
content and `client_message_id`; explicit retry uses that tuple even when a newer
draft exists. A matching recovered row clears the attempt without resending.
ACK/live duplicates produce one row. Confirmed messages stay visible after
`delivery_unavailable`, which reports a live-publication failure after persistence.
An uncertain edit/delete requires rereading before another mutation is allowed;
editing is not blindly repeated. Failed composer and inline-edit drafts remain
available. Own-message actions are presentation hints; Communications reauthorizes
every command. Deleted rows retain their position and expose no mutation actions.

## User blocking

The selected participant's header opens the existing Users-owned block/unblock
confirmation on Web and Android. The block provider remains independent from the
direct-message session: it rereads Users after mutations, while Communications alone
decides whether each new direct send is accepted.

The client therefore does not disable its composer from the current user's own block
state. A block is directional, and local state cannot reveal whether the other
participant blocked the caller. When a send receives neutral `not_found`, Shared
shows only that private contact is unavailable, keeps the confirmed history and exact
draft, and permits a later explicit send. It neither hides old rows nor claims the
reason for the denial.

## Verification

From the App repository root:

```sh
npm run validate
```

This runs formatting, lint, typecheck, tests/coverage, Web build and Android/iOS
bundle exports. Exports are not an APK build or on-device evidence.
Focused tests cover parsing, large sequences, page boundaries, revisions,
readiness, stable retries, command serialization, recovery, session cleanup,
StrictMode replay, visibility/AppState, member entry and connected Web actions.

With the compatible local stack already running on Gateway port 18006, run:

```sh
cd packages/shared
../../node_modules/.bin/vitest run --config vitest.direct-gateway.config.ts
```

The explicit probe is excluded from ordinary tests. It creates two disposable
accounts, checks personal live delivery, first-send creation, idempotent resend,
author edits/deletes, recipient recovery, blocking from an established conversation,
neutral denial, preserved history, reverse-direction contact, unblock, and restored
sending through the actual Shared Gateway adapters, then revokes both sessions. Test
accounts and their private tombstones remain in the development database. The probe
prints no credentials or message content. It exercises browser credential
subprotocols through Node's WebSocket; it does not prove browser layout, native
handshake, native rendering or device lifecycle. The original DIS-360 cases passed
against the local stack on 2026-11-03; the DIS-365 extension requires compatible
Users DIS-314 and Communications DIS-315 revisions.

Real visual acceptance remains separate: two accounts must exchange Web ↔ Android
messages from the rebuilt APK; receive while another screen is open; background
and return; and recover creations, edits and deletions without duplicates.
Include narrow screens, focus, reduced motion, enlarged text, safe areas and the
Android keyboard. No Android runtime evidence is recorded by this implementation.

Environment variable additions/changes: **None**. Existing `VITE_API_BASE_URL` and
`EXPO_PUBLIC_API_BASE_URL` retain their Gateway meaning. Dependencies: **None**.
App migrations: **None**. Compatible Communications/Users deployment and backend
migration readiness remain prerequisites owned by DIS-360. Users DIS-314 owns block
state, Communications DIS-315 owns contact enforcement, and DIS-365 only integrates
their confirmed outcomes into the existing client flow.
