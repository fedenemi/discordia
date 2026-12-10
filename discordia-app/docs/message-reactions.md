# Shared channel message reactions

The shared implementation consumes the [Communications reaction contract](../../discordia-communications/docs/message-reactions.md)
through the existing authenticated Gateway socket and history reader. Servers and
Communications authorize every command. App adds no dependency, generated catalog,
environment variable, migration or backend restriction on Unicode support.
Reactions can also use the current server's [custom emojis](custom-emojis.md).

Web and Android expose the shared reaction controls. Real Gateway and device
acceptance remain pending.

## Shared interface

- `ChannelMessage.reactions?: readonly ChannelReaction[]` contains `emoji`, an
  absolute positive `count`, and personalized `reactedByMe`.
  `reactionsRevision?: number` is independent of content `revision` and creation
  `sequence`. Missing fields on a creation/content event do not clear known state.
- `COMMON_REACTION_EMOJIS` contains twelve common Unicode choices. It is a product
  palette, not a provider allowlist. `channelReactionOptions(message.reactions)`
  also offers every existing identity on that message, including tones, flags
  and ZWJ sequences. Provider spellings are preserved without normalization.
- `ChannelMessagesConnection.setReaction({ requestId, channelId, messageId,
emoji, reacted })` sends desired own presence and resolves with a
  `ChannelReactionUpdate`. Only the command type, request UUID, channel, message
  and emoji go over the wire; the client sends no actor or permissions. A
  Unicode emoji is `{ kind: 'unicode', value }`; a custom emoji command sends
  only `{ kind: 'custom', id }`, while ACKs, events and history carry
  `{ kind: 'custom', id, name }`. `reactionKey` (`custom:<id>` or the Unicode
  spelling) is the identity used by clocks, chips and picker options.
  Read/send-only fixtures can omit this optional capability.
- `ChannelMessagesListener.onReaction` receives validated absolute state from
  ACKs and live events. Runtime readers validate channel/message/actor identity,
  Unicode sequence shape or canonical custom UUID and name, safe integer
  counts/revisions and boolean presence.
  Communications' pinned Unicode catalog remains the acceptance authority.
- `useChannelMessages` exposes `reactToMessage(messageId, emoji)`, `canReact`,
  `reactionOperation` and `retryReaction()`. Selecting a current own reaction
  requests removal; another selection requests addition. `reactionOperation`
  carries the captured `messageId`, `emoji`, desired `reacted`, `pending`,
  `uncertain`, `recovering` and safe `error`. The platform uses its existing
  cryptographic UUID generator for request IDs, including Expo Crypto on Android.

## Ordering and lifecycle

`channelReactions.ts` owns separate clocks for each message/emoji count and its
own presence. Other actors' events never advance the own-presence clock. Count
zero retains ordering metadata but produces no chip. Duplicate and older
observations cannot roll back a newer value. There is no need to retain every
other actor's presence because App presents only the authenticated user's state.

Personalized history sets a baseline for all emojis, including those absent from
the summary. Each count/presence newer than that baseline survives independently.
Live state can arrive before its message's history row. Deleted and locally
retired messages discard reactions and reject late state.

The existing history owner waits for `subscribed`, then refreshes the entire
retained creation range on each admission. Older-page reads use the same merge.
Reaction updates never advance the creation recovery cursor or unread progress.
Channel/session replacement and unmount invalidate old callbacks and operations.

## Implementation files

Paths below are relative to the App repository root.

| Files                                                                                                                       | Responsibility                                                          |
| --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `packages/shared/src/messages/channelReactions.ts`                                                                          | Palette, public reaction types, independent clocks and snapshot merging |
| `packages/shared/src/messages/channelReactionWire.ts`                                                                       | Runtime reaction summary/event validation                               |
| `packages/shared/src/messages/channelMessages.ts`, `channelMessageWire.ts`                                                  | Additive message/connection contract and shared message parsing         |
| `packages/shared/src/messages/gatewayChannelMessagesAdapter.ts`                                                             | Desired-state command, correlated ACK/error, event and timeout handling |
| `packages/shared/src/messages/useChannelReactions.ts`                                                                       | Nonoptimistic command, uncertainty and explicit retry owner             |
| `packages/shared/src/messages/useChannelMessageList.ts`, `useChannelMessages.ts`, `useChannelMessageActions.ts`             | List projection, admission/history integration and command exclusion    |
| `packages/shared/src/index.ts`                                                                                              | Shared public exports                                                   |
| `packages/shared/src/messages/channelReactions.test.ts`, `gatewayChannelReactions.test.ts`, `useChannelReactions.test.ts`   | Contract, ordering, transport and lifecycle regressions                 |
| `packages/shared/src/roles/roleReadCompatibility.test.ts`                                                                   | Permission-vocabulary read compatibility regressions                    |
| `README.md`, `docs/message-reactions.md`, `apps/web/docs/backend-integration.md`, `apps/mobile/docs/backend-integration.md` | Maintained interface and platform handoff                               |

## Confirmation, errors and retry

Only confirmed ACK/event/history state changes counts and own presence. One
pending command excludes sending, editing, deletion and another reaction. The
composer draft is retained. There is no automatic command replay.

ACKs and errors correlate by `request_id`; a different or retired request cannot
settle a pending reaction. Operation-local denial and validation/unavailability
errors produce safe reaction feedback without marking the chat forbidden.
Removal continues to use the provider's current-access policy, without requiring
an App-side `add_reactions` grant. A `delivery_unavailable` after ACK retires the
stream for recovery but cannot undo the persisted confirmation.

Timeout, disconnect or malformed acknowledgement leaves the desired state
uncertain. Reconnect and complete history recovery precede explicit retry.
If recovered own presence already matches the desired state, the operation is
resolved. Otherwise `retryReaction` repeats the captured desired state; contrary
intent and other mutations remain blocked until confirmation. Failed history
recovery keeps retry blocked. A missing target refreshes history; a confirmed
removal retires the operation. A custom-emoji removal answered with `not_found` is
settled silently as already absent and refreshes history (see
[custom emojis](custom-emojis.md)).

Role/member reads accept `add_reactions`, all thirteen grant names and
boolean `eligibility.add_reactions`; unknown and malformed grants remain invalid.
The role editor exposes `add_reactions` as an explicit grant on Web and Android.

## Verification and remaining platform work

From the App root with Node 22.22.3:

```sh
npm test --workspace=@discordia/shared -- src/messages src/roles/roleReadCompatibility.test.ts
npm run validate
node scripts/audit-npm-vulnerabilities.mjs
docker build -f apps/web/Dockerfile --build-arg VITE_API_BASE_URL=http://localhost:18006 -t discordia-web .
```

Web exposes reaction chips and a keyboard-navigable palette, including Escape
and focus restoration. Android offers reactions in the existing message Sheet,
uses native Back dismissal and exposes selected state to accessibility services.
Both use `channelReactionOptions` so existing non-palette reactions remain selectable.

Real Gateway two-user acceptance, grant loss followed by own
removal, reload/reconnect of old messages, a rebuilt Android APK and device
accessibility checks remain separate work. Automated exports are build evidence,
not device acceptance. Deploying the controls requires compatible Servers DIS-320
and Communications DIS-321 with its provider-owned migration applied.
