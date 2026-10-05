# Live unread notification acceptance walkthrough

This document is the Infra runbook and evidence record for DIS-273. The
Notifications → RabbitMQ → Communications → Gateway `/ws` → Web/Android path
uses the existing services and unread snapshot APIs. Notifications owns unread
state; the live channel carries metadata-only invalidations and recovery
checkpoints. The wire format and recovery behavior remain defined by the
[v1 contract](contracts/unread-notifications-v1.md) and
[ADR 0006](adr/0006-live-unread-notifications.md). The single system diagram is
in [system architecture](system-architecture.md).

## Current evidence status

Verification pass 12 on 2026-10-05 used the fixed DIS-274 App input at SHA
`02690f5e05e46cc773263ab960fbe56ec3fed457`. It resolves R15: the controlled
Web source-restart window was bounded, had no 429 responses, and was followed
by a healthy zero-GET Web idle window. Its Web and Android sampled
commit-to-badge and message-to-badge bounds are below five seconds. Pass 13,
at the same checked source and image revisions, adds actual membership-cache
revocation/rejoin and held-old-snapshot evidence on both clients.

DIS-273 is still not ready for story acceptance or publication. Native healthy
zero-GET idle and actual native request concurrency/serialization, Web
in-flight request capture, and the eight-read cap remain unverified. Deliberately
late old live controls and old-incarnation UI replay, complete client fault
chronology, two-peer Web voice, remote CI, and verification against the final
committed Infra revision also remain required gates. Pass-9 evidence below is
explicitly historical. The service probe's `platform_evidence: pending` field
remains intentional: its driver results do not stand in for App network or
badge evidence.

## Source and runtime ledger

The six read-only source inputs below match the pass-12 verified manifest and
remained clean at their recorded revisions. The Infra worktree remains at its
dependency-base HEAD with reviewed changes uncommitted, so that HEAD is not a
final change revision.

| Repository | Verified source SHA | Pass-12 source role |
| --- | --- | --- |
| `discordia-infra` | `d4ab3bb48e5f2c868ad1fa1b67991fb4575b2c07` | Dependency-base HEAD; reviewed issue changes remain uncommitted |
| `discordia-notifications` | `7dd3337a6cc00d006b8bd8d0177a2b1c1f445b65` | Clean, read-only prerequisite input |
| `discordia-communications` | `79471366e1b5d84cd3cad40b6eb07a608fdca1f0` | Clean, read-only prerequisite input |
| `discordia-app` | `02690f5e05e46cc773263ab960fbe56ec3fed457` | DIS-274 fixed input, clean read-only checkout on `fix/DIS-274` |
| `discordia-gateway` | `de95a7d3d8cb0cae048969d52186c5d5faafaec8` | Clean, read-only prerequisite input |
| `discordia-users` | `0fb0ce8dfda745a4d2adf6389217a066f83dfce0` | Clean, read-only prerequisite input |
| `discordia-servers` | `3a3985b7a466fded0dafad581401ec48984aa21f` | Clean, read-only prerequisite input |

### Pass-12 actual platform image ledger

| Runtime | Actual platform image ID |
| --- | --- |
| Users API and migrations | `sha256:d4a1aeae81fc8c0833a9f5b69d6e06d89dc9fd83767c7ff6670ae8a03a2efd51` |
| Servers API and migrations | `sha256:8a31d460cbb3f4860a3d32d8b36870a8fdc6196f311471484f03b4f6427b9160` |
| Notifications API and migrations | `sha256:dbefa31cd17c499e790b10b620a0f2849511dc5a31b1005797dc940f1f5ad7b4` |
| Communications, replica, and migrations | `sha256:daff18b651e3d929444b543aff89b437a8869154e4abae36b181cf627e0f9650` |
| Gateway | `sha256:6446a77619d72f20b350d9900928122b6f727e658942ee6d876cab0980a9d61f` |
| Web App | `sha256:842914cd6a0e2676d639cb927c6d25c946f62d5b7b6857df6bb9d900b68f5281` |

This table is the actual local platform image ledger from pass 12. Four finite
migration jobs exited 0 using the matching API image IDs. Android ran the
unchanged App from Metro at the pinned App SHA; it has no native container image
in this ledger. Browser engine/version telemetry was not available and is not
inferred.

Pass 13's `final-scope.json` confirms that all seven API/Web image assignments
for its actual UI cases are identical to this ledger; Communications and its
replica share one image ID. `runtime-image-pins.json` records all four migration
jobs exiting 0 on those same images. The initial pass-13 rebuild ledger was
superseded before any UI case; do not use its `platform-runtime-ledger.json` as
the case image record. The source inputs and image revisions did not change, and
no migration was added.

The source manifest passed to the acceptance launcher has exactly this shape:

- `version` is integer `1`.
- `repositories` contains exactly `discordia-infra`, `discordia-notifications`,
  `discordia-communications`, `discordia-app`, `discordia-gateway`,
  `discordia-users`, and `discordia-servers`.
- Each repository entry contains only `context` and `sha`. `context` is an
  absolute path to the corresponding Git worktree in the command's filesystem
  namespace (for WSL, for example, `/mnt/d/repos/discordia/...`); `sha` is the
  expected lowercase Git SHA for its `HEAD` (40 or 64 hexadecimal characters).
- The Infra context is the worktree from which the launcher is run. The manifest
  contains no credentials. A revision mismatch, wrong checkout, or missing
  required contract/service symbol fails before any image build.

Without a manifest, the launcher resolves the normal sibling-checkout layout and
checks repository identities and required feature symbols, but it cannot pin
the source SHAs. Use the manifest for acceptance evidence. The service assertion
builds Users, Servers, Notifications, Communications, and Gateway from those
contexts; the App source is recorded but is not an API image. Each service's
migration job and API use its selected repository image.

## Configuration, migration, rollout, and rollback

DIS-273 adds one Infra environment setting and no migrations:

