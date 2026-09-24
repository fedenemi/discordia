# Product Coverage - Mobile

Source: [coursework statement](../../../../../Enunciado.md). The statement defines 90 user stories: 32 mandatory and 58 optional. Every mandatory story requires UI and acceptance evidence in both Mobile and Web, plus the owning backend flow. The table tracks complete product delivery. Mobile registration, login, recovery and the session lifecycle are connected to the Gateway; physical recovery-link acceptance remains pending.

## Mandatory-story traceability

| Capability     | Mandatory stories                                                          | Planned Mobile surface                              | Status  |
| -------------- | -------------------------------------------------------------------------- | --------------------------------------------------- | ------- |
| Users          | Registration; email/password login; password recovery                      | Gateway-backed authentication forms                 | Pending |
| Profile        | Edit profile; own profile view                                             | Gateway-backed view/edit; manual acceptance pending | Pending |
| Servers        | Create; generate invitation; join by invitation; leave; transfer ownership | Server list, detail, forms, confirmations           | Pending |
| Channels       | Create; edit; delete; organize in categories                               | Server management                                   | Pending |
| Messaging      | Send channel message; history and reconnection                             | Chat and composer                                   | Pending |
| Voice          | Join; leave; mute own microphone; see participants                         | Voice room and controls                             | Pending |
| Roles          | Create; edit permissions; assign; default role                             | Server management                                   | Pending |
| Moderation     | Ban; revoke ban                                                            | Member actions                                      | Pending |
| Notifications  | View unread; mark read                                                     | Alerts                                              | Pending |
| Administration | Suspend/reactivate user; list servers; filtered user list                  | Administrative flows to be designed                 | Pending |

The eight mockup screens visually cover authentication, servers, channels, chat, voice, and profile. They do not alone cover validation, DMs, roles, moderation, notifications, or administration.

## Full statement inventory

Users: registration, login, recovery, federated login, PIN registration, 2FA. Profile: edit, own/public view, activity, custom status. Servers: create, invitation, join, configure, leave, delete, transfer ownership. Channels: create, edit, delete, categories, reorder. Messaging: channel message, DM, block, edit/delete, history, mentions, attachments, reactions, search. Voice: join/leave/mute/participants, private call, speaker indicator, local mute, screen share, video. Roles: create, permissions, assign, default, delete, reorder, channel overrides, members. Moderation: kick, ban, revoke, temporary mute, audit log, report, filter. Notifications: unread, mark read, mute, preferences, push, history. Administration: suspend/reactivate, server list/delete, user filters, suspend server, case file. Metrics: server/global activity, growth, CSV, incidents. Monetization: custom emoji, Premium, cancel, points, boost, benefits.

A story is done only when its frontend and owning backend flow jointly satisfy the statement criteria, relevant loading/empty/error states exist, and Android evidence or automated tests cover the flow. Theme and locale are verified when internationalization is included. Gateway integration requires an approved contract.

## Channel-message UI

DIS-136 provides a Mobile text-channel route and composer behind the shared
`ChannelMessagesAdapter`. Text channels open from server detail; voice channels
remain non-interactive. The screen presents connection, empty, validation,
sending and safe failure states and keeps the draft after a failed send.

The default adapter is a local fixture shared with the Web behavior. This does
not prove Mobile → Gateway → Communications → MongoDB delivery or
cross-client broadcast. Production transport and physical-device acceptance
remain pending an approved native WebSocket credential handshake. DIS-134
routing and DIS-150 access decisions are complete.

DIS-139 reuses the shared opaque history cursor and last-sequence catch-up. The
Mobile screen loads the recent page, offers accessible older-page loading,
keeps chronological order and announces messages recovered after a brief
disconnect. This remains fixture-backed and does not define a production cursor
or prove native realtime behavior. Physical-device acceptance stays pending.

## Password recovery integration

The recovery form calls `POST /api/v1/users/password-recovery-requests` through
Gateway and keeps the accepted result generic. Stable rate-limit, temporary
unavailability, and network outcomes retain the entered email and allow a retry.

Mobile handles `discordia://reset-password#reset_id=...&token=...`, copies the
proof to memory, and replaces the visible route without the fragment. It calls
`POST /api/v1/users/password-resets`, treats expired, used, revoked, and malformed
links as one safe outcome, and offers a fresh request. Success returns to login;
it never creates a session. Automated adapter, parser, hook, and component evidence
is present. Physical-device link acceptance remains pending because the delivery
environment must target the native scheme.

## Own-profile Mobile UI

DIS-108 adds an authenticated `/profile` route reachable from Home. It uses the
shared `ProfileReader` and `useOwnProfile` lifecycle, presents loading and
retryable error states, and renders name, avatar, description and registration
date with explicit fallbacks. Production uses the shared Gateway reader; the
fixture remains only for isolated presentation work and tests.

DIS-111 enables name, description and avatar editing through the approved
multipart Gateway contract. It requests photo-library permission only when the
user chooses an image, validates the published limits, preserves failed edits,
blocks duplicate saves and renders the authoritative response immediately. The
updated name is also retained with the native session identity.

DIS-106 is complete and no longer blocks profile reads or writes. Automated
tests and Expo exports cover source and bundle compatibility. Manual Mobile →
Gateway → Users acceptance on a physical Android device remains intentionally
pending for later user review.
