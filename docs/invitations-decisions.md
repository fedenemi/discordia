# Client invitations: decisions and guided walkthrough

> **Superseded UI (DIS-395).** This document describes the Web and Android
> interface that DIS-395 replaced. The components, files, control placement and
> validation records it names no longer exist. Shared behavior and backend
> contracts it cites still apply. For the current clients see the
> [Web](../apps/web/docs/architecture.md) and
> [Android](../apps/mobile/docs/architecture.md) documents.

This document explains the DIS-125 Web and DIS-126 Mobile implementations and the
existing authentication they use. The goal is to make the reasons inspectable in
current code. Servers remains the authority for the
[invitation contract and policy](../../discordia-servers/docs/adr/0001-server-invitations.md).

## Start with three different concepts

| Concept                        | Owner               | What it means                                                                                                                            |
| ------------------------------ | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Login session                  | Users               | A persisted relationship between an authenticated account and a login, with expiry and revocation.                                       |
| Database session / transaction | A backend operation | A connection/work unit used to read or change data; commit makes its changes durable. It does not authenticate the browser.              |
| Invitation                     | Servers             | A shareable bearer capability to attempt joining a particular community, subject to current validity and join policy. It is not a login. |

Someone can be logged in without permission to manage this server. Someone can
possess an invitation without being logged in. Revoking an invitation prevents
future use; it does not log its creator out or remove existing members.

## Existing authentication decisions this feature preserves

### Access token and refresh credential have different jobs

Users authenticates credentials and returns a short-lived signed access token.
The default lifetime is 15 minutes. The browser sends it as `Authorization: Bearer`
on protected Gateway requests. It stays in the shared in-memory session store.

The browser's refresh credential arrives in an HttpOnly, SameSite=Lax cookie,
scoped to `/api/v1/users/sessions`. JavaScript cannot read that cookie. Refresh and
logout use `credentials: include`; invitation requests use the access token.
Cookie mutations also require an allowed, exact browser origin. HTTPS deployments
require Secure cookies; local HTTP verification is an explicit development exception.

Mobile uses response-body refresh delivery and native secure storage instead. Sharing
TypeScript source does not synchronize different devices' login sessions.

This separates a frequently transmitted, short-lived credential from the credential
that can renew it. HttpOnly limits direct script access to the refresh secret; it
does not make malicious scripts harmless, because scripts can still initiate requests.

Read the rationale and alternatives in Users
[ADR 0001](../../discordia-users/docs/adr/0001-authentication-and-session-identity.md)
and [ADR 0002](../../discordia-users/docs/adr/0002-session-validation-refresh-and-revocation.md).

### Signed does not necessarily mean still valid

Gateway checks the JWT signature and immutable claims using a public key. Only Users
has the private signing key. Gateway then asks Users whether the account and login
session are currently active, unexpired, unrevoked, and at the expected security version.
It does this for every protected operation without caching a successful decision.

The benefit is that a request after committed logout cannot continue using an old
access token. The cost is a synchronous Users dependency for protected requests.
Gateway returns 401 for invalid sessions and 503 when validation is unavailable.
It strips client identity headers before forwarding verified identity to Servers.
Servers checks its trusted ingress and performs its own community authorization.

### Refresh changes credentials, not the identity of the login

Refresh replaces the stored hash of the opaque refresh credential under database
locks. It keeps the login session ID and its fixed expiry, which defaults to seven
days from creation. Refresh does not create an indefinitely sliding session.
Two simultaneous uses of the same refresh credential cannot both win. A lost winning
refresh response can require login again because the old credential is no longer usable.

Both clients schedule refresh one minute before access expiry. Web requires a successful
cookie refresh before trusting its stored presentation identity. Mobile stores its
refresh credential in native SecureStore and restores identity only after a successful
body-token refresh. Neither client persists the access token. Logout waits for remote
revocation before clearing the local authenticated state.