| Infra variable | Notifications runtime mapping | Purpose and default |
| --- | --- | --- |
| `NOTIFICATIONS_UNREAD_LIVE_ENABLED` | `UNREAD_LIVE_ENABLED` | Enables live publication and source checkpoints; `false` in both examples and on a fresh `local-up.sh` environment. |

The setting maps only to Notifications. It does not enable read progress or
unread snapshots. Use the existing
`NOTIFICATIONS_CHANNEL_READ_ENABLED=true` and
`NOTIFICATIONS_CHANNEL_UNREAD_ENABLED=true` values for those routes. The live
path also reuses `NOTIFICATIONS_SERVERS_BASE_URL` (`http://servers:8000`),
`NOTIFICATIONS_COMMUNICATIONS_BASE_URL` (`http://communications:8000`),
`NOTIFICATIONS_SERVERS_CHANNEL_ACCESS_PATH`,
`NOTIFICATIONS_COMMUNICATIONS_COMMITTED_SEQUENCE_PATH`,
`COMMUNICATIONS_SERVERS_BASE_URL` (`http://servers:8000`),
`COMMUNICATIONS_SERVERS_CHANNEL_ACCESS_PATH`,
`COMMUNICATIONS_SERVERS_TIMEOUT_SECONDS`, `INTERNAL_SERVICE_AUTH_HEADER`, and the
existing secret `INTERNAL_SERVICE_CREDENTIAL`. Compose maps the shared header and
credential into the Notifications and Communications runtime names. The general
test Compose file retains its Communications fixture; the all-real assertion
overlay switches that provider to `servers`. The read deadline and bounds remain the existing
`NOTIFICATIONS_CHANNEL_UNREAD_DEADLINE_SECONDS`,
`NOTIFICATIONS_CHANNEL_READ_CONNECT_TIMEOUT_SECONDS`,
`NOTIFICATIONS_CHANNEL_READ_RESPONSE_TIMEOUT_SECONDS`, and
`NOTIFICATIONS_CHANNEL_READ_MAX_RESPONSE_BYTES` settings. Protocol limits are
not additional environment variables.

When the live gate is false, Notifications still writes outbox metadata in the
same transactions as unread-affecting state. The publisher does not emit new
invalidations or checkpoints; snapshots remain available if their separate
switches and providers are enabled. A connected client must not treat the live
feed as healthy while source checkpoints are absent. Turning live delivery off
means setting `NOTIFICATIONS_UNREAD_LIVE_ENABLED=false` and recreating
Notifications. Retain the additive schema and pending rows, keep snapshots
usable, and do not downgrade to a service image that rejects its migration
history.

DIS-273 adds **0 migrations** in Infra and **0** in every sibling repository.
Its required Notifications prerequisite, DIS-269, adds the single additive
`V2__unread_publication_outbox.sql` migration in `discordia-notifications`.
Notifications readiness requires V2 even when publication is disabled. Apply
that migration before starting the new Notifications API or enabling the gate.
The Communications `0002_message_mutations` migration is already required
by the selected Communications image; it is not a new DIS-273 migration.
Verification toggled the live publisher off and on while retaining schema and
pending metadata; this confirms rollback/restart compatibility for the tested
source images, not rollout readiness.

For a local opt-in, first build and migrate the exact compatible source contexts,
then set `NOTIFICATIONS_CHANNEL_READ_ENABLED=true`,
`NOTIFICATIONS_CHANNEL_UNREAD_ENABLED=true`, and
`NOTIFICATIONS_UNREAD_LIVE_ENABLED=true` in the ignored `.env`, verify the real
provider URLs and shared internal credential, and start the stack.
`scripts/local-up.sh` preserves an existing value and prints the selected gate
state. Leave `NOTIFICATIONS_UNREAD_LIVE_ENABLED=false` until the
integrated service and platform acceptance is complete. Production rollout is
outside DIS-273; the gate should remain off there until the reviewed compatible
versions and broker permissions are deployed.

Team handoff reminder: configure NOTIFICATIONS_UNREAD_LIVE_ENABLED for the
intended environment and apply DIS-269's one Notifications V2 prerequisite
migration before enabling/testing the full path. DIS-273 adds zero migrations
across the listed repositories.

## Isolated real-service assertion

From the DIS-273 Infra worktree, run with the pinned runtime manifest:

```bash
bash scripts/assert-live-unread-notifications.sh \
  .env.test.example compose.test.yaml "$discordia_runtime_manifest"
```

The launcher requires Docker Compose 2.24.4 or newer, `git`, `jq`, `python3`,
`openssl`, and the Linux Docker CLI when run under WSL. It accepts the environment
file, Compose file, and optional third manifest path as positional arguments.
For acceptance, supply the manifest even though the argument is optional. The
test example is read-only: the launcher generates one-run credentials, keyfiles,
ephemeral host ports, and private state without editing `.env.test` or reusing
development volumes.

The launcher verifies source contexts, creates a temporary absolute-context
Compose overlay, builds the selected service and migration images, starts the
existing isolated PostgreSQL/MongoDB/RabbitMQ resources, and runs bootstrap and
migration jobs before APIs. It runs real Users, Servers, Notifications,
Communications (two processes), and Gateway. Its overlay points providers at the
real `servers` and `communications` services and removes only Communications'
test-fixture startup dependency; it does not replace authorization with a stub
or add a service or broker.

The assertion controls a disposable process/socket observer and applies only
scoped temporary faults. It covers the initial subscribe/snapshot handoff and an
event during a blocked snapshot; two-process queue ownership and nonselected
activity; cross-session reads, mark-all, later activity, and a partial 503;
duplicates and reordered revisions; process, Notifications, broker, and publisher
interruptions; scope/membership/session denial; and bounded recovery reads. The
probe requires all 22 authored cases. The detailed service boundaries and
failure rules remain in the canonical contract.

