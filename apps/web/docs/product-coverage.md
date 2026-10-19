# Product Coverage - Web

DIS-184 member-role management is implemented for Web with active Shared name,
panel, and server-navigation coverage. The focused suites, full repository
validation, dependency audit, and Web container build pass. Fresh corrected-source
Gateway acceptance passes 25 tests. Browser grant/removal, overlapping grants,
denial, keyboard containment/focus return, partial incarnation replacement,
two-Web-client refresh, and reload/restart persistence pass. Restart required
re-authentication and explicit read recovery. Details are recorded in the
[runtime acceptance](../../../docs/dis184-runtime-acceptance.md) and
[implementation handoff](../../../docs/dis184-test-handoff.md).

The corrective incarnation-replacement regressions pass in Shared and Web;
full validation now passes Shared 1,485, Web 242, and Mobile 259 tests. A partial
roster observation of a new membership for the same user retires the old target
without dropping unrelated omitted members. Live replacement was observed on a
nonterminal continuation page; retirement used scoped local fixture SQL and
rejoin used Gateway invitations. An end-user leave-screen flow remains pending.
Android↔Web explicit UI refresh now passes in both directions, with current-ID
mutations verified in Gateway logs. The final Web entry extraction also passes
live keyboard wrapping and Escape focus return after the page reload.
Corrected Android emulator checks include keyboard and hardware-touch TalkBack
within the limits recorded in runtime acceptance; physical-device and
human-listening checks remain pending.

Source: [coursework statement](../../../../../Enunciado.md). The statement defines 90 user stories: 32 mandatory and 58 optional. Every mandatory story requires UI and acceptance evidence in both Web and Mobile, plus the owning backend flow. The table tracks complete product delivery. Authentication screens and a simulated flow exist, but backend-integrated completion is still pending.

## Mandatory-story traceability

| Capability     | Mandatory stories                                                          | Planned Web surface                                                        | Status  |
| -------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ------- |
| Users          | Registration; email/password login; password recovery                      | Gateway-backed registration, login, and recovery                           | Pending |
| Profile        | Edit profile; own profile view                                             | Gateway-backed view/edit; manual acceptance pending                        | Pending |
| Servers        | Create; generate invitation; join by invitation; leave; transfer ownership | Server list, detail, forms, confirmations                                  | Pending |
| Channels       | Create; edit; delete; organize in categories                               | Server management                                                          | Pending |
| Messaging      | Send channel message; history and reconnection                             | Gateway channel conversation; local runtime verified                       | Pending |
| Voice          | Join; leave; mute own microphone; see participants                         | Voice room and controls                                                    | Pending |
| Roles          | Create; edit permissions; assign; default role                             | Catalog, member assignment, and default panels; permission editing pending | Pending |
| Moderation     | Ban; revoke ban                                                            | Member actions                                                             | Pending |
| Notifications  | View unread; mark read                                                     | Alerts                                                                     | Pending |
| Administration | Suspend/reactivate user; list servers; filtered user list                  | Administrative flows to be designed                                        | Pending |

The eight mockup screens visually cover authentication, servers, channels, chat, voice, and profile. They do not alone cover validation, DMs, roles, moderation, notifications, or administration.

## Full statement inventory

Users: registration, login, recovery, federated login, PIN registration, 2FA. Profile: edit, own/public view, activity, custom status. Servers: create, invitation, join, configure, leave, delete, transfer ownership. Channels: create, edit, delete, categories, reorder. Messaging: channel message, DM, block, edit/delete, history, mentions, attachments, reactions, search. Voice: join/leave/mute/participants, private call, speaker indicator, local mute, screen share, video. Roles: create, permissions, assign, default, delete, reorder, channel overrides, members. Moderation: kick, ban, revoke, temporary mute, audit log, report, filter. Notifications: unread, mark read, mute, preferences, push, history. Administration: suspend/reactivate, server list/delete, user filters, suspend server, case file. Metrics: server/global activity, growth, CSV, incidents. Monetization: custom emoji, Premium, cancel, points, boost, benefits.

A story is done only when its frontend and owning backend flow jointly satisfy the statement criteria, relevant loading/empty/error states exist, and browser evidence or automated tests cover the flow. Theme and locale are verified when internationalization is included. Gateway integration requires an approved contract.