The invitation adapter reads the latest token for each operation, but identifies the
login by **user ID plus session ID**, not by the changing token string. A token refresh
therefore preserves the panel; logout or a new login discards its state and late results.

## Invitation decisions

### Authorization is a Servers decision

The default member role grants `create_invites`. Such a member may create links and
list/revoke their own. Current owners and members with `administrator` may manage all
invitations in the community. Global staff status is not community authority.

The client does not reconstruct these rules from cached roles or guess that only an
owner may invite. It displays the manageable rows returned by Servers. Missing resources,
inaccessible servers, and denied permission share a 404, so the message intentionally
says that invitations are unavailable or the caller lacks permission. It does not
claim which hidden fact caused the rejection.

The Web administration presentation uses the destination heading followed by
searchable, expandable invitation cards. Search filters loaded invitation
identifiers only; expanded details show expiry, uses and inline revocation.
A dashed plus opens the compact creation form at the end of the list. Dismissing
creation retains its draft, and the one-time link stays visible until explicitly
forgotten or revoked. Read recovery and uncertain creation expose a metadata
refresh; continuation remains explicit. Metadata still represents the last read,
and search neither includes nor persists the bearer link. The shared hooks keep
their existing authorization, validation and command semantics.

### Store a hash, reveal a link once

Servers generates 32 random bytes and stores only their SHA-256 hash. The creation
response contains the link after commit. Later list responses contain only metadata.
The client cannot reconstruct a token from its hash, and does not try to recover it
through browser storage.

The full link stays only in the mounted creation result. Closing the panel, leaving
the screen, reloading, logging out, or changing login discards it. Successful revocation
also removes the displayed link. The UI explicitly asks the user to save it immediately.
Web clipboard failures leave a selectable read-only field for manual copy. Mobile
always renders selectable text and opens the native share sheet only after an explicit
action. Discordia does not persist the bearer on Mobile, and opening a share dialog
does not prove that another person received it. Revocation cannot erase copies already
shared or retained by another application.

An alternative was persistent client storage of links. That would retain shareable
secrets beyond the screen and still would not make links recoverable on another device.
We keep the provider's one-time delivery rule instead.

The backend supplies the entire landing URL. The client validates its shape and copies
it unchanged, rather than guessing a host from `window.location`. The bearer is in a URL
fragment, which is not sent with the initial HTTP page request. It is still sensitive.
Opening that URL, removing the fragment, continuing through login, and redeeming the
token belong to DIS-128/DIS-127; this implementation makes no successful-join claim.

### Present a duration and send an exact deadline

People choose how long the link lasts: 30 minutes, 1, 6, or 12 hours, 1, 7, or 30
days, or never. Seven days is selected initially. On each explicit create, Web
converts the duration to an exact UTC `expires_at`; never maps to `null`. Servers
therefore keeps one unambiguous comparison instant without exposing a calendar
picker in the UI.

The use limit remains independent. Blank means unlimited uses; zero is not an
unlimited-use sentinel. Finite limits must be whole numbers from 1 to 2,147,483,647,
matching PostgreSQL and DIS-124. Returned deadlines are displayed in the device's
timezone. Servers checks the deadline again after acquiring its mutation lock, and
the invitation is expired at the exact deadline.

### Treat uncertain creation differently from revocation

Creation has no idempotency contract. If the server commits but the response is lost,
retrying can create another invitation whose first link is unrecoverable. There is no
automatic retry. The UI explains the uncertainty, offers a metadata refresh, and requires
acknowledgement before another explicit creation attempt. Refreshing the list helps
the user inspect and revoke unwanted rows; it cannot prove which concurrent request
created a particular row.

Malformed successful creation responses, network failures, and server-side failures
are treated conservatively as uncertain. A POST 503 may mean link configuration or
session validation is unavailable; the client does not assume that every 5xx proves
no mutation occurred. GET 503 is a retryable availability message, not an instruction
to discard a valid login.