For the snapshot race, the real chat socket authenticates and subscribes before
the controller acquires the three-second database lock. Only then does the probe
start the snapshot, verify PostgreSQL is waiting, and send the message. This
keeps connection setup outside the race window. The four-second snapshot deadline
remains unchanged. The probe requires a live signal while its snapshot is pending.
PostgreSQL then witnesses the committed activity high-water and the still-blocked
snapshot query before terminating this run's lock, in one controller exchange.
The completed snapshot must still succeed. Waiting for a separate commit
confirmation followed by a release command would spend the database socket
timeout on controller transport rather than the concurrency being tested.
The probe-only Notifications overlay sets `DATABASE_SOCKET_TIMEOUT_SECONDS=4`
because these fixtures deliberately hold SQL locks for up to three seconds.
The ordinary test default of two seconds would abort the connection before the
intended snapshot race or partial-failure result can finish. The driver still
requires every HTTP request to finish within its existing four-second budget;
normal Compose and production settings are not changed by this assertion.
After restoring RabbitMQ, the controller waits for the existing Communications
processes and Notifications health checks before opening new observing sockets.
Broker readiness alone does not mean its consumers have reconnected. This wait
does not force recreation of the running consumer processes.
Partial mark-all uses the same owning-SQL witness: the later first-scope activity
must be committed while the real mark-all scope-lock query is still blocked.
The controller then releases only its partial-test lock. The HTTP result must
remain 503, the earlier read commit must survive, and the later message must stay
unread until the successful retry. No read or activity result is manufactured.
The launcher resolves its two disposable database containers once and executes
fixture SQL directly in those containers; repeated Compose model parsing does
not consume the lock window. Database identity, credentials, SQL and deadlines
remain those of the isolated project.
Immutable fixture identities are loaded once into the controller's private
memory. They are not printed. Safe stage timestamps and numeric HTTP failure
codes distinguish a lost race precondition from an unexpected snapshot response.

Exit `0` is required for a completed assertion; a nonzero exit or missing case
is a failure or blocked precondition. Output is limited to allowlisted status,
case metrics, source SHAs, and service image IDs. It includes driver control
latencies and unread GET counters, but those timings are not badge latencies.
Only the sanitized JSON record and safe status/exit code belong in a personal
run-artifact directory. The launcher removes its temporary state, project,
containers, and test storage on exit. Do not retain private state, generated
environment files, raw service logs, SQL output, credentials, authorization
headers, WebSocket frames, or message bodies.

## Web and Android platform acceptance

The real browser and Android app are separate required gates. A protocol probe,
an exported bundle, a standalone HTTP/WebSocket client, or an emulator screenshot
without the unchanged app running does not pass either gate.

1. Start the local stack from this Infra worktree using a temporary Compose
   build-context overlay for the exact manifest revisions. Keep the overlay
   outside the repository and select it with `COMPOSE_FILE` alongside
   `compose.yaml` when invoking `bash scripts/local-up.sh`, for example:

   ```bash
   COMPOSE_FILE="compose.yaml:/absolute/path/to/runtime-context-overlay.yaml" \
     bash scripts/local-up.sh
   ```

   The overlay must use
   the same service and migration images as the isolated assertion. Confirm
   migrations completed, capture `docker compose ps`, and check `/livez` and
   `/readyz` for each API before the client cases.
2. In a real browser, use separate observer and actor sessions. Keep the
   observer on one screen while the actor sends in a nonselected text channel,
   then repeat for a different represented server. Read and mark all from the
   second same-user session, send later activity, and verify the observer's
   badges converge without navigation. Exercise initial snapshot/live handoff,
   a commit while a real snapshot is outstanding, reconnect, logout/session
   replacement, and ignored late results.
   Exercise the partial mark-all failure in the task-owned acceptance
   environment and record the earlier committed scope separately from the later
   503. If browser throttling widens the snapshot race, keep the real request and
   response; do not substitute fixture bodies or fabricated socket controls.
3. Run the unchanged Mobile app against the same Gateway. Check
   `adb devices -l`; if no device is available, inspect
   `sdkmanager --list_installed` and `avdmanager list avd`, then create and
   start a task-owned AVD with an installed compatible image:

   ```bash
   avdmanager create avd -n dis273-unread -k "$verified_image_id"
   emulator -avd dis273-unread -no-snapshot-save
   ```

   Verify `adb -s "$serial" shell getprop sys.boot_completed` is `1`. Forward
   only the Gateway port with `adb -s "$serial" reverse tcp:18006 tcp:18006`
   when supported. Use the App's compatible native development client and
   record its exact build/client version. From the pinned App worktree:

   ```bash
   export EXPO_PUBLIC_API_BASE_URL=http://127.0.0.1:18006
   npm run dev:mobile -- --localhost
   npm run android
   ```

   Repeat the same-screen activity/read cases, partial mark-all failure,
   initial snapshot/live handoff, a commit during a real outstanding snapshot,
   reconnect, logout/session replacement with late results, and
   background/foreground reconciliation.
4. On each platform, capture at least 30 seconds of healthy idle traffic and a
   bounded burst. Count unread GETs by scope and peak concurrent requests.
   Healthy idle must have zero periodic unread GETs. A burst should reconcile
   affected scopes with serialized/coalesced requests, without refetching
   unrelated scopes; the shared contract caps concurrent snapshot reads at
   eight. Exercise existing message send/history/reconnect while the unread
   feed is active. Verify the unchanged Web voice path with two permitted peers
   and record device/microphone limits.
5. Measure both message-created-to-badge and Notifications-commit-to-badge on
   Web and Android. Start the second clock at the owning Notifications
   PostgreSQL commit, not at invalidation receipt or snapshot request. Use a
   shared monotonic timeline/barrier and report sampling uncertainty. The parent
   healthy target is at most five seconds from committed state to badge on each
   platform; a coarse observation that cannot establish that bound is pending,
   not a pass. Record message-to-badge separately.

