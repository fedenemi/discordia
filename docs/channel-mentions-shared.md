# Shared channel mentions integration

Shared provides the types, options reader, composer state, mention-segment
renderer, and notification high-water state for channel message mentions (DIS-369).
Both Web and Android consume this surface without duplicating business logic,
permission rules, or token parsing.

## Architecture and service boundaries

1. **Discovery (Servers)**: Web and Android query mention options through Gateway
   at `GET /api/v1/servers/{server_id}/channels/{channel_id}/mention-options`.
   - `kind=user`: Returns channel-visible members as `{ kind: 'user', target_id }`.
     Names are enriched client-side using App's existing profile reader.
   - `kind=role`: Returns roles as `{ kind: 'role', target_id, name }`. Offered
     only when the user has `mention_everyone` authority or owner/administrator bypass.
   - `can_mention_everyone`: Boolean hint indicating if `@everyone` and roles may be used.
   - Gateway enforces `no-store`, trusted headers, and session boundaries.
2. **Authoring and Delivery (Communications)**: When a message is sent or edited,
   Communications calls Servers' internal channel mention decisions endpoint.
   Communications stores only approved mention targets and publishes the message event.
   If Servers is unreachable during verification, Communications returns
   `mentions_unavailable`, which the client handles as a correlated rejection, keeping
   the draft and connection alive for an explicit user retry.
3. **Unread and Alerts (Notifications)**: Snapshots include `mention_state` when
   requested with `include_mentions=true`. Pending mentions are tracked as sequence
   high-waters per channel, rather than client-side counters. Muting suppresses
   transient notifications while preserving the pending mention indicators.

## Public exports

Exported from `@discordia/shared`:

### Mention grammar and segments (`src/messages/mentions.ts`)

- `MentionTarget`: Discriminated union of user (`kind: 'user', targetId: string`),
  role (`kind: 'role', targetId: string`), and everyone (`kind: 'everyone'`).
- `MentionSegment`: Discriminated union of text (`kind: 'text', text: string`) and
  mention (`kind: 'mention', text: string, target: MentionTarget`).
- `mentionKey(target: MentionTarget)`: Stable dictionary key (`'everyone'` or `${kind}:${targetId}`).
- `mentionToken(target: MentionTarget)`: Wire serialization (`<@UUID>`, `<@&UUID>`, or `@everyone`).
- `mentionOccurrences(content: string)`: Matches raw mention occurrences using Unicode
  word boundaries (avoiding email address false positives).
- `detectMentionTrigger(text, cursor)`: Detects active `@` trigger pattern at cursor position.
- `parseMessageMentions(value: unknown)`: Validates wire-received mentions array,
  normalizing legacy messages without mentions to `[]`.
- `messageMentionSegments(message, names?)`: Splits message content into text and
  highlighted mention segments, formatting **only** targets approved by Communications
  and falling back to UUID labels when names are not resolved.

### Draft and composer (`src/messages/mentionComposer.ts`, `src/messages/useMentionComposer.ts`)

- `MentionDraft`: State container `{ text: string, cursor: number, references: readonly MentionReference[] }`.
- `emptyMentionDraft()`: Returns an empty initial draft.
- `replaceMentionText(draft, start, end, text)`: Replaces a range of text, adjusting
  subsequent references and demoting modified reference ranges to plain text.
- `updateMentionText(draft, text, cursor)`: Full-text input updater adapting platform text
  events to minimal contiguous replacements.
- `selectMention(draft, target, label, start?, end?)`: Replaces selection with formatted
  visible label (`@name` or `@everyone`) and records the intact reference.
- `serializeMentionDraft(draft)`: Serializes intact references to `<@UUID>`, `<@&UUID>`,
  and `@everyone` for transmission.
- `validateMentionContent(content)`: Validates message length (2,000 characters) and
  unique mention targets (up to 20 distinct targets).
- `useMentionComposer(destination)`: React hook maintaining draft per channel/session scope.

### Mention options reader (`src/messages/mentionOptions.ts`, `src/messages/gatewayMentionOptions.ts`, `src/messages/useMentionOptions.ts`)

- `createGatewayMentionOptionsReader(apiBaseUrl, fetcher?)`: Creates the Gateway-backed
  options reader with timeout, session abort fencing, and no-store caching.
- `useMentionOptions(serverId, channelId, kind, reader, profiles?, query?)`: React hook providing
  paginated option loading, name enrichment, client-side query filtering, retry, and
  automatic cleanup on channel or session change.

### Notification mentions state (`src/notifications/notificationMentions.ts`)

- `NotificationMentionState`: `{ membershipId: string, channelSequences: Record<string, string> }`.
- `parseNotificationMentionState(value, unreadChannelIds, alertState?)`: Validates and
  parses decimal sequence high-waters up to `2^63 - 1` without precision loss.
- `hasPendingChannelMention(snapshot, channelId)`: True if the channel has a pending mention.
- `hasPendingServerMention(snapshot)`: True if any channel in the server has a pending mention.
- `hasNewNotificationMention(previous, next)`: Compares two snapshots from the same
  membership incarnation to detect new mention high-waters, respecting mute configuration.