Revocation is idempotent for an authorized existing invitation. The UI asks for
confirmation and waits for 204 before removing it. On failure the row remains for
retry or refresh. Servers commits revocation before returning success. A join that
committed first remains valid; later redemption must see the revocation under the
same server-then-invitation lock order.

### Bound remote work and discard stale results

Each management or redemption HTTP attempt has a 15-second deadline, includes no
reserved identity header, and requests no browser caching. Both adapters check
`controller.signal.aborted` before
calling `fetch` and again after parsing the response body. They use this property
instead of `AbortSignal.throwIfAborted()`, which may be unavailable in React Native.
There is no automatic command replay. Closing the screen aborts its requests and
prevents late results from updating another screen. Aborting a request only stops local
waiting; it cannot roll back a committed mutation, so a canceled creation can remain
uncertain. Redemption likewise cannot infer that membership failed from local
cancellation or a lost acknowledgement. It validates the same logical login after
the response arrives and after parsing its body, so logout or login replacement
cannot expose a late joined-server result. Token renewal within that login remains
valid. The response-body cancellation check also protects clients whose fetch or
parser finishes after an abort.

Lists load 20 rows at a time, with an explicit Load more action and the server-provided
cursor. Refresh replaces the snapshot. Transient failures preserve previously loaded
metadata. If a cursor becomes unauthorized, Web clears the old rows and fetches the
first page again: losing access to that cursor does not prove the member lost all
invite permissions. A denied first page clears the list and hides creation. Refresh
and later pages can reflect different moments, so the screen labels the list as the
last queried state rather than claiming continuous validity. No polling, live
countdown, or background refresh was added.

### Keep the implementation proportional

Each existing server detail hosts the feature. A small invitation adapter is separate
from the server adapter because it owns one-time secret responses, pagination, and
different mutation-retry semantics. It reuses the existing session store and Gateway
configuration. No generic transport framework or new state library was introduced.

Types, form validation, request state, and HTTP mapping live in `packages/shared`.
Web owns browser layout, clipboard access, and keyboard focus. Mobile owns native layout,
selectable text, the share sheet, and touch feedback. Both key the mounted workspace by
server, user, and login session: refresh preserves it, while logout or a new login
destroys any displayed secret. Mobile uses the built-in Share API, so the production
bundle gains no sharing dependency. A small development-only renderer exercises the
native composition because this environment has no Android target.

## Follow one request through the code

```mermaid
sequenceDiagram
    participant UI as Web or Mobile invitation panel
    participant Client as Shared invitation adapter
    participant Gateway
    participant Users
    participant Servers
    UI->>Client: Create with explicit limits
    Client->>Gateway: POST with current access token
    Gateway->>Gateway: Verify signature and claims
    Gateway->>Users: Check current login session
    Users-->>Gateway: Current identity
    Gateway->>Servers: Forward trusted identity
    Servers->>Servers: Lock, authorize, insert hash, commit
    Servers-->>Client: 201 with metadata and one-time link
    Client->>Client: Recheck login identity and validate response
    Client-->>UI: Display link in memory
```

Use this reading order:

1. [Web composition](../apps/web/src/main.tsx) and
   [Mobile invitation composition](../apps/mobile/src/core/mobileInvitationsAdapter.ts):
   create the real adapter from each platform's public Gateway URL.
2. [Current session store](../packages/shared/src/auth/activeSession.ts),
   [Web lifecycle](../apps/web/src/App.tsx), and
   [Mobile lifecycle](../apps/mobile/src/core/useMobileSessionLifecycle.ts): locate the
   in-memory access token, refresh schedule, persistent refresh channel, and logout.
3. [Input and data contract](../packages/shared/src/invitations/invitations.ts):
   distinguish ordinary metadata from the secret-bearing creation result.