For Web, use the existing `GATEWAY_PUBLIC_URL` or `VITE_API_BASE_URL` build
setting for the local Gateway and serve the app at its configured Web URL
(default `http://127.0.0.1:18008`). These and
`EXPO_PUBLIC_API_BASE_URL` are client connectivity settings, not new secrets.
Record browser/version, app source SHA/build, Gateway URL, and the observer/actor
sequence. For Android, record device or AVD model, Android system
image, serial, native client/app build, source SHA, Gateway connectivity method,
and foreground/background sequence. Preserve sanitized screenshots or traces
outside the repository in the personal run-artifact directory. Keep only
method/path category, status, duration, counts, and safe protocol type in network
evidence; remove cookies, tokens, offered credential subprotocols, headers, frame
payloads, response bodies, and message content. Use network inspection attached
to the actual Android app process; aggregate backend traffic alone cannot prove
which requests came from the device.

## Historical evidence — Verification pass 9 — 2026-10-04

The following section records results for the then-current App SHA
`6157964e1aa6037d965baece284f6aeea55e7837`. Its R15 recovery flood and
pending client cases were accurate for that input at pass 9. Pass 12 below
records the fixed DIS-274 input and later evidence; read this section as
historical, not as the current App or acceptance status.

### Service, schema, and required-check results

| Check | Ninth-pass result |
| --- | --- |
| Infra static and Compose checks | All named checks exited 0: both Compose configs, shell syntax, Python syntax for the support scripts, existing and live-unread Compose contracts, tracked-env check, and `git diff --check`. |
| Original live-unread assertion | Exit 0; all 22 authored cases passed against the seven pinned source contexts. |
| Gateway session regression | Exit 0. |
| Two-process messaging regression | Exit 0. |
| Channel-deletion regression | Exit 0 using a byte-identical external copy for its sibling Gradle lookup; exit 0. |
| Notifications bootstrap/idempotence | Exit 0. |
| Notifications migration-failure regression | Exit 0. |
| Notifications CORS regression | Final retry exit 0 after verifier-only port and line-ending corrections; no product source fix was needed. |
| Local CI reproduction | Every named command exited 0, including database role/grant checks and repeated Users/Servers bootstrap. This is local CI reproduction; remote GitHub CI was not run. |
| Notifications migration/readiness | Flyway V1/V2 present; V2 outbox table, three indexes, and runtime privileges verified. Four platform migration jobs exited 0 using their API image IDs. |
| Other migration/readiness checks | Servers head `0003_owner_membership_backfill`; Communications history `0001_message_storage` and `0002_message_mutations`; Users head `0001_identity_schema`. Five API `/livez` and `/readyz` responses were 200. |
| App validation | `npm run validate` exited 0 using Node 22.22.3/npm 11.19.0 on a byte-identical archive at App SHA `6157964e1aa6037d965baece284f6aeea55e7837`: 31 shared, 13 Web, and 24 Mobile test files; 625 tests passed. Format/lint/type/coverage checks and Web/Android/iOS export builds completed. Exports are not native-runtime evidence. |

The live probe's driver observed unread GET totals `[21, 5]` by scope, peak
concurrency `[1, 1]`, and zero unread GETs during its healthy idle window. Its
largest commit-to-control upper bound was 339.904414 ms with a maximum 140 ms
sampling bracket. These are probe-driver counts and control timings, not App
GETs or badge latency; they do not establish the five-second badge target.

### Real Web and Android observations

The real Web App ran at SHA `6157964e1aa6037d965baece284f6aeea55e7837` in the
task-built Web image listed above. A real observer stayed on ServerDetail while
the actor sent to a nonselected channel and later stayed on the server list
while activity in another represented server created two badges. No navigation
was needed. Native same-user mark-all cleared both Web badges; later activity
restored badges. The exact browser build/version was not captured.

The real Android App used the same source SHA on a Pixel 7 AVD with Android 16/API
36, installed `android-36;google_apis_playstore;x86_64` system image revision 7,
and Expo Go 57.0.9 (version code 444). Node/npm were 22.22.3/11.19.0. Native
mark-all cleared Web, Web mark-all cleared native, and later real activity made a
visible native nonselected-channel badge appear without navigation or manual
refresh. A native different-server case and the pending-snapshot UI race were not
run. The native foreground-after-background case did not converge; contemporaneous
429 responses were observed, but the exact native cause was not established.

No commit-to-badge or message-to-badge clock was captured on either platform.
Real-App post-baseline 30-second idle, active burst request counts, and aggregate
peak concurrency were not established. The Android foreground failure prevents
claiming a healthy idle result after recovery.

### R15 — unresolved at pass 9 (historical result)

At pass 9, the owning prerequisite was DIS-271 in read-only `discordia-app` at
`6157964e1aa6037d965baece284f6aeea55e7837`. With one real Web client on a settled
server list, no activity writes or manual refreshes, and only the task Notifications
service restarted, the client made 9,085 unread GETs in 39.168 seconds: 8,965
responses were 429 and 120 were 502. The Web UI became unavailable. This is a
measured pass-9 failure. Pass 12's fixed App input resolves this R15 finding;
the current bounded recovery evidence appears below.

A separate pre-fault window lasted 33.83 seconds and contained three successful
GETs (one for one scope and two for another), with no writes or manual refreshes.
That was quiet baseline/login evidence, not a healthy post-baseline idle pass.

The App source has a feedback path in
`packages/shared/src/notifications/notificationSessionActiveControls.ts`:
`handleRecoveryRequired` calls `resyncRecovery` for unseen recoveries, while the
Communications `source_gap` response uses `delivery.recover` and advances its
delivery sequence. Source review suggests the response can be treated as another
unseen recovery and trigger another resync. This is a source-supported inference
consistent with the flood; exact WebSocket frame counts were not retained. No
precise native root cause is asserted. The R15 fix belongs to DIS-271 and is
outside this Infra worktree's authorization.

### Acceptance state at pass 9

