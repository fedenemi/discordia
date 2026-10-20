# Server message search

See the [local verification record](message-search-verification.md) for tested
source inputs, results and remaining device acceptance.

Web and Android consume Communications' [server search v1](../../discordia-communications/docs/message-search.md)
through the existing Gateway `/api/v1/messages/servers/{server_id}/search` route.
Shared owns criteria validation, the minimal response parser, cancellation,
pagination, safe errors and logical-session isolation. Platform components own
the dialog/modal, navigation entries and accessibility presentation.

## Search and results

Open **Buscar mensajes** from server navigation or the text conversation header.
The conversation stays mounted, preserving its draft. Web uses a native modal
dialog styled as a side panel; Android uses a keyboard-aware full-screen modal.
Escape, native Back and explicit close retire the search. Android also retires
reads/results while backgrounded and requires a fresh search after foreground;
route blur closes its search modal.

Submit text, an author account UUID, or both. Text is trimmed and limited to
200 Unicode code points; empty text is omitted for author-only searches. Matching
is a literal case-insensitive, accent-sensitive substring, not regex or relevance
search. Combined criteria use AND. Criteria changes clear results and continuation
immediately; submission is explicit rather than a request per keystroke.

The author picker reuses `useRoleManagementMembers` and `useMemberRoleNames`.
**Servers restricts this roster endpoint to authorized management actors**; an
ordinary member can search messages without having roster access. A roster denial
is explanatory feedback and never disables text search or exact UUID entry.
Members with roster access can filter loaded names and load further roster pages;
this is not a global user directory or an exhaustive name search. Selection sends
the account `userId`, never the membership-incarnation UUID.

Every result also offers **Filtrar por autor**, using the represented account's
resolved name or UUID. This path works without roster privileges and for authors
who left the server. UUID entry remains available independently of roster/profile
failures. Switching between member selection and UUID entry clears the old author.

Results show complete plain-text content, author, channel, creation time and an
edited marker. Existing Users profile reads enrich only explicit represented IDs;
missing names or channel metadata fall back to UUIDs. Results do not expose edit,
delete or jump-to-history actions, and viewing search does not mark messages read.
The minimal search item intentionally has no delivery ID or deletion state and
must not enter the richer channel-history parser or live message list.

Pages contain up to 50 items, ordered by creation time and UUID descending.
The client forwards opaque cursors, preserves server order and merges duplicate
IDs. **Cargar más** continues the same normalized criteria; **Actualizar resultados**
starts at page one. There is no total count or cross-page snapshot. Edits,
deletions and authorization changes can affect later pages; search is not a live
message subscription. Existing navigation invalidations reset search when the
visible channel set changes, without adding polling.

## Errors and ownership

The current in-memory bearer is read for each request. A twenty-second deadline
covers headers and body, allowing the provider's fifteen-second operation budget.
External cancellation propagates to transport. Server, reader, visibility or
logical `(userId, sessionId)` changes mask old state during render and retire reads;
generation checks also reject adapters that ignore cancellation and queued React
updates superseded by newer filters. Same-login token renewal preserves state.

| Outcome                                    | Client behavior                                                                   |
| ------------------------------------------ | --------------------------------------------------------------------------------- |
| Empty 200                                  | Explicit no-matches feedback                                                      |
| 401                                        | Clear results; offer the existing session refresh owner, then explicit new search |
| 403                                        | Clear results/cursor; show access denied, never no matches                        |
| 422                                        | Clear results/cursor; correct criteria and restart at page one                    |
| Network, timeout, 503 or malformed success | Safe failure and manual retry                                                     |
| Transient continuation failure             | Keep preceding pages; retry the same cursor                                       |

Authorization belongs to Communications/Servers, not the roster, cached navigation
or client-side filters. A successful page is not an authorization lease. The client
does not display raw upstream bodies, persist search state, or log message contents,
tokens or criteria.

## Verification

Use Node 22.22.3 and the repository's npm version. From App:

```sh
npm run test --workspace=@discordia/shared -- src/messages/messageSearch.test.ts
npm run test --workspace=discordia-web -- src/features/messages/MessageSearch.test.tsx
npm run test --workspace=discordia-mobile -- src/features/messages/MessageSearch.test.tsx
VITE_API_BASE_URL=http://127.0.0.1:18006 EXPO_PUBLIC_API_BASE_URL=http://127.0.0.1:18006 npm run validate
bash scripts/assert-message-search-gateway.sh
```

The integration runner uses Communications' maintained isolated messaging Compose
fixtures with real Users, Servers, Gateway, MongoDB, RabbitMQ and two Communications
instances. It creates its own project, keys, accounts and messages using public
APIs; cleanup removes only that project's volumes and temporary files. It tests
the actual TypeScript reader, all filter modes, 50-item pagination, literal/accent
matching, former authors, server isolation, roster permissions, names, visibility
revocation and session absence. Its generated fixture has disposable login inputs
but no access/refresh tokens; never copy it into source or reports.

`DISCORDIA_SEARCH_KEEP_RUNTIME=1 bash scripts/assert-message-search-gateway.sh`
keeps this isolated project available for UI acceptance after the reader test.
The runner prints the private fixture path and loopback Gateway origin. Use Web
origin `http://127.0.0.1:18008`, already allowed by the test CORS/cookie configuration.
Stop the runner to clean up. The `DISCORDIA_SEARCH_*` variables are test-runner
inputs, not application or deployment settings.

Runtime acceptance must exercise Web and installed Android against this provider:
text/author/combined filters, empty results, retry, paging, former-author selection,
server/session replacement, denied access, keyboard/focus and TalkBack. Record the
actual build/device. Expo exports and host component tests do not prove native
installation, accessibility speech or physical-device delivery.

## Deployment impact

No new App environment variables, migrations, dependencies or Gateway routing.
Reuse `VITE_API_BASE_URL` and `EXPO_PUBLIC_API_BASE_URL` with the existing public
Gateway origin. Integrated delivery needs DIS-317-compatible Communications with
its existing `0004_message_search` migration and both instances ready; this App
issue does not add or apply a production migration. Provider rollout and recovery
remain in Communications' canonical contract.
