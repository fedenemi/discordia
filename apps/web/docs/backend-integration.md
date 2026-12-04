# Web backend integration

The browser talks only to the Gateway. Its origin comes from
`VITE_API_BASE_URL`; a missing value fails at startup in `platform/session.ts`.
All request shapes, parsing and error text live in the shared adapters; this app
chooses the delivery mode, supplies browser-only pieces and injects the result.

## Session

| Step     | Where                                               | Behaviour                                                                                                                                                       |
| -------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Login    | `createGatewayLogin(apiBaseUrl, 'cookie')`          | The refresh token is an HttpOnly cookie the page cannot read; the access token exists only in memory. A 2FA challenge never activates a session.                |
| Register | `createGatewayRegistration(…, 'cookie')`            | A Gateway `504` is treated by the shared client as uncertain and followed by one recovery login.                                                                |
| Restore  | `createProfileAwareRestore` (`platform/restore.ts`) | Refresh with the cookie, then read the profile for the display name. The profile read is best-effort: if it fails the session stays valid with a neutral label. |
| Refresh  | `createSessionRefresh` from shared                  | Scheduled one minute before the access token expires, single-flight. A rejected credential clears the session; any other failure backs off and retries.         |
| Logout   | `logOut()`                                          | Revokes best-effort, then always clears the local session.                                                                                                      |

Feature calls go through `createSessionFetch`, which `platform/session.ts`
passes to `createGatewayWorkspaceServices`: a Gateway `401 invalid_session`
renews once through the same single-flight refresh and repeats the request. A
rejected credential ends the login with `expireActiveSession`, so `App` shows
the expiry notice on the sign-in screen and `Workspace` returns the same user to
the text channel they had open (`takeSessionResume`). Nothing about it is
written to browser storage. See
[the decision](../../../docs/adr/0030-session-expiry-during-use.md).

Restoration rejects both when there is no saved login and when the server
cannot be reached, and the two cannot be told apart from the page (the cookie is
unreadable), so either one shows the sign-in screen.

Cookie refresh only works when the page origin is one the Users service trusts
and is same-site with the Gateway. Opening the app on `localhost` while the
Gateway is on `127.0.0.1` makes the browser withhold the cookie.

After a reload the profile endpoint supplies the display name but not the email,
so the dock shows the name only.

## Sockets

Every live feature opens its own `/ws` connection through its shared adapter;
there is no multiplexing. A browser cannot set headers on a WebSocket, so the
token travels as a subprotocol next to the fixed protocol name:

```ts
new WebSocket(url, ['discordia.auth.v1', `discordia.jwt.${token}`]);
```

The session socket (`createLiveGateway`, mounted by `SignedIn` through
`LiveGatewayProvider`) carries the events that tell features to patch or re-read
what they show; while it reconnects the page shows "Reconectando…". A hidden tab
keeps every connection open, so showing it again reads nothing, and no list
offers a refresh control: a retry appears only after a failed read.

Connections in use: unread feed, server navigation watch, server settings watch,
one per open text channel, direct messages, presence, voice presence watch, the
joined voice room, and private calls. Each adapter reads the access token from
the shared session store when it connects, so a token refresh needs no rewiring.

## Services

`platform/services.ts` builds the adapters:

- Always: servers (with navigation and settings live adapters), unread, unread
  live, invitation redemption, channel messages, attachments, message search,
  mention options, profile names, moderation.
- `social`: direct messages, presence, blocks, public profiles, own profile
  reader/updater, notification history, two-factor, voice room options, voice
  presence, private-call options.
- `admin`: roles, channel role overrides, ownership transfers, invitations.
  Settings, forbidden words, custom emojis, metrics and deletion hang off the
  servers adapter.

## Attachments

Attachment bytes are served only to an authenticated request, so an `<img src>`
pointing at the Gateway would fail. `features/messages/MessageParts.tsx`
downloads through the shared adapter with the Bearer token and shows an object
URL, revoked on unmount. Images load immediately; PDFs load when clicked.
Uploads are prepared in `features/messages/timeline.ts` (`prepareFiles`): type,
count and size are checked before any byte is sent, and a SHA-256 digest is
computed for the reservation.

## Voice and calls

`platform/webrtc.ts` supplies the two factories the shared sessions need:

- `createVoiceRoomMedia` — microphone capture plus a peer factory for the room
  mesh. The promise rejects when capture is refused, and the shared session then
  joins as a listener.
- `createCallAudio` — one peer for a private call.

Both also carry camera and screen video: each peer connection is registered
with the shared owner (`VoiceRoomVideo.addPeer`, or the call's
`PrivateCallVideo`) and `wireVideoState` forwards its state channel.

Both use public STUN (`stun:stun.l.google.com:19302`) unless the build sets
`VITE_ICE_SERVERS`, which is how a TURN relay is added; without one, peers
behind strict NATs may not connect. Speaking levels are read
from a Web Audio analyser and exposed through `readVoiceLevel`; without Web Audio
the room still works and only the ring is lost.

The join command omits `deafened` when it is false, so a Communications build
that predates deafening still accepts it.

## Google sign-in

`platform/googleProof.ts` loads Google Identity Services on demand and shows
Google's own button in a small dialog for one attempt, because the server nonce
is only known after the challenge request. Only the ID token leaves the module.
`VITE_GOOGLE_CLIENT_ID` empty hides the action.

## Push

Web does not use push. It is an Android-only capability: the browser registers
no service worker, never asks for notification permission, does not call the
Notifications push routes and has no push switch in account settings. A user
manages push from the Android app; on Web, mentions and direct messages are
visible only through the in-app indicators and the notification centre.

## Failure handling to rely on

- A `503` from an optional feature (2FA) surfaces as an "unavailable, retry"
  message in that section.
- Version conflicts and uncertain outcomes are owned by the shared hooks. The UI
  never resends a command whose result is unknown; it offers a read
  ("Comprobar") instead.
- Lists and editors are cleared by the shared owners when access is lost; the
  server workspace shows "access lost / deleted / suspended" from the navigation
  watch.