## Ownership transfer (DIS-211)

Web now has the client surface for the transfer-ownership slice: it shows the
current owner membership, lets the current owner select a current roster member
and confirm a proposal, and lets only the pending recipient confirm acceptance
or rejection. It uses the established Gateway-to-Servers contract and preserves
membership-incarnation identity. This slice adds no external-user selection,
manual cancellation, transfer history, role administration, or client-side
authorization.

The broader Servers story remains **Pending**. Documentation records implemented
source behavior only: focused test execution, full validation, real-Gateway
acceptance, browser acceptance, and cross-platform runtime evidence remain for
Verification.
See the [ownership-transfer guide](../../../docs/ownership-transfers.md).

## Role creation and catalog UI (DIS-176)

Web server detail exposes role listing and creation through the shared Gateway
adapter. The Web panel and navigation test sources are
[RolesPanel.test.tsx](../src/features/servers/RolesPanel.test.tsx),
[ServersScreen.roles.test.tsx](../src/features/servers/ServersScreen.roles.test.tsx),
and [ServersScreen.test.tsx](../src/features/servers/ServersScreen.test.tsx).
The component suites passed in App validation. A Web browser walkthrough is
still required in Verification; no live Web-to-Gateway screen acceptance is
recorded here.

Acceptance must cover authorized creation and returned role metadata, refresh
and reload persistence, ordinary-member denial, more than 50 roles, equal names,
invalid input, and an interrupted create with explicit duplicate-risk
acknowledgement. Web should also display a role created from Android after an
explicit refresh. The role-story row above remains Pending: DIS-176 covers the
catalog and create flow, while member assignment, choosing defaults, deletion,
reordering, and combined browser acceptance remain outside those slices.
DIS-180 adds the permission editor described below. See the
[role UI guide](../../../docs/roles-ui.md) for evidence and the
[shared role guide](../../../docs/roles-shared.md) for the data contract.

## Permission editing (DIS-180)

The Web Roles panel edits a complete explicit permission set through the
existing versioned Gateway route and Shared's `useRolePermissionEditor`. The
editor retains drafts and recovery state when its dialog is collapsed; the
workspace retires state when the server, adapter, or logical login changes.
Dirty selection checks use the current catalog baseline. Conflicts and
uncertain writes require a later fresh catalog read and an explicit rebase.

