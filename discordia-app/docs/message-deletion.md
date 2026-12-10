# Delete channel messages on Web and Android

Both clients expose a right-hand **⋯** menu. Authors can edit or delete their
own active messages. Other messages offer deletion only when current server
navigation reports `can_manage_messages: true`. Shared maps that field to
`canManageMessages`; an absent field means false, and a present non-boolean
response is rejected. `can_delete_channels` never supplies message authority.
The hint is not a permission lease: Communications authorizes every command.

```mermaid
flowchart LR
    UI[Web / Android] --> Shared[Shared selection and state]
    Shared -->|delete_message| Gateway
    Gateway --> Communications
    Communications -->|current authorization| Servers
    Communications -->|persist tombstone| MongoDB
    Communications -->|ACK / message_deleted| Gateway
    Gateway --> Shared
    Shared -->|active history through Gateway| Communications
```

## Contract and confirmation

Deletion uses the existing authenticated Gateway `/ws` connection:

```json
{
  "type": "delete_message",
  "channel_id": "<uuid>",
  "message_id": "<uuid>"
}
```

`message_delete_ack` contains the persisted tombstone in `message`;
`message_deleted` also carries its `channel_id`. Both use the existing
Communications message schema and shared parser. Deletion requires null content,
a deletion timestamp, and a positive revision. Shared correlates the target ID
and conversation, and accepts foreign-author acknowledgements for moderators.
Duplicate/older state cannot restore a deleted message. The client sends no
identity or moderation assertion.

The confirmation reads **¿Eliminar este mensaje?**, followed by
**Se eliminará para todos y no se podrá recuperar.** Cancelar sends no command.
Eliminar starts one pending operation and disables duplicate confirmation and
cancellation until it settles. An editor and a deletion confirmation cannot be
opened at the same time. The new-message composer retains its draft.

The shared connection serializes send, edit, and delete because error frames
have no operation ID. Its existing ten-second acknowledgement deadline applies
to deletion. The message stays visible until a persisted acknowledgement, a
matching valid deletion event, or a complete history reconciliation removes it.
An ACK or event can confirm removal; a subsequent fan-out failure does not undo it.

## Errors and recovery

| Outcome                                                         | Client behavior                                                                                                                                                                       |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `not_found`                                                     | Generic failure, without claiming deletion or revealing whether authorization failed. Refresh active history and server navigation; explicit retry needs successful history recovery. |
| `delete_unavailable` / definite validation failure              | Keep the confirmation and message; permit explicit retry/correction.                                                                                                                  |
| Lost connection, lost ACK, malformed ACK, or uncertain delivery | Close the connection; require reconnection and a complete successful history refresh before explicit retry. Never automatically repeat the command.                                   |
| `forbidden`                                                     | Disable further operations and retain safe feedback.                                                                                                                                  |
| Another session deletes the selected message                    | Close its menu, editor, or confirmation and announce removal.                                                                                                                         |

Creation sequence does not replay earlier mutations. Before each new subscription,
Shared captures the IDs already represented. After admission it refreshes recent history,
paginating until their oldest creation sequence is covered or history is
exhausted. Communications history excludes tombstones. Only a complete,
successful read can retire captured IDs absent from that range; a partial or
failed read leaves them visible. Messages first received during that read are
outside the absence comparison.

Retired rows preserve their original sequence for contiguous replay and unread
progress but are hidden locally. This does not invent a backend revision or
mutation event. A retired ID cannot reappear through delayed history or active
WebSocket state. Connection replacement, conversation change, and session change
invalidate unfinished reads and commands. Received tombstones use the existing
revision-aware merge and remain in sequence tracking.

## Platform behavior

Web menus are keyboard reachable, move with arrow/Home/End keys, and close on
Escape, outside pointer input, or viewport movement. Confirmation traps focus
and makes the conversation inert. Escape cancels only before a command is
pending. An uncertain deletion offers Reconectar inside the confirmation, followed by
Reintentar historial if its fresh read fails. Eliminar stays disabled until the
recovery completes; reconnecting never repeats the delete command.
Cancellation returns focus to the ⋯ button. After removal, including a remote
deletion while the actions menu is open, focus moves
to the next available message or composer. The editor uses the same return path.

Android exposes a button with a minimum 44 by 44 touch target and native `Modal`
actions/confirmation. System Back cancels only when no command is pending.
Existing separate editing drafts and keyboard-aware editor scrolling are retained.

## Verification

From `discordia-app`, with the documented Node/npm versions:

```sh
npm test --workspace=@discordia/shared -- src/messages/useChannelMessageDelete.test.ts src/messages/useChannelMessageEdit.test.ts src/messages/gatewayChannelMessagesAdapter.test.ts src/servers/gatewayServersAdapter.test.ts
npm test --workspace=discordia-web -- src/features/messages/ChannelConversation.test.tsx src/features/messages/MessageDeletion.test.tsx
npm test --workspace=discordia-mobile -- src/features/messages/ChannelConversation.test.tsx src/features/messages/MessageDeletion.test.tsx
npm run validate
```

Runtime acceptance uses compatible Servers (DIS-275) and Communications
(DIS-252/DIS-235) builds through Gateway. Record the browser/version, Android
device or AVD/API level, and tested App build/source before claiming acceptance.
Expo exports and a native bearer probe do not prove Android behavior.

| Case                                                    | Required observation                                                                                   |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Author deletes an own message                           | Confirmation precedes command; both clients remove the message.                                        |
| Moderator deletes a foreign message                     | Eliminar is offered, Editar is absent; both clients remove it.                                         |
| Ordinary member targets a foreign message               | Action is absent; a forged command is rejected.                                                        |
| Moderation permission is revoked after navigation       | Communications rejects the stale action; generic feedback and refreshed navigation reflect revocation. |
| Cancel, duplicate taps, pending Back/Escape             | Cancellation sends nothing; only one command runs; draft is preserved.                                 |
| Remote removal during edit/confirmation                 | Selected controls close and show feedback.                                                             |
| Reload/reconnect after deleting an older loaded message | Removed content does not return, including a deletion before the replay cursor.                        |
| History page fails or completes late                    | Partial reads retain content; retired IDs do not reappear.                                             |

## Local verification record — 2026-10-07

Implementation source: `feature/DIS-236`, based on App `origin/dev` at `5658d3b`,
with the local DIS-236 changes. Node 22.22.3/npm 10.9.8 are within the documented
engine range. Local validation passed: Shared 840 tests, Web 144 tests, Mobile
164 tests, coverage thresholds, formatting, lint, typecheck, Web production
build, and Expo Android/iOS exports.

A temporary in-memory fixture rendered the production Web conversation in the
Codex in-app browser. Author/moderator action visibility, menu Escape,
confirmation presentation and focus, cancellation, and retained composer draft
were checked. This is presentation evidence; the browser engine version was not
available and this fixture is not Gateway runtime acceptance.

Real Gateway acceptance remains pending. A disposable `discordia-dis236` test
stack could not start Communications: the pinned `mongo:8.0.29-noble` image
refused host kernel `7.0.0-38-generic` because of its reported kernel
incompatibility. The disposable stack and volumes were removed, preserving the
previously running Servers test database. No infrastructure source was changed.
Android device acceptance also remains pending: no Android SDK, `adb`, device,
or AVD was available. No Android APK/device behavior is claimed from the exports.

New App dependencies, environment variables, and migrations: **None**.
