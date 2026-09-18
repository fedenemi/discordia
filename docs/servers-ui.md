# Server UI handoff

DIS-119 (Web) and DIS-120 (Android) deliver the presentation slice of DIS-23.
Screens list, create and open servers through `ServersAdapter` in the shared
package. The adapter is a screen-facing interface, not a public HTTP contract.
The mock keeps data only in the current application session, starts empty,
provides one `general` text channel and one `general` voice channel, and clears
data on logout or user change. Refreshing the application also clears it.

Web preserves the real Gateway login lifecycle. Android retains simulated
authentication. Server creation and navigation do not call the backend.
Initials are example icons; file picking, upload and file validation are pending
DIS-105 and are not evidence that the complete DIS-23 criteria are satisfied.
Chat and voice controls are not implemented in this slice.

DIS-122 extends the Web server detail with channel creation. An administrator
can choose text or voice, enter a channel name, submit once, and return to the
refreshed channel list. Empty, non-printable and over-100-character names are
rejected before the adapter call. The fixture normalizes names to lowercase and
rejects duplicates in the current uncategorized scope. It also exposes an
explicit `canCreateChannels` presentation decision so the route can explain a
denial instead of showing an active form.

## Integration boundary

Replace the shared mock adapter after agreeing the Gateway contracts. DIS-118
owns creation, owner access and default channels; DIS-149 owns accessible-server
navigation. The list here represents this session's created servers: an actual
membership-list API must be agreed before remote listing is connected.
Keep request IDs/idempotency and transport error mapping in that adapter;
screens must not invent endpoints or enforce domain authorization.
Name validation follows the current Servers schema (nonblank printable text,
at most 100 Unicode code points). The initial text and voice channels are named
`general` in the existing Servers implementation.

The channel-creation HTTP implementation in DIS-121 is still under review and
is not enabled by this UI branch. Servers remains authoritative for duplicate
and authorization checks. The real `canCreateChannels` decision depends on the
approved client-facing permission contract; DIS-150 currently owns the related
Servers access-decision work. Categories, channel topics and actual voice calls
remain outside DIS-122.

## Local review

The Web worktree uses `feature/DIS-119` based on `feature/DIS-100`.
The Mobile worktree uses `feature/DIS-120` based on `feature/DIS-101`.
The shared implementation belongs to DIS-119. DIS-120 includes those commits
through a dependency merge of `feature/DIS-119`, preserving its DIS-101 prerequisite.
Do not commit a second copy of the shared patch or cherry-pick the dependency.
Neither work branch is based on `dev`. Local commits do not authorize publishing
or imply that the remaining integrated acceptance criteria are complete.

A detached review worktree based on the current `dev` combines these local
patches to verify all authentication screens and both clients together. It is
not a publication branch and must not be merged or pushed.

Validate the combined review with `npm run validate`. Additionally inspect Web
at 320px and desktop widths and run the native flow on an Android device.
Bundle exports do not prove on-device behavior. Keep DIS-119/120 open until
the integration owner completes the remaining end-to-end acceptance evidence.

## Verification — 2026-09-16

- Combined review: `npm run validate` passed (format, lint, types, 76 tests,
  coverage, Web build and Android/iOS bundle exports).
- Shared server behavior includes name boundaries, error recovery, duplicate
  submissions and session cleanup, including creation pending during logout.
- Chrome: mock registration followed by empty list, creation, both channels,
  return to list; inspected desktop and 320px screenshots with no horizontal
  overflow or browser errors. This does not verify real Gateway integration.
- Native list reloads when its screen regains focus, including hardware-back
  navigation after creation. On-device behavior still needs confirmation:
  no Android emulator or physical device was connected.
- Linear was checked before implementation and again at delivery: DIS-119/120
  remain Todo; DIS-118/149 are Done; DIS-105 is In Progress. No issue was changed.

The DIS-100 base only contains the Mobile scaffold, so the complete workspace
check belongs to the combined review checkout until the feature dependencies
are integrated. Do not interpret a bundle export as a native runtime test.

## Mobile dependency verification — 2026-09-17

DIS-120 retains both DIS-101 and DIS-119 as ancestors. Shared server code is
inherited, not committed again. The Web real session lifecycle and Mobile mock
authentication are preserved. Both feature branches remain local; no push or PR
has been performed.

- `npm run validate` exited 1 at its formatting gate. The unchanged inherited
  `packages/shared/src/auth/hooks.ts` and `hooks.test.ts` fail Prettier; neither
  was modified as part of this server feature.
- `npm run lint && npm run typecheck && npm run test:coverage && npm run build`
  exited 0: 53 shared, 11 Web and 4 Mobile configuration tests passed, as did
  the Web build and Android/iOS bundle exports.
- These 68 tests cover the dependency-combined feature branch, which does not
  include the registration/recovery branches in the older 76-test dev review.
- Task-owned file formatting and `git diff --check` passed. Native runtime
  verification remains pending; exporting bundles does not replace it.
- Linear DIS-119/120 are In Progress, not Done or In Review. Their original
  acceptance criteria remain open. The repo-label discrepancy (local unified
  `discordia-app` versus Linear's retired app label) needs coordination; no
  repository labels were changed.
