# Product Coverage - Mobile

Source: [coursework statement](../../../../../Enunciado.md). The statement defines 90 user stories: 32 mandatory and 58 optional. Every mandatory story requires UI and acceptance evidence in both Mobile and Web, plus the owning backend flow. The table tracks complete product delivery. Mobile registration, login and the session lifecycle are connected to the Gateway; recovery remains simulated, so complete authentication delivery is still pending.

## Mandatory-story traceability

| Capability     | Mandatory stories                                                          | Planned Mobile surface                    | Status  |
| -------------- | -------------------------------------------------------------------------- | ----------------------------------------- | ------- |
| Users          | Registration; email/password login; password recovery                      | Authentication forms                      | Pending |
| Profile        | Edit profile; own profile view                                             | Own-profile fixture; editing pending      | Pending |
| Servers        | Create; generate invitation; join by invitation; leave; transfer ownership | Server list, detail, forms, confirmations | Pending |
| Channels       | Create; edit; delete; organize in categories                               | Server management                         | Pending |
| Messaging      | Send channel message; history and reconnection                             | Chat and composer                         | Pending |
| Voice          | Join; leave; mute own microphone; see participants                         | Voice room and controls                   | Pending |
| Roles          | Create; edit permissions; assign; default role                             | Server management                         | Pending |
| Moderation     | Ban; revoke ban                                                            | Member actions                            | Pending |
| Notifications  | View unread; mark read                                                     | Alerts                                    | Pending |
| Administration | Suspend/reactivate user; list servers; filtered user list                  | Administrative flows to be designed       | Pending |

The eight mockup screens visually cover authentication, servers, channels, chat, voice, and profile. They do not alone cover validation, DMs, roles, moderation, notifications, or administration.

## Full statement inventory

Users: registration, login, recovery, federated login, PIN registration, 2FA. Profile: edit, own/public view, activity, custom status. Servers: create, invitation, join, configure, leave, delete, transfer ownership. Channels: create, edit, delete, categories, reorder. Messaging: channel message, DM, block, edit/delete, history, mentions, attachments, reactions, search. Voice: join/leave/mute/participants, private call, speaker indicator, local mute, screen share, video. Roles: create, permissions, assign, default, delete, reorder, channel overrides, members. Moderation: kick, ban, revoke, temporary mute, audit log, report, filter. Notifications: unread, mark read, mute, preferences, push, history. Administration: suspend/reactivate, server list/delete, user filters, suspend server, case file. Metrics: server/global activity, growth, CSV, incidents. Monetization: custom emoji, Premium, cancel, points, boost, benefits.

A story is done only when its frontend and owning backend flow jointly satisfy the statement criteria, relevant loading/empty/error states exist, and Android evidence or automated tests cover the flow. Theme and locale are verified when internationalization is included. Gateway integration requires an approved contract.

## Own-profile Mobile UI

DIS-108 adds an authenticated `/profile` route reachable from Home. It uses the
shared `ProfileReader` and `useOwnProfile` lifecycle, presents loading and
retryable error states, and renders name, avatar, description and registration
date with explicit fallbacks. The edit entry remains visible but disabled until
DIS-111. The current reader is a clearly identified fixture.

This delivery does not prove Mobile → Gateway → Users. Authoritative profile
data remains blocked by DIS-106, and physical-device acceptance must be run once
that contract is available. Type checking, tests and Expo export prove source
and bundle compatibility only; they do not replace Android device evidence.