4. [Gateway adapter](../packages/shared/src/invitations/gatewayInvitationsAdapter.ts):
   follow `create` through `request`, session checks, and runtime parsing. Notice that
   TypeScript alone cannot validate JSON received over a network.
5. [State hooks](../packages/shared/src/invitations/hooks.ts): follow validation,
   duplicate-submit prevention, uncertainty acknowledgement, and cancellation.
6. Compare the [Web panel](../apps/web/src/features/servers/InvitationsPanel.tsx) with
   the [Mobile panel](../apps/mobile/src/features/servers/InvitationsPanel.tsx): the
   state rules match, while copy/share, layout, focus, and touch remain platform-owned.
7. [Servers policy](../../discordia-servers/app/modules/community/invitations.py):
   inspect who authorizes, when commit occurs, and why revocation is ordered with joins.

Questions to check your understanding: Why is a signed JWT insufficient after logout?
Why can refreshing the access token preserve a displayed invitation? Why can retrying
creation make two links, while retrying revocation is safe? Why can a list show an
invitation that becomes invalid immediately afterward?

## Verification, deployment, and limitations

Focused tests cover limits, dates, safe HTTP errors, one-time delivery, metadata parsing,
pagination, uncertain creation, clipboard/share invocation, duplicate submits,
cancellation, session replacement, token refresh, and confirmed revocation. The complete
workspace command is `npm run validate`: formatting, lint, types, coverage tests, Web
build, and Android/iOS bundle exports. Bundle export is not an on-device Mobile
acceptance test.

Local browser evidence uses real Users, Kong, Servers, and disposable PostgreSQL
databases. It covers login, server creation, finite/unlimited invitations, copy,
cookie-backed reload with metadata-only listing, revocation, and logout. Responsive
checks cover 320px and 1440px. No production data or deployment configuration is used.

Deployment requires the DIS-124 Servers code and its existing
`INVITATIONS_LANDING_URL` configuration. Omission disables new link creation; listing
and revocation remain available. No client environment variable, production dependency,
schema, migration, or production sharing dependency was added. The Mobile component-test
renderer is development-only. Reverting either client feature does not remove stored
invitations; they retain their normal backend validity and can be managed by a compatible
client.

Existing auth limitations remain explicit: Web clears its local session on any refresh
failure, including a temporary outage. Presentation identity is shared across
same-origin tabs through localStorage, so an invitation opened in a new tab can
reuse the browser's valid HttpOnly refresh cookie. A legacy sessionStorage label
migrates after successful refresh in its original tab; neither cache authenticates
without Gateway validation. Server listing now reloads current
memberships from Servers; this was added after the invitation feature. DIS-127
now owns redemption and DIS-128 adds Web landing and post-join navigation.
DIS-129 adds Mobile entry; physical Android acceptance remains pending. Local
Gateway redemption passed in Web and the Android emulator, as recorded below.
See the [Web entry decision](adr/0004-web-invitation-entry.md) and
[Mobile entry decision](adr/0005-mobile-invitation-entry.md).

### Local verification record — 2026-09-22

- `npm run test --workspace=@discordia/shared -- src/invitations` — exit 0,
  50 focused tests passed.
- `npm run test --workspace=discordia-web -- src/features/servers/InvitationsPanel.test.tsx`
  — exit 0, 11 focused tests passed, including the final confirmation/focus behavior.
- `npm run validate` — exit 0 on the final source: 146 shared, 42 Web, and 13 Mobile
  tests passed (201 total), with required coverage, formatting, lint, types, Web build,
  and Android/iOS exports. An earlier Expo export emitted a NO_COLOR/FORCE_COLOR
  environment warning; the final run completed without that warning.
- `python3 /tmp/dis125-runtime-checks.py` — exit 0 against the disposable real stack:
  finite/unlimited creation, 422 validation, 20-row pagination continuing from a revoked
  cursor, secret-free lists, repeated authorized 204 revocation, outsider 404 responses
  despite forged identity headers, and 401 after logout. The task-specific harness is
  temporary verification evidence, not a new project dependency or service.
