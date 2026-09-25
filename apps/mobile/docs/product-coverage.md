# Product Coverage - Mobile

Source: [coursework statement](../../../../../Enunciado.md). The statement defines 90 user stories: 32 mandatory and 58 optional. Every mandatory story requires UI and acceptance evidence in both Mobile and Web, plus the owning backend flow. The table tracks complete product delivery. Mobile registration, login and the session lifecycle are connected to the Gateway; recovery remains simulated, so complete authentication delivery is still pending.

## Mandatory-story traceability

| Capability     | Mandatory stories                                                          | Planned Mobile surface                    | Status  |
| -------------- | -------------------------------------------------------------------------- | ----------------------------------------- | ------- |
| Users          | Registration; email/password login; password recovery                      | Authentication forms                      | Pending |
| Profile        | Edit profile; own profile view                                             | Profile and settings                      | Pending |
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

## Channel-message UI

DIS-136 provides a Mobile text-channel route and composer behind the shared
`ChannelMessagesAdapter`. Text channels open from server detail; voice channels
remain non-interactive. Mobile defaults to the native bearer-authenticated
Gateway `/ws` adapter; fixture injection remains available for tests. Shared
code owns validation, sequence ordering, and acknowledgement/broadcast
deduplication. The screen presents connection, empty, validation, sending,
permission, and safe failure states, retains failed drafts, and disables
composition after a forbidden result. Retrying an unchanged uncertain send
reuses its `client_message_id`.

The connected event establishes socket readiness; Communications sends no
successful subscription acknowledgement and remains authoritative for channel
access. History, pagination, and reconnect catch-up remain in DIS-139.

**Evidence recorded 2026-09-25:** focused shared message tests passed (10 tests)
and focused Mobile adapter/screen tests passed (9 tests); shared and Mobile
typechecks passed. `npm run validate` exited 0: Shared 163 tests, Web 47,
Mobile 24, formatting, lint, typechecks, Web build, and Android/iOS Expo exports
passed. Expo exports prove bundling only. Physical Android delivery through
Gateway to Communications and receipt by a second connected client has not been
verified on 2026-09-25: `docker info --format '{{.ServerVersion}}'` exited 1 because the
Docker API pipe was unavailable, and `adb devices -l` exited 0 with no attached
devices. Empty, oversized, forbidden, and failed-send runtime cases therefore
remain pending; automated tests do not satisfy this gate.
