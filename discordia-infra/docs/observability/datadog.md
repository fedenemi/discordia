# Datadog daily usage and secure Backoffice graphs

The three business totals work without a Datadog account. Each owner can optionally
publish its own daily gauge every 300 seconds. The worker reconciles today and 89
previous UTC dates, with fixed midnight timestamps and stable `env`/`service` tags.
It emits zeros only within known coverage. A later export replaces snapshots, so
replicas/retries do not add counts. The current day and the rollout day can be partial.

| Metric | Owner |
| --- | --- |
| `discordia.usage.active_users_daily` | Users |
| `discordia.usage.servers_created_daily` | Servers |
| `discordia.usage.messages_sent_daily` | Communications |

Users releases PostgreSQL resources before HTTP; the other owners follow the same
rule. Reads plus export have a 15-second worker deadline, HTTP has a three-second
timeout, and failures log only their class. The next scheduled reconciliation retries
known days. Startup/readiness/domain operations do not depend on Datadog. Shutdown
cancels the optional worker before closing its HTTP client and database resources.
No new broker, analytics service, account identifiers, host tags or content are sent.

## Local development emulator

Run `bash scripts/local-up.sh --datadog-local` from this Infra checkout. The wrapper
adds `compose.datadog-local.yaml` and the `datadog-local` profile for this invocation.
It generates/reuses a mode-0600 `.local/datadog-credential`, injects it only into
the three owners and emulator, and overrides real intake/embed settings only for
that process. It never edits configured Datadog secrets. Without the flag, the
emulator is stopped and the normal configured provider (or disabled state) resumes.

Start Backoffice with `npm run dev` and its normal local Gateway proxy. Staff opens
Metrics and receives a signed iframe at `http://127.0.0.1:18007/dash/local`.
Use Backoffice on `localhost` or `127.0.0.1`; the emulator is published on loopback
only and does not support phone/LAN embeds. It has no direct public dashboard URL:
Users must authorize staff and sign every fresh iframe login. Reload graphs obtains
a new grant; a consumed URL cannot be loaded again.

`DATADOG_LOCAL_EMULATOR_ENABLED=true` selects the fixed internal
`http://datadog-emulator:8080/api/v2/series` destination and five-second reconciliation.
The overlay supplies generated `DATADOG_LOCAL_CREDENTIAL` to the existing
`DATADOG_API_KEY` / Users `DATADOG_EMBED_CREDENTIAL` fields and the emulator's
`DATADOG_EMULATOR_CREDENTIAL`. Manual Compose use must supply that private generated
credential and both `-f compose.datadog-local.yaml --profile datadog-local`; do not
use real provider keys. Base and test Compose explicitly disable local mode.
All backend environments except `development` reject the switch, even if intake
is disabled. Backoffice permits the exact loopback URL only in Vite development;
production builds retain the HTTPS Datadog allowlist. No new browser variable exists.

The emulator accepts only the three known gauges, stable development/service tags
and up to 90 UTC-midnight points. Repeated timestamp keys replace values atomically;
they never add counts. Real Users/Servers/Communications repositories supply the
values. An in-memory cache is rebuilt by exporters after restart, so there is no
new business database, migration or durable history owner. Missing points stay
unavailable. Graph presets are independent from Backoffice's exact totals.

HMAC-SHA256, 30-minute login expiry and atomic single-use nonces follow our Datadog
integration contract. The emulator's iframe session also expires after 30 minutes;
its random read token remains inside the iframe, without cookies or browser storage.
It serves no external assets and logs neither request URLs nor payloads. It emulates
our integration only; Datadog rendering, historical ingestion and provider sessions
still require conditional verification against Datadog.

Verification: `python3 -m unittest discover -s tests -p test_datadog_local.py`,
`node tests/assert_datadog_local_ui.mjs ../discordia-backoffice` (using Backoffice's
installed development dependencies), and
`METRICS_TEST_DATADOG_LOCAL=1 bash scripts/assert-global-metrics.sh` for real owner
gauges and staff-signed iframe/replay checks through disposable services.

## Team configuration

In Users, Servers and Communications runtime environments set:

- `DATADOG_SITE`: the team's Datadog region, default `datadoghq.com`. Accepted sites
  also include `datadoghq.eu`, `us3.datadoghq.com`, `us5.datadoghq.com`,
  `ap1.datadoghq.com`, `ap2.datadoghq.com` and `uk1.datadoghq.com`.
- `DATADOG_API_KEY`: backend-only intake secret; blank disables the exporter.