| Parent criterion | Ninth-pass result |
| --- | --- |
| AC1 | Real service handoff and snapshot-race cases passed. The actual Web/Android event-during-pending-snapshot UI case remains unverified. |
| AC2 | Web nonselected-channel and different-server badges, and a native nonselected-channel badge, were observed without navigation. Native different-server delivery, both badge clocks, and the ≤5 s commit-to-badge target remain unverified. |
| AC3 | Service read/mark-all/later-arrival/partial-503 cases passed. Same-user mark-all worked both directions across Web/native, and later activity restored badges. Actual per-channel-read UI and partial-503 UI remain unrun. |
| AC4 | Service duplicate/reorder/restart recovery cases passed. Actual Web Notifications-restart recovery failed R15; native foreground did not converge. Remaining client disconnect/process/broker/delayed-response cases are unverified. |
| AC5 | Service scope, membership/incarnation, and logout cases passed. Actual UI logout/session replacement and late-result suppression remain unrun. |
| AC6 | Probe idle/burst assertions passed. The App source-recovery flood fails bounded recovery; a real-App post-baseline idle window, controlled burst counts, and aggregate peak ≤8 remain unverified. |
| AC7 | Real service builds/schema, 22 cases, six Infra regressions/local CI, App validation, and partial real Web/native cases passed. Full platform acceptance, two-peer Web voice, remote CI, and final committed-revision verification remain unverified. |
| AC8 | Setup, architecture, environment, migration, and evidence documentation are updated. Rollout readiness remains blocked; the Infra revision is still uncommitted and R15 is unresolved. |

The safe sanitized records and cropped screenshots named in this section are in
the personal DIS-273 verifier artifact directory outside the repository. Local
filenames include `platform-runtime-ledger.json`, `live-case-statuses.json`,
`protocol-metric-summary.json`, `ci-local-status.txt`, `regression-retry-status.txt`,
`cors-final-status.txt`, `app-validate-status.txt`,
`web-ui-cases.json`, `web-mark-all-native.json`, `native-runtime-ledger.json`,
`android-later-ui-case.json`, `android-foreground-case.json`,
`source-recovery-repro-context.json`, and
`source-recovery-repro-request-counts.json`. Cropped safe images are
`web-channel-badge.png`, `android-channel-badge.png`, and
`android-server-list.png`. These are private local artifact filenames, not public
links; no screenshots or raw/private logs are stored in this repository.

## Verification pass 12 — baseline evidence, 2026-10-05

### Fresh checks and retained evidence

| Evidence | Pass-12 result |
| --- | --- |
| Infra checks | Fresh Compose configuration, source-context validation, shell/Python syntax, Compose contract assertions, ignored local-env invariant, and WSL `git diff --check` exited 0. |
| Real-service assertion | Fresh V3 assertion exited 0; all 22 authored cases passed against the pinned source manifest. |
| App validation | `npm ci` and `npm run validate` exited 0 at App SHA `02690f5e05e46cc773263ab960fbe56ec3fed457`, using Node 22.22.3/npm 11.19.0. All 70 test files and 657 tests passed: Shared 31/458, Web 14/102, Mobile 25/97. Format/lint/type/coverage checks, Web production build, and Android/iOS exports completed. Exports are not native execution evidence. |
| Actual local platform | Four finite migration jobs exited 0 using their API image IDs; five API `/livez` and `/readyz` pairs returned 200. Real Web and Android observations are detailed below. |
| Retained pass-9 checks | The six successful Infra regressions, local CI reproduction, and schema/head evidence remain valid against unchanged Infra/backend inputs. They were retained, not rerun in pass 12. Pass 12 did rerun the 22-case assertion and repeated the gate-off pending-publication/schema-retention and gate-on catch-up cases. |
| Remote CI and final revision | Remote GitHub CI was not run. Infra remains uncommitted at its dependency-base HEAD; final committed-revision verification is pending. |

The fresh V3 service assertion used its own image ledger, separate from the
pass-12 actual platform images above. V3 built no App image.

| V3 assertion service image | Image ID |
| --- | --- |
| Notifications | `sha256:10de8f86d8925b12eae14844f6deb23d345d0a32cbe0327a72930ea0eadd31b6` |
| Communications | `sha256:900862317d0a20165ce614dd94e440cc282cb02855e255350aa90dbc432bce7c` |
| Gateway | `sha256:9bb0097f7aa348556765118c843e5bc669ac4996235c0cfc548609996a9cf750` |
| Users | `sha256:753b14053f4ef326da2ebcd084b6dcb14146d8a35c870787d95b6f9e2803b332` |
| Servers | `sha256:88c78edd8ac53a1b9788ceae758c4f247fc59002da58c026b6be9a9127f10409` |

The probe summary records driver unread GET totals `[21, 5]`, per-scope peak
concurrency `[1, 1]`, and a maximum owning-commit-to-control upper bound of
330.962425 ms. These are protocol-driver measurements, not App request counts,
in-flight concurrency, or badge latency.

### Actual Web and Android execution

The real Web App used the pass-12 Web image and separate observer/actor sessions
in the Codex in-app browser. Browser engine/version telemetry was unavailable;
no version is inferred. The unchanged Android App at the pinned SHA ran through
Metro on a Pixel 7 AVD with Android 16/API 36 and the
`system-images;android-36;google_apis_playstore;x86_64` system image, revision 7.
It used official Expo Go 57.0.9 (version code 444), with Node 22.22.3/npm 11.19.0.
Authentication, server list/detail, and actual native actions confirmed app
execution; Web and Android/iOS exports alone would not prove it.

| Actual case | Pass-12 observation |
| --- | --- |
| Nonselected channel and represented server | Web and Android showed same-screen nonselected-channel and different-server badges without navigation. |
| Web pending snapshot | A real unread baseline GET waited on the owning `channel_reads` row; a real projection committed before release, and the Web badge converged on the same route. |
| Android pending snapshot | A real native baseline GET waited on the same disposable lock while the existing app was foregrounded; a projection committed before release, and the native list converged. |
| Cross-session read and mark-all | Native mark-all cleared Web, Web mark-all cleared native, and actual Web history read cleared native nonselected activity. Later messages restored badges. |
| Web partial mark-all | Web received 503 after the first-scope cutoff committed; the first badge cleared while the later scope remained unread. The Web arrival happened after POST settlement. Restoring the fault and retrying cleared both. |
| Android concurrent partial mark-all | The native POST remained pending after cutoff 16 committed. Sequence 17 committed while it was pending; cutoff stayed at 16. Releasing the fault returned 503, the native error was visible, both clients retained the newer unread activity, and retry cleared both. |
| Foreground and broker recovery | Returning to the existing Android instance after background activity showed a badge on the unchanged server list. After RabbitMQ restart, acknowledged activity was projected by Notifications and both observers converged without navigation or refresh. |
| Communications/Gateway process recovery | After Communications, its replica, and Gateway restarted, native showed the later unread activity. Web was initially stale/unavailable, then automatically converged on the unchanged list at a coarse later observation, with no retry or navigation. This does not establish fast recovery latency or a persistent failure. |
| Logout, replacement, and later activity | Actual Web/native logout and login as a different identity removed prior scopes. Later activity in the old scope did not restore its cards or badges. This does not prove a deliberately held old-generation HTTP/control result was discarded. |

