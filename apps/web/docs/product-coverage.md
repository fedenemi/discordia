# Product Coverage - Web

Source: [coursework statement](../../../../../Enunciado.md). The statement defines 90 user stories: 32 mandatory and 58 optional. Every mandatory story requires UI and acceptance evidence in both Web and Mobile, plus the owning backend flow. The table tracks complete product delivery. Authentication screens and a simulated flow exist, but backend-integrated completion is still pending.

## Mandatory-story traceability

| Capability     | Mandatory stories                                                          | Planned Web surface                                 | Status  |
| -------------- | -------------------------------------------------------------------------- | --------------------------------------------------- | ------- |
| Users          | Registration; email/password login; password recovery                      | Gateway-backed registration, login, and recovery    | Pending |
| Profile        | Edit profile; own profile view                                             | Gateway-backed view/edit; manual acceptance pending | Pending |
| Servers        | Create; generate invitation; join by invitation; leave; transfer ownership | Server list, detail, forms, confirmations           | Pending |
| Channels       | Create; edit; delete; organize in categories                               | Server management                                   | Pending |
| Messaging      | Send channel message; history and reconnection                             | Mock channel conversation; live transport pending   | Pending |
| Voice          | Join; leave; mute own microphone; see participants                         | Voice room and controls                             | Pending |
| Roles          | Create; edit permissions; assign; default role                             | Server management                                   | Pending |
| Moderation     | Ban; revoke ban                                                            | Member actions                                      | Pending |
| Notifications  | View unread; mark read                                                     | Alerts                                              | Pending |
| Administration | Suspend/reactivate user; list servers; filtered user list                  | Administrative flows to be designed                 | Pending |

The eight mockup screens visually cover authentication, servers, channels, chat, voice, and profile. They do not alone cover validation, DMs, roles, moderation, notifications, or administration.

## Full statement inventory

Users: registration, login, recovery, federated login, PIN registration, 2FA. Profile: edit, own/public view, activity, custom status. Servers: create, invitation, join, configure, leave, delete, transfer ownership. Channels: create, edit, delete, categories, reorder. Messaging: channel message, DM, block, edit/delete, history, mentions, attachments, reactions, search. Voice: join/leave/mute/participants, private call, speaker indicator, local mute, screen share, video. Roles: create, permissions, assign, default, delete, reorder, channel overrides, members. Moderation: kick, ban, revoke, temporary mute, audit log, report, filter. Notifications: unread, mark read, mute, preferences, push, history. Administration: suspend/reactivate, server list/delete, user filters, suspend server, case file. Metrics: server/global activity, growth, CSV, incidents. Monetization: custom emoji, Premium, cancel, points, boost, benefits.

A story is done only when its frontend and owning backend flow jointly satisfy the statement criteria, relevant loading/empty/error states exist, and browser evidence or automated tests cover the flow. Theme and locale are verified when internationalization is included. Gateway integration requires an approved contract.

## Registration integration

The Web registration form calls `POST /api/v1/users` through the Gateway with
cookie refresh-token delivery. A successful response establishes the same Web
session lifecycle used by login and navigates to Home. The client retains form
values after failures and translates the stable `email_in_use`, `invalid_email`,
`weak_password`, `invalid_display_name`, and `invalid_request` outcomes without
displaying backend internals.

## Password recovery integration

The recovery form calls `POST /api/v1/users/password-recovery-requests` through
Gateway and always presents the same accepted message, so the UI does not disclose
whether an account exists. Rate limiting and temporary unavailability use bounded,
actionable feedback without exposing backend details.

Email links enter at `/password-recovery#reset_id=...&token=...`. Web reads both
values, immediately removes the fragment from browser navigation, and keeps the
proof only in memory. Reset calls `POST /api/v1/users/password-resets`, handles
invalid, expired, and previously used links as the same safe outcome, and offers a
fresh recovery request. Success returns to login because reset does not create a
session.

The same page offers an explicit Android app link carrying the proof in its fragment.
The Web reset form remains available when the native app is not installed. Physical
Android acceptance of that handoff is still pending.

## Channel-message UI

DIS-135 provides a Web text-channel route and accessible composer behind the
shared `ChannelMessagesAdapter`. This UI-facing contract carries persisted and
client message IDs, channel sequence and safe error meanings; it does not
implement the Communications wire envelopes or browser authentication. The
fixture lets tests exercise connection, sending, failure, retry and local
subscribers without calling a backend. The shared implementation validates the
2000-character Unicode boundary, retains a cryptographic client ID across
unchanged retries, scopes messages to the selected server and channel, and
orders and deduplicates acknowledgements and broadcasts by persisted ID,
channel sequence, and author-scoped client ID. Adapter errors use fixed safe
feedback, and connection failures keep the draft available for retry. The
fixture applies author/client-ID idempotency across destinations while keeping
message sequences and subscriber delivery scoped to each channel.

This is not E2E messaging evidence. DIS-134 has wired the multi-instance path
and DIS-150 supplies the real Servers access decision, so neither remains a
blocker. The production adapter is intentionally absent until Gateway and
Communications approve the browser-safe WebSocket credential transport in
DIS-199. Live send/receive through Gateway, Communications and MongoDB with a
second recipient remains unverified. DIS-138 muestra historial reciente, páginas
anteriores y recuperación tras reconectar con una fixture; la verificación real
en navegador sigue pendiente de DIS-199. La app móvil continúa en DIS-136.

## Own-profile UI

The authenticated `/profile` route is reachable from Home and returns there. It
calls `GET /api/v1/users/me/profile` through the Gateway with the current bearer
and maps the authoritative Users response into the existing presentation model.
Missing images/descriptions/dates have visible fallbacks. Loading failures offer
retry; leaving the screen, ending the session, or changing identity invalidates
unfinished reads.

`packages/shared/src/profile` owns the presentation types, loading hook, isolated
fixture, Gateway reader and multipart updater. The screen-facing model remains
separate from the HTTP schema. Users now consumes Gateway's trusted
`X-Discordia-User-Id`, so the former DIS-106 integration blocker is resolved.
Native presentation remains DIS-108.

DIS-110 enables editing the name, description and avatar through the approved
multipart `PATCH /api/v1/users/me/profile` contract. It validates the published
text, MIME and size limits before transport, retains edits after safe failures,
blocks duplicate saves and renders the authoritative response immediately. The
updated display name also replaces the persisted Web presentation identity.
Activity status remains optional and deferred.

### Verification

- Tests cover the Gateway URL, bearer header, contract mapping, missing session,
  unauthorized, malformed, backend and network outcomes, plus the existing screen
  loading, retry and stale-response behavior.
- Local live acceptance on 2026-09-22 covered registration, authenticated
  navigation and the Web -> Gateway -> Users profile read. The rendered name and
  membership date came from the authoritative Users implementation.
- Automated DIS-110 coverage includes partial multipart requests, name,
  description and avatar validation, duplicate-submit protection, safe failures
  and immediate rendering. Browser acceptance of editing is intentionally left
  pending for the user's later manual review.
