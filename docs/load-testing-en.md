> English translation of [`load-testing.md`](load-testing.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# Load and stress testing

`scripts/run-load-test.sh` runs the k6 scenario in `tests/load/chat-load.js`
against one disposable Compose project built from `compose.test.yaml`: Kong,
Users, Servers, Notifications, two Communications processes and their data
stores. k6 reaches the system only through Gateway.

Every figure below was measured on 2026-12-04 on **one developer laptop with
every service, every database, RabbitMQ and the load generator sharing the same
Docker engine**. The figures compare runs on that machine and show where this
stack saturates first. They are not production capacity figures: the deployed
system has different hardware, network distances and managed data stores, and
was not tested.

## Run it

Requirements: Docker Compose, `bash`, `jq`, `python3`, and the Users, Servers,
Communications, Notifications and Gateway repositories checked out beside this
one (the Compose build contexts are `../discordia-*`).

```bash
# Smoke: 4 pairs, one 20-second stage.
bash scripts/run-load-test.sh .env.test.example compose.test.yaml /tmp/discordia-load/smoke

# Load profile.
LOAD_PAIRS=20 LOAD_STAGES=30:0.5:10,120:0.5:10 \
  bash scripts/run-load-test.sh .env.test.example compose.test.yaml /tmp/discordia-load/load

# Stress profile, full ramp.
LOAD_PAIRS=20 LOAD_STAGES=30:0.5:10,45:1:20,45:1.5:30,45:2:40,45:3:50,45:4:60 \
  bash scripts/run-load-test.sh .env.test.example compose.test.yaml /tmp/discordia-load/stress

# Stress profile that stops at the first stage that breaks a limit.
LOAD_ABORT_ON_FAIL=1 LOAD_PAIRS=20 LOAD_STAGES=30:0.5:10,45:1:20,45:1.5:30,45:2:40,45:3:50,45:4:60 \
  bash scripts/run-load-test.sh .env.test.example compose.test.yaml /tmp/discordia-load/stress-abort
```

The runner creates its own Compose project (`discordia-load-<pid>`), temporary
signing keys and MongoDB key file, and removes the project, its volumes and the
temporary files on exit, also after a failure. It publishes no fixed host port
(every host-port variable of `compose.test.yaml` is set to `0`), so it can run
beside other Compose projects, and it never addresses another project.

Exit status: `0` when every threshold held, `99` when k6 reports a crossed
threshold, another non-zero status when the stack, the run or the
cross-instance check failed. The results directory then holds:

| File | Content |
| --- | --- |
| `summary.json` | k6 `--summary-export`: every metric, per stage, with threshold results |
| `k6-output.txt` | k6 console output, including the text of error frames |
| `run-info.json` | Start time, CPU model, Docker CPUs and memory, image IDs, source revisions, `LOAD_*` settings |
| `topology.json` | Pairs whose two sockets sit on different Communications processes, and pairs that do not |
| `container-stats.jsonl`, `container-stats-summary.json` | `docker stats` samples and their per-container average and maximum |
| `service-logs.txt` | Compose logs of the whole project; the accounts in them are synthetic |

### Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `LOAD_PAIRS` | `4` | Chat virtual users. Each is two accounts in their own server |
| `LOAD_STAGES` | `20:1:2` | Comma-separated `seconds:messages per second per pair:login virtual users` |
| `LOAD_ABORT_ON_FAIL` | unset | `1` stops the run at the first crossed latency, error or loss limit after the first stage |
| `LOAD_HISTORY_INTERVAL_SECONDS` | `2` | Pause between history reads of one pair |
| `LOAD_LOGIN_INTERVAL_SECONDS` | `10` | Pause between logins of one login virtual user |
| `LOAD_DELIVERY_TIMEOUT_MS` | `5000` | A message not received within this time counts as lost |
| `LOAD_LOGIN_P95_MS` | `1500` | Limit for login p95 |
| `LOAD_HISTORY_P95_MS`, `LOAD_ACK_P95_MS`, `LOAD_DELIVERY_P95_MS` | `500` | Limits for history, send acknowledgement and cross-instance delivery p95 |
| `LOAD_ERROR_RATE` | `0.01` | Limit for failed HTTP requests per endpoint and for lost messages |
| `LOAD_SOURCE_IPS` | `250` | Source addresses prepared for virtual users |
| `LOAD_PREP_STAGGER_MS`, `LOAD_PREP_MARGIN_SECONDS`, `LOAD_CONNECT_SLOT_MS` | `250`, `15`, `500` | Pacing of the preparation phase |
| `LOAD_STATS_INTERVAL_SECONDS` | `5` | Pause between `docker stats` samples |
| `LOAD_K6_IMAGE` | `grafana/k6:2.4.0` | Load generator image |
| `LOAD_SERVERS_DATABASE_POOL_SIZE`, `LOAD_SERVERS_DATABASE_MAX_OVERFLOW` | `5`, `5` | Servers connection pool in the load project only (Servers' own defaults) |
| `LOAD_ACCOUNT_PASSWORD` | built in | Password of the synthetic accounts |

The limits are the working targets of this scenario. The project has no agreed
latency objectives yet; when it does, set them through these variables.

## Scenario

One k6 run holds three scenarios.

- **chat** — each virtual user is a pair of accounts. It registers both, creates
  a server, invites and joins the second account, and opens one WebSocket per
  account, all through the public API. During the stages the first account sends
  `send_message` frames at the stage rate, the second receives them, and the pair
  reads `GET /api/v1/messages/channels/{channel_id}?limit=50` every
  `LOAD_HISTORY_INTERVAL_SECONDS`.
- **login** — virtual users that repeat `POST /api/v1/users/sessions` with a
  password every `LOAD_LOGIN_INTERVAL_SECONDS`.
- **edge_limit** — after the stages, one virtual user sends 21 logins back to
  back to record the Gateway login limit.

Measured: requests and failures per endpoint and stage, p50/p95/p99 per
endpoint, time from `send_message` to `message_ack`
(`ws_send_ack_duration`), time from `send_message` to `message_created` on the
receiver's socket (`ws_delivery_cross_instance_duration`) and on the sender's
own socket (`ws_delivery_same_instance_duration`), lost messages, error frames
and unexpected socket closes. Sender and receiver clocks are the same k6
process.

The first stage is a warm-up: it is measured and judged, but with
`LOAD_ABORT_ON_FAIL=1` it never stops the run.

### Rate limits are kept, not bypassed

Gateway limits requests per client address: 10 logins per minute, 10
registrations per minute, and 120 requests per minute for each service
(`discordia-gateway/config/kong.yaml`). The load project uses that file
unchanged. A load generator behind one address would be throttled as a single
client, so the runner adds one address per virtual user to the k6 container
(taken from the top of the project subnet; this needs `NET_ADMIN` in that
container only) and k6 binds each virtual user to its own (`--local-ips`).

Each simulated client therefore stays under the limits like a real one: a login
virtual user signs in 6 times per minute, a pair reads history 30 times per
minute. Any `429` on these paced requests is counted in
`rate_limited_responses`, and one such response fails the run. In all runs below
that count was 0.

The limit itself is measured by `edge_limit`. In the load run: 21 back-to-back
logins from one address, 10 accepted, 11 answered `429`, `RateLimit-Limit`
header `10`. With `LOAD_ABORT_ON_FAIL=1` an aborted run never reaches this
probe, so its two thresholds are reported as crossed.

### Sender and receiver on different instances

Kong balances `/ws` handshakes round robin over `communications` and
`communications-replica` and runs one worker in the test stack. Each pair opens
its two sockets back to back in a time slot of its own, before any other
traffic reaches that upstream. The runner then proves the placement instead of
assuming it: each Communications process binds one queue per subscribed channel
on the RabbitMQ realtime exchange, so a channel with two subscribed sockets has
two bindings only when the sockets sit on different processes. The run fails
unless every pair has two. In every run below `topology.json` reported all pairs
as cross-instance and none as same-instance.

## Environment of the recorded runs

| Item | Value |
| --- | --- |
| CPU | Intel Core i9-14900HX, 32 logical CPUs visible to Docker |
| Docker | Docker Desktop, engine 29.9.3, 16,610,701,312 bytes of memory |
| Load generator | `grafana/k6:2.4.0`, image `sha256:d41bb79cd8de` |
| discordia-users | `87524b24fd99b2e947e6990f851e04a74a59cba9` |
| discordia-servers | `ffe59fcaf11c70b5e3f9ce3aa1a6d4ab8e267d89` |
| discordia-communications | `2be0d22e182315d4b489c73af5813ec05318e59e` |
| discordia-notifications | `cd012c34ac6ab17d43535a5fb0cc42c4c7130bf3` |
| discordia-gateway | `3a79764c64c443cdef70672efa237c76eddcfbc7` |
| discordia-infra | `97d51452c567e8dfe72282dd9400a382b2ea3333` plus this change |

Service images were built from those revisions by the runner at the start of
each run. Each service ran as one process; Communications ran as two.

## Results

Times are milliseconds, shown as p50 / p95 / p99. "Lost" is the share of sent
messages not received by the other account within 5 seconds.

### Load profile

Command: the load profile above. Started 2026-12-04T17:04:38Z. 20 pairs (40
accounts, 40 sockets), 10 login virtual users, 20 of 20 pairs cross-instance.
**Exit 0: every threshold held.**

| Stage | Messages sent / delivered | Lost | Send to ack | Cross-instance delivery | History reads | History | Logins | Login |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1, warm-up, 30 s | 308 / 308 | 0% | 44 / 206 / 259 | 69 / 236 / 301 | 303, 0 failed | 28 / 56 / 147 | 33, 0 failed | 70 / 93 / 97 |
| 2, 120 s | 1,191 / 1,190 | 0.08% | 49 / 184 / 357 | 75 / 217 / 384 | 1,197, 0 failed | 33 / 70 / 144 | 122, 0 failed | 79 / 107 / 118 |

Stage 2 is 9.9 messages, 10.0 history reads and 1.0 logins per second. Over the
whole run: same-instance delivery 74 / 228 / 332, WebSocket handshake to
`connected` 8.5 / 35 / 44, registration (51 requests) 745 / 3,569 / 4,006, no
rate-limited response, no unexpected close. The one lost message was rejected
with an error frame (bottleneck 3).

| Container | CPU average | CPU maximum | Memory maximum |
| --- | --- | --- | --- |
| servers | 42% | 110% | 104 MiB |
| communications-replica | 37% | 62% | 90 MiB |
| communications-db-test | 34% | 92% | 502 MiB |
| users | 28% | 79% | 146 MiB |
| communications | 25% | 46% | 89 MiB |

100% is one CPU. The samples cover the whole run, preparation included.

### Stress profile

Command: the full-ramp stress profile above. Started 2026-12-04T16:58:28Z. 20
pairs, 20 of 20 cross-instance, six stages that raise the per-pair message rate
and the login virtual users; history stays at one read per pair every 2 seconds.
**Exit 99.**

| Stage | Target msg/s | Sent / delivered | Lost | Send to ack | Cross-instance delivery | History | Logins | Login |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1, warm-up | 10 | 306 / 306 | 0% | 47 / 230 / 388 | 71 / 300 / 446 | 27 / 57 / 108 | 32 | 66 / 98 / 107 |
| 2 | 20 | 888 / 885 | 0.3% | 147 / **529** / 734 | 206 / **659** / 845 | 63 / 265 / 374 | 97 | 81 / 130 / 154 |
| 3 | 30 | 1,344 / 778 | **42.1%** | 2,189 / 5,229 / 5,651 | 2,344 / 5,146 / 5,665 | 316 / **814** / 1,197 | 139 | 76 / 103 / 110 |
| 4 | 40 | 1,796 / 6 | 99.7% | 4,839 / 5,602 / 5,728 | 5,095 / 5,347 / 5,410 | 341 / 791 / 1,041 | 185 | 77 / 118 / 194 |
| 5 | 60 | 1,885 / 0 | 100% | none within 5 s | none within 5 s | 250 / 658 / 911 | 231 | 84 / 118 / 175 |
| 6 | 80 | 578 / 184 | 68.2% | 43 / 4,799 / 5,475 | 68 / 4,828 / 5,506 | 77 / 273 / 304 | 269 | 78 / 118 / 164 |

**First threshold to break: send-to-ack p95 and cross-instance delivery p95 in
stage 2, at 20 messages per second.** Loss and history latency break one stage
later. No history read and no login failed in any stage, and login latency never
approached its limit at up to 6 logins per second. From stage 5 on fewer
messages are sent than the target because sockets had been closed: k6 counted 18
unexpected closes and Kong logged 15 upstream connection resets on `/ws`. 57
sends were rejected with an error frame (bottleneck 3).

The same profile was run three more times:

| Run | Stage 2 ack p95 | Stage 2 delivery p95 | Stage 2 lost | Stage 3 lost | Error frames |
| --- | --- | --- | --- | --- | --- |
| Full ramp, 16:43:16Z | 742 | 921 | 2.3% | 74.1% | 85 |
| Full ramp, 16:58:28Z (table above) | 529 | 659 | 0.3% | 42.1% | 57 |
| Full ramp, Servers pool 20 + 20, 16:52:06Z | 287 | 339 | 0.2% | 42.6% | 22 |
| `LOAD_ABORT_ON_FAIL=1`, 16:49:58Z | stopped in stage 2 | | | | 0 |

The aborting run stopped in the first seconds of stage 2 on the same two
thresholds (ack p95 619, delivery p95 714 over the 27 messages sent by then), so
its figures rest on few samples; the full ramps are the reference.

| Container (16:58:28Z run) | CPU average | CPU maximum | Memory maximum |
| --- | --- | --- | --- |
| users | 93% | 277% | 159 MiB |
| servers | 83% | 138% | 139 MiB |
| communications-replica | 51% | 101% | 91 MiB |
| communications-db-test | 50% | 107% | 579 MiB |
| communications | 24% | 52% | 91 MiB |

## Bottlenecks

1. **Servers answers every message and every history read, in one process.**
   The Servers access log of the load run holds 6,035
   `POST /internal/v1/channel-access-decisions` and 1,499
   `GET /internal/v1/servers/{id}/forbidden-words` for 1,499 messages, 1,500
   history reads and 40 subscriptions: about three access decisions and one
   forbidden-words read per message, one decision per history read, none of
   them cached by Communications. In the stress run Servers handled about 50 of
   these calls per second in stage 1 and about 90 in stage 2, then stayed
   between 103 and 113 per second through stages 3 to 5 although the offered
   message rate kept rising. Its CPU passed 100% during stage 2 and then stayed
   between 92% and 138% (one Uvicorn process). Messages queue behind it: acknowledgements take
   seconds and then exceed the 5-second delivery window. This is what breaks
   first.
2. **Past that point the failure spreads to reads.** In an exploratory run
   with more concurrency (50 pairs, 1 message per second per pair, history every
   second, 25 login users; 2026-12-04T16:14:09Z, made with an earlier revision
   of this scenario) Servers logged 1,123 errors caused by
   `QueuePool limit of size 5 overflow 5 reached, connection timed out, timeout 5.00`,
   Communications logged 1,844 `Failed to query Servers channel access:
   ReadTimeout`, and exactly 1,844 of 2,808 history reads returned `403`:
   Communications treats an unanswered access question as a refusal. 17 of
   2,816 messages were delivered within 5 seconds. With 20 pairs the pool was
   never exhausted (0 such errors in every run above).
3. **Sends rejected under concurrency.** Communications answered some sends
   with the error frame `validation_error (Failed to allocate sequence for
   channel … after 5 attempts)`: 1 of 1,499 sends in the load run, 57 and 85 in
   the full stress ramps. The transaction of such a send did not commit. The send transaction
   (`discordia-communications/app/modules/messages/repository.py`) retries five
   times; in the same transaction `metrics.py` increments one per-day document
   shared by the whole platform and one per server. Each pair here writes to its
   own channel, so that shared document is the likely point of contention; the
   runs did not isolate it.
4. **Cold start.** The first requests after start are slow: registration p95
   was 3.0 to 3.6 seconds in the runs above, and the first message of each channel is
   slower than later ones. A run made with 40 pairs at 0.1 messages per second
   per pair (16:40:17Z) had a warm-up ack p95 of 1,525 ms over 135 messages and
   477 ms in the next stage. The warm-up stage exists for this reason.
5. **Login was not a limit in the tested range.** Password verification is the
   reason for the Users CPU peaks (up to 277% in the stress run), but login p95
   stayed under 200 ms with 0 failures at up to 6 logins per second.

Reading the container figures: `rabbitmq-test` shows CPU peaks between 830% and
1,440% in the runs above, at every message rate. Its Compose healthcheck starts
`rabbitmq-diagnostics` every 2 seconds, and the runner polls `rabbitmqctl`
until all pairs are subscribed, before the measured stages. We attribute the
peaks to that tooling starting an Erlang runtime on a 32-CPU machine rather
than to broker load; they still take CPU the services could otherwise use.

## Actions

Taken in this change:

- The scenario, the runner and this record: the project had no load or stress
  test.
- The load profile was sized from the measurements. A first attempt at 50
  pairs collapsed (bottleneck 2); 20 pairs at 10 messages per second is the
  level the stack sustains with every threshold held, so it is the baseline to
  compare later runs against.
- The Servers connection pool was made adjustable for load runs and measured
  at 20 + 20 instead of 5 + 5. In that single run stage 2 held its limits and
  Servers handled about 100 to 120 calls per second, but stage 3 collapsed the
  same way (42.6% lost). The two default runs differ from each other by a
  similar margin, so one run does not establish the gain, and the default was
  left unchanged.
- No service code, Gateway configuration or deployment setting was changed.

Recommended follow-ups, each in its owning repository:

- Communications and Servers: cut the Servers calls on the message path, for
  example one combined decision per message or a short-lived cache of access
  decisions and forbidden words, weighed against how quickly a revoked
  membership must take effect.
- Servers: run more than one worker process or instance, then repeat the stress
  profile to find the next limit.
- Communications: move the per-day counters out of the send transaction, or
  make a failed allocation retryable for the client instead of a
  `validation_error`.
- Communications: decide whether an unreachable Servers should surface as `403`
  on history reads or as a retryable `503`.
- Infra: lengthen the 2-second healthcheck intervals in `compose.test.yaml` for
  load runs, and repeat the default and 20 + 20 pool runs several times each
  before changing the Servers pool anywhere.
- Repeat the profiles against an environment sized like production before
  quoting any capacity figure.

## Why this runs on demand and not in CI

- Its limits are latencies. CI runs on shared `ubuntu-22.04` GitHub runners
  whose CPU is neither fixed nor comparable with the machine above, so the same
  commit would pass or fail by runner. On this laptop two identical stress runs
  already differ by 40% in stage-2 p95.
- A run builds every service image and then loads the stack for about 3.5 to 5
  minutes per profile, inside workflow jobs that are capped at 25 and 30
  minutes.
- A result is only meaningful next to the machine and revisions it came from,
  which is what this document records. Run the load profile before and after a
  change that touches the message path, Gateway limits or the Servers internal
  routes, on the same machine, and update the tables when the numbers move.

## Limits of this test

- One machine, all services co-located, the load generator included.
- Access tokens last 900 seconds and the chat accounts do not renew theirs, so
  the script refuses stage lists longer than about 13 minutes.
- Every pair has its own server and channel. Large channels with many
  subscribers, direct messages, attachments, calls and push notifications are
  not exercised.
- Loss means "not delivered within 5 seconds"; under overload most of those
  messages were late or still queued when their socket closed, and the run does
  not check afterwards which of them were stored.
