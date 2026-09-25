# Product Coverage - Web

Source: [coursework statement](../../../../../Enunciado.md). The statement defines 90 user stories: 32 mandatory and 58 optional. Every mandatory story requires UI and acceptance evidence in both Web and Mobile, plus the owning backend flow. The table tracks complete product delivery. Authentication screens and a simulated flow exist, but backend-integrated completion is still pending.

## Mandatory-story traceability

| Capability     | Mandatory stories                                                          | Planned Web surface                                 | Status  |
| -------------- | -------------------------------------------------------------------------- | --------------------------------------------------- | ------- |
| Users          | Registration; email/password login; password recovery                      | Gateway-backed registration/login; recovery mocked  | Pending |
| Profile        | Edit profile; own profile view                                             | Own profile UI with simulated data; editing pending | Pending |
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
displaying backend internals. Password recovery remains simulated separately.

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
second recipient remains unverified. History, pagination and reconnect catch-up
stay in DIS-138; Mobile stays in DIS-136.

## Own-profile UI

The authenticated `/profile` route is reachable from Home and returns there. It
shows the session display name, an initials avatar, and clearly identified sample
description and registration date. Missing images/descriptions/dates have visible
fallbacks. Loading failures offer retry; leaving the screen, ending the session,
or changing identity invalidates unfinished reads. Nothing is persisted.

`packages/shared/src/profile` owns presentation types, the read-only fixture and
the loading hook. These are not a public HTTP schema. Profile transport through
Gateway remains pending DIS-106 integration. The name currently available after
Web login is derived from the sign-in email; it is not yet the authoritative
Users profile name. Native presentation remains DIS-108.

The edit button is disabled and explained until DIS-110. Therefore the parent
story's direct editing criterion is not complete. Avatar upload awaits DIS-105;
activity status remains optional and deferred. DIS-107 stays open.

This branch depends on DIS-100. When the server shell is integrated, connect its
Profile navigation to the existing screen; keep the session lifecycle unchanged.

### Verification of this local UI delivery

- Web and shared lint, type checking and coverage suites pass: 16 Web tests and
  51 shared tests, including profile states, stale reads, logout and expiry.
- The Web production build passes. Chrome checks cover guarded entry, Home/Profile
  navigation, logout, heading/keyboard focus and no horizontal overflow at 320,
  375, 768 and 1440 px. Desktop and 320 px screenshots were visually reviewed
  against the profile mockup. Browser authentication responses were intercepted
  test fixtures, not a live Gateway integration test.
- Full `npm run validate` was attempted but stops on existing formatting in
  `packages/shared/src/auth/hooks.ts` and `hooks.test.ts`, unchanged here.
  Workspace lint/type checking also cannot pass for Mobile: the DIS-100 base
  contains its package scaffold but no Mobile source, tests or TypeScript config.
  Expo scaffold exports do not establish native compatibility of the new shared
  profile code. Recheck with the Mobile dependency present during integration;
  no Android screen or device acceptance is claimed by this delivery.
- Linear was rechecked on 2026-09-16: DIS-106 was In Progress. On 2026-09-17,
  DIS-107 was moved from Todo to In Progress with user authorization to reflect
  the local UI work, not completed integration. The delivery is recorded in local
  DIS-107 commits only; no remote branch or pull request was changed.