### Permissions (`src/roles/roles.ts`)

- `ROLE_PERMISSION_READ_VALUES`: Includes `mention_everyone`.
- `validateRolePermissions(input)`: Validates role permission payloads with `mention_everyone`.
- Channel role overrides explicitly exclude `mention_everyone` (server-level only).

## Web and Mobile UI integration (Part 2)

> **DIS-395 note.** This section describes the mention UI that DIS-395 replaced;
> the `MentionSelector.tsx` files no longer exist. The picker now lives in
> `apps/web/src/features/messages/Composer.tsx` and
> `apps/mobile/src/features/messages/Composer.tsx`.

### 1. Mention Selector (`MentionSelector.tsx`)

Both Web and Android present an accessible suggestions popup triggered when typing `@` in the message composer.

- **Web (`apps/web/src/features/messages/MentionSelector.tsx`)**:
  - Accessible combobox/listbox pattern: composer input dynamically reflects `role="combobox"`,
    `aria-autocomplete="list"`, `aria-expanded="true"`, `aria-haspopup="listbox"`, and
    `aria-controls="mention-options-list"`.
  - Arrow navigation (`ArrowDown`, `ArrowUp`), selection with `Enter`, and closure with `Escape`.
  - Tab controls to switch between Member and Role suggestions when `canMentionEveryone` is true.
  - Partial search notice: _"La búsqueda solo abarca las páginas cargadas."_ when `filterIsPartial` is true.
  - Error alert with retry button; selector failures never block normal text dispatch.
- **Android / Mobile (`apps/mobile/src/features/messages/MentionSelector.tsx`)**:
  - ScrollView presentation directly above keyboard safe area.
  - Hardware back interception via React Native `BackHandler`: first back press closes selector without exiting conversation.
  - Touch target accessibility with minimum 48px height, dynamic typography (`allowFontScaling`), and full TalkBack labels (`Mencionar Usuario Lucía 🚀`, `Mencionar Rol Engineers`, `Mencionar Todos everyone`).

### 2. Mention Rendering in Conversation

- Messages split content into segments via `messageMentionSegments(message, mentionNames)`.
- Approved mentions display distinct platform styles:
  - Web: `.mention-pill` / `.mention-pill--everyone` with primary accent backgrounds.
  - Mobile: `styles.mentionPill` / `styles.mentionEveryone` with rounded badges and accessible TalkBack roles.
- Plain text fallback: unapproved tokens (including `@everyone` without permission) remain standard inline text.
- Fallback identifiers: unresolved member targets display UUID without breaking conversation layout.

### 3. Pending Mentions Navigation & Alerts

- **Toasts**: ActionToast displays _"Te mencionaron"_ with a distinctive `@` icon and styling (`.action-toast--notification-mention` / `s.mentionCard`), clearly separated from common activity alerts.
- **Channel Entry**: Channel rows display an `@` badge (`.channel-mention-badge` / `UnreadBadge label="@"`) and accessible label _"Menciones pendientes"_.
- **Server Rail**: Server icon displays a pinned `@` badge (`.rail-mention-badge` / `ServerRailBadge hasMention`) with accessible label _"Menciones pendientes"_.
- **Authoritative clearing**: Read state advances with viewed progress up to sequence high-water; badges are not cleared optimistically upon simply clicking/opening the channel.

### 4. Role Permissions Editor

- Added `mention_everyone` to `RolePermissionCatalog` on both platforms.
- Label: _"Mencionar roles y a todos"_
- Description: _"Habilita menciones a roles y @everyone."_
- Excluded from channel-level permission overrides (server-level grant only).

## Reusable test fixtures

`packages/shared/src/messages/mentions.testFixtures.ts` exports ready-to-use fixtures:

- `mentionUserId`, `mentionRoleId`: Predefined UUID identifiers.
- `mentionUser`, `mentionRole`: Canonical `MentionTarget` objects.
- `mentionNames`: Pre-populated `Map` resolving `mentionUserId` to `'Lucía 🚀'`.
- `mentionUserPage`, `mentionRolePage`: Pre-built `MentionOptionPage` responses.
- `mentionDraftFixture`: Pre-built `MentionDraft` with intact references.
- `mentionMessageFixture`: Canonical `ChannelMessage` containing approved mentions.

## Validation and verification results

All suites pass cleanly with zero warnings or errors:

- **Format**: `npm run format:check` (Prettier code style across 100% of matched files).
- **Lint**: `npm run lint` (ESLint on mobile and Oxlint on web & shared pass cleanly).
- **Typecheck**: `npm run typecheck` (TypeScript checks pass with 0 errors across `@discordia/shared`, `discordia-web`, and `discordia-mobile`).
- **Unit and component tests**:
  - `@discordia/shared`: 127 test files, 2,137 tests passing with full coverage.
  - `discordia-web`: 75 test files, 580 tests passing with coverage.
  - `discordia-mobile`: 77 test files, 533 tests passing.
- **Builds**: `npm run build` succeeds (Web Vite build, Mobile Android export, and Mobile iOS export).