The Web suite contains 52 permission-editor scenarios, including newer-baseline
switching, older acknowledgements, scope replacement, polite success feedback,
and refresh failure after an acknowledged save. It exercises real Shared hooks
through the existing `RolesPanel`; adapter responses are controlled. On
2026-10-10, App validation passed (1,264 Shared, 247 Web, and 267 Mobile tests;
format, lint, typecheck, coverage, Web and Android/iOS bundle builds). The
vulnerability audit and Web Docker build passed. The complete real-Gateway
catalog runner passed all 19 cases with test-only 650 ms request pacing.
Browser permission walkthrough and fresh capability reads for two assignees
passed on 2026-10-10; see the
[runtime evidence](../../../docs/roles-ui.md#dis-180-runtime-acceptance-2026-10-10).
This completes DIS-180 permission acceptance but does not complete the broader
Roles story or parent DIS-63.

## Default-role setting (DIS-188)

Web exposes an explicit default-role setting from server detail through the
production Shared Gateway adapter. The panel offers accessible selection among
loaded roles, confirms the current default only after a read, and offers refresh
and paging. A successful selection acknowledgement is distinct from the
refreshed current marker. Uncertain outcomes require read-only reconciliation;
the panel has no deletion action. The selected role applies to future joins
without reassigning existing members.

Automated panel and navigation coverage is present in the
[component tests](../src/features/servers/DefaultRolePanel.test.tsx) and
[navigation tests](../src/features/servers/DefaultRoleNavigation.test.tsx).
Previous browser runtime acceptance passed on the prior issue revision; fresh
verification of the combined DIS-176/DIS-188 source is pending. DIS-188 covers
only default-role selection; it does not complete the broader Roles story or
parent DIS-63.

## Named role-member view (DIS-196)

Web lets a person select a role by UUID and view its current assignments in
Servers order. Users display names label the rows; missing profiles keep the
assignment visible with **Nombre no disponible** and the account ID. Assignment
refresh and paging are distinct from name-only retry. Selection remains visible
across catalog paging, and terminal access loss clears the member view.

Automated coverage is in
[RolesPanel.members.test.tsx](../src/features/servers/RolesPanel.members.test.tsx)
and the [Shared named-member suite](../../../packages/shared/src/roles/useNamedRoleMembers.test.ts).
The [role UI guide](../../../docs/roles-ui.md#named-member-view) and
[Shared role guide](../../../docs/roles-shared.md#named-role-member-state) record
the behavior and public Gateway contracts. Web and Android evidence are tracked
separately from component tests and Gateway acceptance in the DIS-196 verification
record.

## Server creation with optional icon (DIS-265)

Web server creation offers an optional JPEG, PNG, or WebP file up to 5 MiB.
The form previews a selected file, supports replacement and removal, and releases
its object URL when no longer needed. A successful response supplies the stored
icon URL for server cards and detail; missing or failed images fall back to
initials. Iconless creation continues to use the existing JSON request.

Automated coverage is authored in apps/web/src/features/servers/ServersScreen.test.tsx
and the shared server adapter and hook suites. Verification 13 passed App
validation with Node 22.22.3/npm 11.19.0: Web 99 tests (88.56% coverage),
Shared 323 (89.57%), Mobile 90, format, lint, typecheck, Web build and Android/iOS
exports. The Web Docker build exited 0.

Verification 8 confirmed the hidden input is 1 px wide with zero min-height,
padding, and border; at 320 px the document scroll width is 320 px. Manual
Gateway-backed Web checks created a server with an icon and confirmed the
stored image after reload and new authentication. Iconless creation showed
initials; provider failure preserved the form and preview and created no partial
database rows. Verification 13 accepted AC1–AC4 on a rebuilt Android 16/API 36
release APK, including native safe-error feedback and unchanged database
snapshots. See [server acceptance evidence](../../../docs/servers-ui.md) for
APK identity and local-verification limits. The broader Servers story row above
stays pending.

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

The Web text-channel route uses a real Gateway adapter supplied by `main.tsx`.
The browser authenticates `/ws` with the approved fixed protocol and in-memory
JWT subprotocol. Shared code owns wire parsing, authorized history, subscription
readiness, ten-second timeouts, validation, sequence ordering and ack/broadcast
deduplication. Failed sends retain drafts and unchanged uncertain retries reuse
the client message ID. Channel changes, logout and unmount cancel the old socket.

Tests inject fixtures explicitly or exercise the real adapter against a controlled
WebSocket boundary. Such tests prove client behavior; complete delivery requires
browser checks through Gateway, Communications and MongoDB with another recipient,
reload, reconnect, denied access and connection failures. Android uses the same
shared message lifecycle with its native bearer handshake.

### Messaging verification

On 2026-09-28, two browser clients exchanged messages in both directions through
Gateway, real Servers channel decisions and two Communications instances. Messages
survived reload; after a Gateway restart, one browser recovered a missed bearer-client
message without duplicates while retaining its draft. The bearer probe also checked
empty/null/oversized content, denied subscription, repeated client-ID idempotency and
HTTP history. `npm run validate` passed: Shared 282, Web 83 and Mobile 64 tests, plus
coverage, lint, types, Web build and Android/iOS exports. Notifications was not started
in this disposable stack; its separate read-indicator warning did not prevent chat.
Physical Android messaging acceptance remains pending.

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

## Role deletion UI (DIS-192)

The Web role panel offers exact-name confirmation for non-default deletion and
uses the captured UUID/version through Shared's `useRoleDeletionPresentation` hook. Its
[deletion acceptance suite](../src/features/servers/RolesPanel.deletion.test.tsx)
passes 44 cases alongside the 27 existing catalog/create cases. The suite covers
cancellation, focus, pending controls, denial, conflicts, uncertainty, UUID
filtering and scope retirement. See the
[DIS-192 verification handoff](../../../docs/role-deletion-tests.md) for build
and the rebuilt browser recovery evidence, with real Gateway conflicts and
controlled failures identified separately.