Infra maps the same names from its ignored `.env` into those three services. The
test Compose file explicitly blanks credentials and does not inherit real intake
keys. Restart the configured services after changing values. Custom metric ingestion
uses the account's Datadog entitlement; it is optional to DIS-88 acceptance.

Enable **Historical Metrics Ingestion** for `discordia.usage.*` before enabling the
exporters. Datadog otherwise rejects timestamps older than one hour. Import
[`platform-usage.json`](../../observability/datadog/platform-usage.json) into Datadog,
set the dashboard to UTC, choose the matching environment and a daily timeframe
such as Last 7 days. The dashboard uses daily maximum rollups without interpolation;
it does not sum daily active-user values into a unique-user total.

To embed it, create an **Embed → Secure** share in Datadog with the intended default
period (for example Last 7 days) and viewer timeframe controls enabled. Only this
reviewed global-aggregate dashboard should be shared. Configure Users alone with:

- `DATADOG_EMBED_BASE_URL`: the HTTPS base URL shown for the secure share. Datadog
  serves it from the site's sharing host under `/sb/secure-embed/`, for example
  `https://p.datadoghq.com/sb/secure-embed/<share id>` for `datadoghq.com` or
  `https://p.us3.datadoghq.com/sb/secure-embed/<share id>` for `us3.datadoghq.com`.
  Users and Backoffice reject any other host or path, plus any token, query,
  fragment or embedded credentials.
- `DATADOG_EMBED_CREDENTIAL`: the credential displayed when that secure share is
  created. Configure both values together or leave both blank.

These two settings are independent from the intake API key. No Datadog application
key, API key or embed credential belongs in `VITE_*`, client source, logs or browser
storage. Backoffice receives only a fresh short-lived signed URL through its staff API.
Shared embeds have their own preset time controls; custom Backoffice dates govern the
three exact totals. Existing provider sessions remain governed by Datadog.

Provider references: [historical ingestion](https://docs.datadoghq.com/metrics/custom_metrics/historical_metrics/),
[secure embeds](https://docs.datadoghq.com/dashboards/sharing/secure_embedded_dashboards/?code-lang=go),
[shared dashboard controls](https://docs.datadoghq.com/dashboards/sharing/shared_dashboards/).

## Migrations, rollout and rollback

Apply **one** Users migration (`0006_global_activity_metrics`) and **one** Communications
migration (`0005_global_message_metrics`), after draining older processes and before
starting the compatible images. Users adds activity/coverage tables plus a sign-in
creation index and minimum runtime grants. Communications adds strict daily-counter
and coverage collections using their built-in unique `_id` indexes. Reconcile the
Infra-owned MongoDB scoped runtime role before starting the new Communications
image: it needs find/insert/update on daily counters and find-only on coverage.
The role deliberately cannot remove aggregate history or rewrite coverage. Readiness requires
the new schemas and stored coverage. Servers, Backoffice and Infra add **zero** migrations.

Coverage starts at each migration's stored cutover; it is not backfilled or reset by
restarts, export failures or provider configuration changes. Preserve metric history
and prefer forward repair. Users deliberately refuses a destructive schema downgrade;
Communications retains its forward-only migration runner. Disabling Datadog requires
only blanking its optional credentials and restarting; it does not change history.

## Verification

From the Infra issue worktree, with Docker and the sibling sources available:

```bash
bash scripts/assert-global-metrics.sh
```

It builds current issue sources, creates isolated databases and keys, and checks
exact counts and duplicate sends through Gateway, suspension/deletion retention,
forged identity, non-staff/anonymous access, current staff changes and session
revocation/suspension. Only its own containers/volumes are removed. Root workspace
and test env file may be passed as its first two arguments. Do not supply production
settings. The default file is `.env.test.example`, never the ignored deployment file.

For browser review, run `METRICS_TEST_REVIEW=1 bash scripts/assert-global-metrics.sh`.
Open `http://localhost:5173` and sign in with disposable `staff-metrics@example.com`
or `member-metrics@example.com`, password `Metrics test password 123`. Inspect
Metrics, presets/custom dates, UTC coverage, keyboard controls and logout. Enter
in the runner removes the fixture. A live embed needs the team's actual secure-share
configuration; deterministic signing, disabled state, payloads, outages and cancellation
are exercised without provider access in the owner suites.

The MongoDB container requires a compatible host kernel; see
[local infrastructure](../local-infrastructure.md#mongodb-host-compatibility-in-ci).
An already isolated, authenticated compatible-kernel VM may be selected using
`METRICS_TEST_MONGO_PROXY_TARGET=HOST:PORT` and its test admin credential. The fixture
uses fresh database/user names and direct replica-set connections through a TCP-only
adapter. The VM and its data must be disposable; the runner owns only its containers.