### Sampled badge latency

The latency record uses owning persistence observations and a common monotonic
timeline mapped between Windows `perf_counter_ns` and CUA `performance.now` with
a file-handshake calibration. Commit timing begins at the owning PostgreSQL
commit. The separate message-created clock is bracketed from real App send
initiation to the matching committed projection. Cross-host wall timestamps
were retained only as metadata and were not subtracted for latency.

| Measurement | Web | Android |
| --- | --- | --- |
| Notifications commit → badge | 446.4456–977.8140 ms; upper bound 977.8140 ms | Upper bound 2,876.1973 ms |
| Message creation → badge | 446.4456–737.0898 ms; upper bound 737.0898 ms | Upper bound 2,635.4731 ms |
| Five-second target | Established for this sampled case | Established for this sampled case |

Clock mapping uncertainty was 23.3907 ms; owning-commit sampling uncertainty
was 507.9777 ms. The message-created barrier had 267.2535 ms sampling
uncertainty. Android UIA observation uncertainty was 2,433.7676 ms and is
included in its upper bounds. These are sampled causal bounds, not exact render
instants. The probe's commit-to-control timing above is not badge latency.

### Recovery, idle, and burst limits

The DIS-274 App change in
`packages/shared/src/notifications/notificationSessionActiveControls.ts`
resyncs an observed unreconciled gap only when no resync is already pending;
the recovery acknowledgement and deduplication gates remain. The replacement
source's paired recovery tests passed in the full App validation.

In a controlled single-Web Notifications restart with no activity writes or
manual refreshes, the 68.943-second window contained ten unread GETs: for each
of two scopes, four 200 responses and one transient 502. There were no 429
responses, and the Web route remained available. The following healthy
129.131-second same-screen Web idle, with no activity writes or manual refresh,
had zero unread GETs. This resolves the
pass-9 9,085-GET/39.168-second R15 flood on the pinned fixed App input. It does
not infer raw frame counts or claim exactly two recovery passes.

For a paired burst, a real actor sent eight messages in 352.083 ms while one
Web and one Android observer stayed on their lists, without manual refresh. In
the observed 50.537-second
Gateway window, each observer made one successful unread GET for the affected
scope and neither made an unrelated-scope GET; both badges converged. These
counts establish bounded observed requests for this burst, not native in-flight
concurrency.

The strict paired-idle window lasted 207.952 seconds after baseline/burst
settlement and with no activity writes or manual refresh: Web made zero unread
GETs, while Android made two, one for each scope. Native zero-GET idle is therefore
not certified. The later empty 36.232-second monotonic collector is invalid:
its positive-control follow-up did not establish the Gateway log stream. The
Android debugger emitted no request events during confirmed reads, so its empty
counters cannot prove idle or concurrency. Native serialization and the
per-platform/aggregate eight-read cap remain unverified; Web also lacks an
actual in-flight request trace.

### Pass-13 actual-client lifecycle addendum — 2026-10-05

These additional UI cases used the same seven checked source inputs and the
same actual platform images as pass 12. No source or image revision changed;
the four owned migration jobs exited 0 at those images, and no migration was
added. Pass 13's first rebuilt platform ledger was superseded before these UI
cases; `final-scope.json` and `runtime-image-pins.json` are the evidence for
this addendum.

#### Membership badge-cache revocation and rejoin

Web and Android observers started on the same server list with one badge from
real scope-0 activity. The verifier removed only the task-owned authoritative
Servers membership row. The existing real access recheck revoked visibility.
Real owner activity then occurred while access was denied, and a fresh public
unread request returned 404. Without navigation or refresh, both clients
cleared the badge on the same list; the server navigation card remained because
it is cached as navigation metadata. No production departure event was
generated or claimed.

A real public invite and redemption created a new membership incarnation. The
first authoritative unread request returned 503 while the Notifications
projection caught up; a later request returned 200. An explicit Web reload and
native in-app navigation each acquired a fresh authorized baseline and showed
the new badge, including later real activity. This does not claim no-navigation
rejoin or replay of an old-incarnation UI frame.

#### Held old-snapshot work across identity replacement

For Web, a bounded PostgreSQL `ACCESS EXCLUSIVE` table lock on the disposable
Notifications `channel_reads` table held a genuine baseline query. The owning
database still showed eight waiting snapshot queries at the barrier after Web
had visibly logged out and replaced the identity with an outsider whose
community was empty. The lock was released only after that replacement.
Subsequent real activity in the prior scope did not restore any old scope or
badge in the Web list.

The successful native retry repeated that ordering with the same bounded table
lock on the existing Android instance: its real baseline query remained held,
identity replacement settled to an empty community, and eight owning snapshot
queries were still waiting when the lock was released. Later real activity in
the old scope left the native list with no old scopes or badges. The first
native attempt expired its release deadline before establishing this barrier;
it is recorded as unverified, excluded from pass evidence, and is not a product
failure.

These cases establish the visible state after real pending backend snapshot work
is released across identity replacement. They do not show the browser consuming
old HTTP responses or prove suppression of raw old live controls/frames. Those,
and replay of an old membership-incarnation control, remain separate unverified
gates. R15 and R17 remain resolved; this addendum does not establish full AC5
or story acceptance.