- In-app browser: real login, server creation, copy, reload with cookie refresh and
  metadata-only recovery, finite expiry/use limits with the earlier date form,
  keyboard cancel/confirm/focus,
  refreshed success feedback, and logout passed. Screenshots were inspected at 320px
  and 1440px; settled DOM measurements showed no horizontal overflow. Those browser
  checks preceded the duration selector change. Web tests cover the selector; displayed
  stored deadlines use an explicit 24-hour clock.
- `git diff --check`, relative documentation links, and the new invitation files'
  1,000-line/50-line function limits passed. Temporary containers, databases, network,
  credentials, browser tab, and development server were cleaned up.

These checks establish management behavior locally. They do not establish invitation
redemption, production deployment, or an on-device Mobile invitation interface.

### Redemption compatibility regression coverage

The redemption adapter uses the same React Native-compatible aborted-state checks
as invitation management. Its focused suite exercises both `201` new membership
and `200` existing membership when `throwIfAborted` is absent or throws. It also
covers cancellation before dispatch and during response parsing, the 15-second
deadline without replay, resource cleanup, logout/login replacement during parsing,
and access-token renewal within the same login. Native confirmation tests cover
explicit confirmation for both membership outcomes, duplicate presses, and late
results after unmount, logout, or login replacement. These automated cases do not
prove native network dispatch; installed-APK acceptance is recorded separately.

### Mobile verification record — 2026-09-23

- `npm run test --workspace=discordia-mobile -- src/features/servers/InvitationsPanel.test.tsx`
  — exit 0: 2 tests prove the native composition creates the default invitation,
  exposes its one-time link, invokes the share sheet, confirms revocation, removes the
  secret, and hides creation after a non-discoverable permission failure.
- `npm run validate` — exit 0: 150 Shared, 45 Web, and 15 Mobile tests passed (210
  total); formatting, lint, TypeScript, coverage, Web build, and Android/iOS exports
  passed.
- `npm audit --json` — exit 1: npm reports 14 moderate findings in the existing Expo
  toolchain and none in the new `test-renderer` development dependency. Resolving
  unrelated Expo dependency findings is outside DIS-126.
- No Android SDK or connected device is available in this workspace. The Android
  bundle is valid and the Mobile interaction is component-tested, but the native share
  sheet and integrated Gateway flow still require a physical Android check before a
  production acceptance claim.

### Invitation management Android verification — 2026-09-29

- The adapter regression coverage simulates `AbortSignal.throwIfAborted()` being
  unavailable for list, create, and revoke, and cancels a create while its response is
  being read. The Mobile panel coverage checks that a listed invitation remains after
  a failed revoke and disappears after a confirmed revoke.
- With Node 22.22.3 and npm 11.19.0, `npm run validate` exited 0: formatting, lint,
  typechecks, Shared 290 tests, Web 91 tests, Mobile 69 tests, Web build, and Android/iOS
  exports passed. WSL `git diff --check` also exited 0. Exports are bundle evidence,
  not on-device request evidence.
- The API 36 emulator ran the Mobile app against the local Gateway at
  `http://127.0.0.1:18006` through ADB reverse. A disposable local account and test
  server were created from the app. The invitation panel loaded the empty list,
  displayed the created invitation after the Gateway response, then displayed the
  confirmed revocation result and refreshed to an empty list. Android list/create/revoke
  passed on the API 36 emulator.
- No physical Android device was connected. On-device cancellation/session-change
  behavior and physical-device acceptance remain unverified.

### Redemption Android verification — 2026-10-13

