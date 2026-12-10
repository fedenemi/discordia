# Shared forbidden-word integration

Shared consumes Servers' [forbidden-word contract](../../discordia-servers/docs/forbidden-words.md)
and Communications' [channel filter errors](../../discordia-communications/README.md#filtrado-de-palabras-prohibidas-en-canales).
Clients call Gateway only. Servers authorizes list management for current owners
and administrators; `canManageServerSettings` offers the editor, independently
of member-ban permissions. Communications applies the policy to sends and edits,
including owners, before persistence. Direct messages are unaffected.

## Public integration surface

`ServersAdapter.forbiddenWords` is optional for existing fixtures. The production
`createGatewayServersAdapter` composes it with the existing Gateway URL,
authorization getter and fetch implementation. No platform setup is required.

- `read(serverId, signal?)` returns `{ serverId, words, version }`.
- `replace(serverId, { words, version }, signal?)` sends a complete PUT, including
  `forbidden_words_version`. An empty list clears the policy. Responses expose
  the server's canonical list; revisions remain decimal strings, including values
  beyond JavaScript's safe integer range.
- Requests use `no-store`, caller cancellation and a 15-second deadline through
  response-body parsing. Mutations are never automatically repeated.
- `ForbiddenWordsError.code` is `validation`, `denied`, `unavailable`, `conflict`,
  `temporary` (read/pre-dispatch failure), or `uncertain` (possibly committed PUT).
  Neither upstream response text nor payloads are exposed in feedback or logs.

Local validation bounds input to 500 entries and 128 Unicode code points per
entry, rejecting controls, phrases, punctuation and leading combining marks.
Servers owns case folding, normalized length (64), deduplication and ordering.
JavaScript lowercasing is deliberately not used as an approximation of Python
case folding: `Straße`, for example, is returned as `strasse`. Invalid normalized
length is reported as validation feedback after Servers' 422. Accents are significant.

## Editor handoff for Web and Android

Use `useForbiddenWords(serverId, serversAdapter, canManage, active)`. Pass the
current navigation capability and combine section visibility with platform
foreground/focus for `active`. The hook installs no browser/native listeners or
polling; the platform owns those lifecycle signals. Keep the hook mounted while
administration is hidden to retain drafts. Changing logical login or server
retires the prior owner; token renewal within that login preserves it.

The hook exposes `available`, `baseline`, `current`, `draft`, `dirty`, `loading`,
`pending`, `saveDisabled`, `requiresReview`, `uncertain`, `error`, `inputError` and
`acknowledged`. Present `error`/`inputError` beside the form. Observe changes to
`acknowledged` for a success toast; a GET never manufactures an acknowledgement.

```tsx
const filter = useForbiddenWords(
  server.id,
  servers,
  server.canManageServerSettings === true,
  active,
);
// Add/remove affect only the in-memory draft.
filter.addWord(input);
filter.removeWord(word);
await filter.save(); // The Save changes action; respect saveDisabled.
```

Initial reads load the baseline and draft. `addWord` trims/NFC-normalizes a valid
entry; exact duplicate entries produce input feedback. The backend resolves other
Unicode equivalences. A successful explicit save adopts its canonical response.
Pending mutations block editing and duplicate submissions. A denied or missing
resource withdraws the list and retires actions until capability or scope is renewed.

On conflict or uncertain dispatch, the hook keeps the draft, blocks ordinary
Save, and attempts a fresh read once. No mutation is replayed. Present `draft`
and `current.words` for comparison when `requiresReview` is true:

- `useCurrent()` explicitly discards the draft and adopts the latest read.
- `saveDraftOverCurrent()` is the user's explicit consent to replace that displayed
  current list with the draft, using its revision. It dispatches a PUT immediately.
- `refresh()` retries a failed read. Both comparison actions remain blocked until
  a fresh current list exists and reading has completed.

A second conflict requires another comparison. An equal recovery read is not
proof that our earlier PUT committed and creates no success toast. Reentry reads
again, adopts current state for clean drafts, and requires comparison when a dirty
draft's baseline is stale. There is no automatic merge or background save.

## Message refusal handling

The existing channel adapter recognizes `forbidden_word` and
`message_filter_unavailable`. It matches `channel_id` plus `client_message_id`
(send) or `message_id` (edit) against the pending operation. Missing, unrelated
or late filter errors do not settle another command or revoke channel admission.
The socket stays usable and the pending command rejects with a typed
`ChannelMessagesError`; `channelMessagesErrorMessage` supplies safe Spanish text.

Existing `useChannelMessages` and its edit owner retain the composer/edit draft,
leave confirmed history unchanged, and allow manual correction/retry. Correcting
send content creates another client message ID. Retrying unchanged content keeps
its stable ID. Filter rejection never enables automatic command replay. Existing
lost-ACK, delivery failure and uncertain edit recovery remain unchanged.

## Verification

Run from App with Node 22.22.3 and the documented npm version:

```sh
npm run validate
node scripts/audit-npm-vulnerabilities.mjs
bash scripts/assert-forbidden-words-gateway.sh
```

The explicit Gateway runner creates a disposable Compose project using the sibling
Infra, Servers and Communications checkouts and removes its own containers and
volumes on exit. It runs the actual Shared HTTP/WebSocket adapters against real
services: normalization, version conflict, member denial, invalid normalized
length, correlated send/edit rejection, unchanged history, empty-list recovery,
and a stopped/restarted Servers provider without reconnecting the client socket.
Its environment inputs are test-runner-only, not new application configuration.
Ordinary tests require no external databases or broker.

Web and Android expose the editor in Administration → Moderation for owners and
administrators. Each platform binds section visibility and foreground state to
the Shared owner, preserves drafts across section changes, and presents comparison
and explicit recovery after conflicts or uncertain writes. Existing conversation
views display the safe rejection feedback and retain their send and edit drafts.
Browser interaction and installed Android verification remain separate runtime
acceptance. No dependency, application environment variable or migration is added here. Providers require DIS-362 (Servers migration `0015_forbidden_words`)
and DIS-363 before integrated acceptance.

## Platform acceptance

On Web and an installed Android build, open Administration → Moderation as the
owner, add and remove words, save and reopen the server to verify persistence.
Repeat with an administrator and a member without the settings capability. Use a
second authorized session to create a conflicting update and review both lists
before explicitly choosing either version. Check a failed read and a dropped save
response, then recover without an automatic replay. Send and edit a channel
message containing a prohibited word: feedback must explain the refusal, retain
the draft, and allow correction without reconnecting. Repeat with the filter
unavailable and after clearing the list. Verify keyboard navigation, screen-reader
labels, large text, section switching and background/foreground transitions.
Record the browser, Android device/API, builds and compatible provider revisions.