Safe pass-13 evidence summaries are retained outside Git; concise filenames
include `final-scope.json`, `runtime-image-pins.json`,
`membership-remove-*.json`, `membership-check-*.json`,
`membership-rejoin-*.json`, `membership-web-before.json`,
`membership-web-after.json`, `membership-native-before.json`,
`membership-native-after.json`, `membership-web-rejoined.json`,
`membership-native-rejoined.json`, `late-web-database.json`,
`late-web-result.json`, `late-native-database.json`,
`late-native2-database.json`, and `late-native2-result.json`. The first native
attempt's database record is intentionally marked unverified. These names are
artifact references, not public links; private screenshots/logs, fixture
addresses, message bodies, credentials, and resource UUIDs are not included.

### Current acceptance and evidence ledger

Keep future results tied to the selected source/image revisions. A server-side
probe result does not establish UI scheduling, badge appearance, Android
lifecycle behavior, or platform network traffic.

| Parent criterion | Required evidence | Current status after pass 13 |
| --- | --- | --- |
| AC1 | Real initial snapshot plus ready/live handoff, commit in the gap, and a newer event during a real pending snapshot; final Web/Android state converges. | Service cases and both actual Web/Android pending-snapshot races pass. Full per-client request/frame chronology remains limited by network capture. |
| AC2 | Nonselected-channel and different-server badge changes on Web and Android; record Notifications-commit-to-badge and message-to-badge timing separately. | Web and Android channel/server badges observed on the same screen. Separate sampled commit→badge and message→badge bounds establish the five-second target for the measured case. |
| AC3 | Same-user cross-session per-channel read and mark-all, later arrivals, partial 503 with earlier committed batch preserved, and both clients reconciled. | Actual same-user cross-session history read and mark-all pass. Web partial 503 and Android concurrent partial 503 with sequence 17 above cutoff 16 preserve newer activity; both recover on retry. |
| AC4 | Duplicate/reordered events, delayed response, Communications/Notifications/broker interruption and recovery, plus Android background/foreground without navigation. | Service faults pass; R15 is resolved on the fixed App input. Actual broker/process recovery and Android foreground converge. Complete platform-specific Notifications-loss, duplicate/reorder, late-result chronology, and degraded-recovery bounds remain unverified. |
| AC5 | Denied server/channel/user scope, permission or membership loss/rejoin, logout, replaced session, and ignored late controls/results. The isolated membership mutation proves real Servers access rechecks, not membership-event production. | Service denial/membership/incarnation/logout, actual Web/native membership-cache clears and explicit public rejoin, and held old HTTP snapshot work across identity replacement pass. Old HTTP consumption, late live controls/frames, and old-incarnation UI replay remain unverified; this is not full AC5 acceptance. |
| AC6 | At least 30 seconds idle with zero unread GETs, bounded affected-scope burst, request concurrency/coalescing and no unrelated-scope reads. | Probe and actual Web idle pass; the paired burst has one affected-scope GET per observer and no unrelated reads. Native zero-GET idle, actual in-flight serialization, and the per-platform/aggregate peak ≤8 remain unverified. |
| AC7 | Real service probe, required repository checks/regressions, actual browser and unchanged Android app on device/emulator; exact runtime revisions and image IDs. | Fresh 22-case assertion, App validation, actual Web/Android execution and retained unchanged Infra regressions/local CI/schema evidence are recorded. Two-peer Web voice, complete platform network/fault capture, remote CI, and final committed-revision verification remain pending. |
| AC8 | Maintained setup/architecture/runbook, exact environment mapping and migration count, rollout/rollback, safe evidence and tested revision record. | This evidence record includes the pass-13 lifecycle addendum. Story acceptance and publication readiness remain blocked by the remaining platform gates above; final Infra revision and remote CI remain pending. |

The commands below are repeatable Infra checks, not a transcript of commands
all rerun in pass 12. Pass 12 freshly ran the Infra static/source checks, the
original assertion, App validation, and the actual platform cases. The six
successful pass-9 regressions, local CI reproduction, and schema/head checks
are retained unchanged because their Infra/backend inputs did not change; they
were not rerun in pass 12. Fresh V3 also repeated gate-off pending-publication
retention and gate-on catch-up. Passing service/probe checks do not complete
platform acceptance.

```bash
docker compose --env-file .env.example -f compose.yaml config --quiet
docker compose --env-file .env.test.example -f compose.test.yaml config --quiet
find . -type f -name '*.sh' -print0 | xargs --null --no-run-if-empty --max-args=1 bash -n
python3 -m py_compile scripts/support/identity-echo.py scripts/support/live-unread-probe.py scripts/support/live-unread-contexts.py
bash scripts/assert-compose-contract.sh .env.example compose.yaml
bash scripts/assert-live-unread-compose-contract.sh .env.example compose.yaml
bash scripts/assert-live-unread-compose-contract.sh .env.test.example compose.test.yaml
command -v jq
bash scripts/assert-live-unread-notifications.sh .env.test.example compose.test.yaml "$discordia_runtime_manifest"
bash scripts/assert-gateway-session-contract.sh .env.test.example compose.test.yaml
bash scripts/assert-multi-instance-channel-messaging.sh .env.test.example compose.test.yaml
bash scripts/assert-channel-deletion-flow.sh .env.test.example compose.test.yaml
bash scripts/assert-notifications-bootstrap.sh .env.test.example compose.test.yaml
bash scripts/assert-notifications-migration-failure.sh .env.example compose.yaml
bash scripts/assert-notifications-cors.sh .env.example compose.yaml http://127.0.0.1:18006 http://127.0.0.1:18005
git diff --check
```

Use the verified build-context overlay for commands that build sibling services.
All six retained pass-9 regressions and the retained local CI reproduction
exited 0 in that pass; they were not rerun in pass 12. Remote GitHub CI was not
run. Any runtime source or image change invalidates evidence for affected cases;
Infra's final committed revision is still pending.