- With Node 22.22.3/npm 11.19.0, `npm run validate` exited 0 on the final source:
  Shared 1,626, Web 378, and Mobile 409 tests passed, together with formatting,
  lint, typechecks, coverage, Web build, and Android/iOS exports.
  `node scripts/audit-npm-vulnerabilities.mjs` and WSL `git diff --check` exited 0.
  The worktree Web Docker image was
  `sha256:c9f3d1db4ef625baa6b8711dfa61cd2a70b9bdb5cfc0b6a872614b7adeb7e364`;
  its configured runtime user was `101`.
- From `apps/mobile/android`, the Windows native build command
  `.\gradlew.bat --init-script ..\..\..\scripts\android-native-build.init.gradle -PdiscordiaNativeBuildDirectory=D:/Temp/dis288-native/app app:assembleRelease -PreactNativeArchitectures=x86_64 --max-workers=2`
  exited 0. Native dependency/Gradle deprecation and cross-drive hard-link copy
  warnings remained visible; compilation, packaging, and signature checks passed.
- The DIS-288 source is based on App `4dd8e02a3506d9111f695ce44e3b2122aaf3dd21`
  with local changes. The built redemption source SHA-256 is
  `F9047175CD596C2A6A9C21C32F0625739DB96C2C23251A117055C33AB2B81BD7`.
  The standalone x86_64 release APK SHA-256 is
  `D387DEBB23A7880F3948BF116D10FE7B047EF6793B08B1E8647061FEA5B17C39`.
  Signature verification, bundled JavaScript, the bundled public Gateway URL,
  and the generated testing-only HTTP policy passed.
- The APK ran on the dedicated `DIS288_API36` Linux/KVM emulator: Android 16,
  API 36, 1080×2400, density 280. It required no Metro server. Opening the native
  handoff displayed confirmation without dispatching redemption. Explicit
  confirmation then sent the real authenticated Gateway POST, received `201`,
  and opened the returned server. Independent Gateway roster and assignment
  reads confirmed one membership with only the selected default role, whose
  explicit permission was `view_channels`.
- After the owner changed the default, another explicit confirmation received
  `200`, kept the same membership ID, and retained its original role assignment.
  A revoked invitation and a still-valid invitation after a community ban each
  returned `404` and displayed the same safe unavailable message. The banned
  user was not re-added. Web confirmation also received `201`, opened the server,
  and created one membership for its separate disposable account.
- Sanitized device-proxy evidence records request receipt and Gateway status,
  without invitation fragments, bodies, credentials, or authorization headers.
  Native redemption responses were `201`, `200`, `404`, and `404`; native
  requests identified the actual okhttp client. Evidence files are
  `native-http.jsonl`, `web-http.jsonl`, `runtime-results.json`,
  `native-build-info.json`, and the native/Web PNGs under the local
  `D:/Temp/dis288-artifacts` directory, outside Git.
- Docker credential, mount, DNS, and published-port failures prevented the
  Infra wrapper from exporting a new APK. The documented Windows build fallback
  passed with Node 22.22.3, npm 11.19.0, JDK 17, the installed SDK/build tools,
  and a dedicated short CMake staging directory. Generated native changes were
  confined to the ignored testing project. The device used ADB reverse through
  an owned temporary HTTP bridge to the existing Gateway inside the local Docker
  network. Authentication and Servers policy were unchanged. An earlier bridge
  failure produced uncertainty; after checking Mis servidores and the roster,
  a new explicit attempt succeeded. This is emulator evidence, not evidence
  that the host's published Docker ports or a physical phone work.
- Automated cancellation and login-fencing cases passed; those races were not
  injected on the device. No App environment variable, dependency, public
  contract, or migration was added. Physical-device, production, and remote CI
  acceptance remain separate.
- The owned emulator was stopped and deleted, isolated ADB servers and the
  HTTP bridge were stopped, and the test browser tab was closed. The valid test
  invitation and retained fixture sessions were revoked; private fixture state
  and the temporary environment backup were removed. The issue-owned App-context
  override and failed Compose replacement containers were removed. Existing
  local data volumes were retained, and all original local services ended healthy.
