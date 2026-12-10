# Custom server emojis

Servers owns each server's custom emoji catalog (capacity 50) and the
`manage_emojis` role grant; Communications owns message content and reactions.
Clients call Gateway only. App adds no dependency, environment variable or
migration.

## Gateway contract consumed

| Request                                         | Result                                                                                                   |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/servers/{id}/emojis`               | `{ server_id, capacity, can_manage, emojis: [{ id, name, image_url, created_at }] }`, any current member |
| `POST /api/v1/servers/{id}/emojis` (multipart)  | exactly `name` (`^[A-Za-z0-9_]{2,32}$`) and `image` (PNG, WebP or GIF, ≤ 5 MiB) → `201` emoji            |
| `DELETE /api/v1/servers/{id}/emojis/{emoji_id}` | `204`; history and stored reactions are unchanged                                                        |

`can_manage` is true for the owner, `administrator` and `manage_emojis`; it only
hides controls. Servers rechecks authority, capacity and name uniqueness.

## Shared surface

- `servers/customEmojis.ts`: `CustomEmoji`, `CustomEmojiCatalog`, runtime parsers,
  `validateCustomEmojiName`, `validateCustomEmojiImage`, `validateCustomEmojiUpload`
  (permission, capacity, name, unique name, file) and `CustomEmojiError`, whose
  codes map every documented `detail` to Spanish feedback (`capacity`,
  `duplicate`, `format`, `too_large`, `invalid_image`, `name`, `denied`,
  `upload`, `upload_unavailable`, `missing`, `uncertain`, ...).
- `servers/gatewayCustomEmojisAdapter.ts`: `ServersAdapter.customEmojis`, composed by
  `createGatewayServersAdapter`. One attempt per call, `no-store`, 15-second
  deadline. A dispatched upload/delete without a definite refusal is `uncertain`
  and is never replayed. Web encodes the file as a Blob; Android passes
  `customEmojiMultipart` (Expo `File`), like server settings images.
- `servers/useCustomEmojis.ts`: `useCustomEmojis(serverId, adapter, active)` loads the
  catalog and exposes `catalog`, `loading`, `error`, `pending`, `canManage`,
  `validateUpload`, `upload`, `remove`, `refresh`, `mutationError`,
  `clearMutationError` and `acknowledged`. Local validation runs before dispatch
  (CA2). Every acknowledged or uncertain mutation re-reads the catalog. The hook
  reads when it becomes active and again on the `server.emojis.changed` live
  event; server or login changes retire late results and there is no polling.
- `messages/customEmojiTokens.ts`: a message token is `<:name:uuid>`.
  `customEmojiSegments(text, lookup)` returns an image segment only when the id is
  in the current catalog and `:name:` otherwise (deleted or foreign emojis), so
  history is never rewritten. `insertCustomEmojiToken` inserts at the selection.
  The `<:` prefix cannot overlap mention tokens; platforms apply it to the text
  segments of `messageMentionSegments`.
- Reactions: `ReactionEmoji = UnicodeReaction | CustomReaction`. Commands send
  `{ kind: 'custom', id }`; results carry `name`. `reactionKey` is the identity
  (`custom:<id>`), `reactionLabel` the text fallback, and
  `channelReactionOptions(reactions, catalog)` adds the server catalog to the
  palette and keeps existing (even deleted) reactions selectable so own reactions
  can be removed. Communications rejects new reactions for deleted/foreign emojis
  with the existing operation-local error.
  Removing a custom reaction that no longer has any membership returns the
  error code `not_found` (no name exists for a zero-count ACK). For a custom
  removal only, `useChannelReactions` treats that as already absent: it settles
  the operation without feedback and re-reads history for the authoritative
  chip. Unicode `not_found` keeps the existing error and recovery.

## Platform handoff

Checked against source on 2026-12-04. Paths are relative to `apps/web/src` and
`apps/mobile/src`.

| Behavior       | Web                                                                                                            | Android                                                                                                              |
| -------------- | -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Management     | server administration → Emojis: `EmojisSection` in `features/admin/sections/general/Catalogs.tsx`              | server administration → Emojis: `EmojisSection` in `features/admin/ContentSections.tsx`                              |
| File choice    | `EmojiUpload`: a file `Field` that accepts PNG, WebP and GIF                                                   | `UploadEmoji`: `pickImage` (`platform/adminFiles.ts`, Expo image picker); the Shared validator reports the error     |
| Delete         | `EmojiTile`: trash button, then inline **Borrar** / **Cancelar**                                               | `EmojiRow`: **Eliminar** sends the deletion at once, with no confirmation step                                       |
| Message tokens | `EmojiText` in `features/messages/MessageParts.tsx`: inline `<img>` whose `alt` and `title` are the token text | `EmojiText` / `EmojiImage` in `features/messages/MessageContent.tsx`: `Image`, or the token text if loading fails    |
| Composer       | `EmojiPicker` popup in `features/messages/Composer.tsx`, toggled by the **Emojis del servidor** button         | `EmojiTray` strip in `features/messages/Composer.tsx`, toggled by the **Emojis del servidor** tool                   |
| Reactions      | chips: `Reactions` / `ReactionGlyph` in `MessageParts.tsx`; message menu: first eight `channelReactionOptions` | chips: `ReactionChip` in `features/messages/MessageList.tsx`; message sheet: `QuickReactions` in `MessageSheets.tsx` |

Every member sees the catalog and how many of its `capacity` slots are used.
Upload and delete controls appear only when `can_manage` is true (CA4); Web
shows a no-permission hint in place of the upload form. The conversation reads
the catalog when it mounts (on Android, while the app is in the foreground) and
again on `server.emojis.changed`; opening a picker does not start a read. Direct
messages have no server catalog and keep showing the raw token text.

The Web message menu takes the first eight entries of `channelReactionOptions`,
and that list starts with the twelve common Unicode reactions. The Web client
therefore has no control that adds a new custom-emoji reaction; a custom reaction
already on a message can be toggled from its chip. Android lists every option,
including the server catalog.

## Verification

Unit tests: `packages/shared/src/servers/customEmojis.test.tsx`,
`packages/shared/src/messages/customEmojiTokens.test.ts`,
`packages/shared/src/messages/customReactions.test.ts` and the permission
compatibility test. Runtime acceptance against Servers/Communications (upload,
duplicate, capacity, oversized file, delete with historical fallback, custom
reaction add/remove after deletion) and installed-Android image picking of GIF
and WebP files remain pending.