| Evidence item | Web | Android | Current status after pass 13 |
| --- | --- | --- | --- |
| Browser/device and runtime versions | Real Web App; browser engine/version telemetry unavailable. | Pixel 7, Android 16/API 36, Google Play x86_64 system image revision 7, Expo Go 57.0.9 (444); Node/npm 22.22.3/11.19.0. | App SHA `02690f5e05e46cc773263ab960fbe56ec3fed457` |
| Source SHA and service image IDs | Pass-13 UI reused the pass-12 Web image. | Same pinned App SHA executed through Metro. | `final-scope.json` confirms all seven actual case image assignments match the pass-12 ledger above. |
| Commit-to-badge and sampling uncertainty | 446.4456–977.8140 ms; sampled upper bound 977.8140 ms. | Upper bound 2,876.1973 ms, including UIA observation uncertainty. | Owning-commit sampling uncertainty 507.9777 ms; clock-map uncertainty 23.3907 ms. |
| Message-created-to-badge | 446.4456–737.0898 ms; sampled upper bound 737.0898 ms. | Upper bound 2,635.4731 ms. | Separate clock; message-created sampling uncertainty 267.2535 ms. |
| Healthy idle and unread GETs | Post-restart idle lasted 129.131 seconds with zero GETs. | Strict paired idle lasted 207.952 seconds with two GETs, one per scope. | Web zero-GET idle established; native zero-GET idle is not certified. |
| Eight-message burst | One successful affected-scope GET; no unrelated-scope GET. | One successful affected-scope GET; no unrelated-scope GET. | Both badges converged; request totals do not establish in-flight concurrency or cap eight. |
| Recovery, session replacement, and foreground | R15 bounded; Web logout/replacement and later old-scope isolation pass. Process recovery initially stale, then automatically converged at a coarse later observation. | Foreground and broker/process recovery converge; logout/replacement and later old-scope isolation pass. | Held old live controls/frames and complete platform fault chronology remain unverified. |
| Membership and held snapshots | Membership badge cache clears on the same list after revocation; explicit reload gets a fresh baseline after real rejoin. Held old HTTP snapshot work remains pending at the replacement barrier; old-scope activity leaves the replacement list clear. | Membership badge cache clears on the same list after revocation; explicit navigation gets a fresh baseline after real rejoin. Successful native2 held-snapshot retry leaves no old scopes/badges after later old-scope activity. | Both clients pass visible cache revocation/rejoin and held-snapshot ordering. Old HTTP consumption and old live-control/old-incarnation replay remain unverified. |
| Voice and network capture | The two-peer voice screen reached microphone admission; the join was not completed because microphone permission was not preapproved. Signaling/RTP/track cleanup were not verified. | Actual native request events and in-flight concurrency unavailable. | Actual Web in-flight trace, native healthy idle/serialization, and aggregate peak ≤8 remain required gates. |

## Evidence handling and cleanup

Use task-owned accounts and synthetic activity. Keep large sanitized screenshots
and traces in a personal run-artifact directory outside Git. The durable record
in this walkthrough should contain only concise results, commands, exit codes,
versions, hashes, image IDs, timings, and sanitized artifact paths. Do not add
credentials, raw payloads, or unfiltered logs. The isolated launcher owns cleanup
of its unique Compose project and temporary state; do not use broad Compose
cleanup against a development project or its persistent external volumes.

Pass-12 safe JSON summaries and cropped screenshots remain in the personal
artifact directory outside the repository. Safe filenames include
`verified-runtime-inputs.json`, `platform-runtime-ledger.json`,
`live-summary.json`, `app-validate-metadata.json`,
`actual-platform-latencies.json`, `source-recovery-request-counts.json`,
`web-idle-request-counts.json`, `paired-burst-request-counts.json`,
`strict-paired-idle-request-counts.json`, `ui-race-web-result.json`,
`ui-race-android-result.json`, `ui-partial-evidence.json`,
`native-partial-concurrent-result.json`, `broker-platform-native.json`,
`process-recovery-web.json`, `web-session-replaced.json`, and
`native-session-replaced.json`. Raw service, npm, and Metro logs were not
copied here. In pass 12, the isolated Compose containers/volumes and temporary
platform root were removed and its task AVD was deleted. These facts describe
pass 12 only. Existing local development
containers/data and unrelated stopped projects were preserved. The copied App
validation runtime and restricted private-client directory remain outside the
repository under restricted access. This document contains no credentials,
private log contents, account data, message bodies, or runtime resource UUIDs.

### Pass-13 scoped cleanup and retained handoff

Native cleanup completed: all six Metro-owned processes stopped,
`adb emulator kill` and `avdmanager delete` exited 0, the task AVD and its
configuration are absent, and no task emulator process or Metro listener
remains. The final audit found no held snapshot transaction. This was scoped
native cleanup; it did not remove the retained Web platform stack.

The exact Web Compose project `dis273-platform13-32c4f8141925`, private Linux
root `/tmp/dis273-platform-13.c4o_2kjg`, and two actual voice-admission tabs at
`http://127.0.0.1:18118` and `http://localhost:18118` remain intentionally open
at the general-voice admission screen while human microphone approval is
unanswered. Neither peer joined. Do not run Compose down or remove that Linux
root as part of this documentation repair.

The Windows App validation copy and restricted private-client directory remain
outside the repository; private-client inheritance is disabled with one
current-user access rule. The previously rejected Windows cleanup was not
retried or bypassed. The earlier native DevTools URL rejection also remains in
force; no alternate CDP path or browser-policy bypass was attempted.

The original 14 local running containers remain healthy, and their eight
completed jobs retain exit 0. Unrelated stopped projects, local environment
files, keys, and volumes/data were not targeted. These retained resources and
the unanswered microphone decision mean this pass did not remove all task
resources.

Safe pass-13 cleanup/handoff summaries are outside Git: `native-cleanup.json`,
`voice-pending-approval.json`, `preservation-audit.json`, and
`private-acl-audit.json`. No private screenshots or log contents, fixture
email/body, bearer token, or resource UUID is copied into this document.
