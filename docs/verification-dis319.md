# DIS-319 implementation and verification

Implementation and local functional verification are complete on `feature/DIS-319`.
The branch preserves the original published Communications DIS-305 history at
`7e2bdf31dabd33ecd7bef13d319d55b0ce2cdeff`. No commit, push, pull request,
deployment or Linear update was performed.

## Implemented behavior

Communications now owns strict, additive settings subscriptions over the existing
Gateway socket, with 100-ID batches and 500 active/pending scopes. It rechecks
current membership/incarnation and lifecycle fences, serializes ready before
coalesced revision notices, bounds provider admission to eight calls, and retires
late results. Existing per-instance durable queues deliver settings events with
retry and metadata-only poison handling. Consumer loss, blocked writes and
lifecycle cleanup invalidate affected baselines safely. The tests, existing CI
fanout gate, runtime runner and owning protocol/architecture documentation are
updated. Server deletion preserves unrelated settings and navigation watches.

## Validation

All commands below completed with exit **0**:

| Command / case | Result |
| --- | --- |
| `uv sync --locked --all-groups` and `uv lock --check` | Existing dependencies and lock verified; no new dependency |
| `uv run ruff check .` and `uv run ruff format --check .` | Passed, including the final probe extensions |
| `uv run pytest -W default --cov=app --cov-report=term-missing` | 673 passed; 81 environment-gated cases skipped; 83% coverage |
| `TEST_DATABASE_ENV_FILE=/tmp/dis319-test-config/.env.test RUN_RABBITMQ_INTEGRATION_TESTS=1 RUN_MONGODB_INTEGRATION_TESTS=1 uv run pytest -W default -o faulthandler_timeout=60 tests/integration` | All 81 isolated RabbitMQ/MongoDB cases passed |
| Focused deletion/navigation regression pass | 29 passed, including preservation of unrelated scopes |
| `docker build --tag discordia-dis319-communications:validation .` | Final implementation image built after the user's environment restart |
| `docker image inspect --format '{{.Config.User}}' discordia-dis319-communications:validation` | Runtime user is `app` |
| Runtime image command `! command -v pytest >/dev/null && ! command -v ruff >/dev/null` | Development tools are absent |
| `DOCKER_CONFIG=/tmp/dis319-docker-config bash scripts/assert-settings-live.sh /mnt/d/repos/discordia/discordia-infra /mnt/d/repos/discordia/discordia-worktrees/DIS-305/discordia-servers` | Full post-restart proof passed: both instances, opened/unopened server saves, HTTP readback, denied scopes, reconnect, ban eviction, post-ban re-admission and owner re-admission |
| `bash -n scripts/assert-settings-live.sh` and source-size inspection | Passed |
| WSL `git diff --check` | Passed again after environment recovery |

The full unit/integration passes preceded the environment restart; product behavior
has not changed since. Quality, image and complete Gateway proof were repeated
after restart. The integration suite retains one existing unread-test
`ResourceWarning` for an unclosed `StreamWriter`; its 4,096-publication case also
emitted a faulthandler diagnostic and completed successfully. No warning was hidden.
The test database was initialized with its three existing migrations before the
successful full integration run; no new migration was introduced.

## Durable runtime evidence

[Raw protocol controls and exact service revisions](evidence/dis319-runtime.json)
retain the 14 safe controls from the successful post-restart proof, source and
image fingerprints, and the assertions exercised. No credentials, names, grants
or image bytes are included. The current application source was verified to match
that passing proof exactly:

`1466e597594c467688e2c0971079e179e7a5c2ac6dacc2ec0beb149566a1db00`

The fingerprint hashes sorted `app/**/*.py` paths and raw bytes, with each path
followed by a NUL separator. Service revisions and the tested immutable image ID
are recorded in the JSON. This is provider/protocol evidence; Web and
installed-Android editor acceptance remains separate. Remote CI has not run
because publication was not authorized.

## Cleanup and final scope review

Cleanup is complete. The successful fixture cleaned itself up. The old
`discordia-dis319-test` project was removed after checking its exact Docker project
labels, preserving the `discordia-local` and `discordia-dis312` projects.

An unnecessary repeat after docstring-only edits encountered a WSL/Docker stall.
Those edits were reverted; the application fingerprint still matches the passing
proof exactly. On recovery, Docker's label-filtered inventory confirmed no
containers, networks or volumes remained for `discordia-settings-o0wl0m`. After
confirming no processes used its exact path, its remaining private directory
`/tmp/discordia-settings.o0wL0M` was removed. No further full-stack run was needed.

The final WSL Git review confirms `feature/DIS-319`, HEAD at the prerequisite
`7e2bdf31dabd33ecd7bef13d319d55b0ce2cdeff`, no inherited upstream and a passing
`git diff --check`. All 18 changed/new files belong to Communications settings
implementation, regression/integration verification, CI wiring, runtime proof or
owning documentation. No other repository was changed.

## Deployment impact

New environment variables: **None**. New migrations: **Communications 0**.
New runtime dependencies: **None**. Deploy compatible consumers on every instance
before coordinated producer/client rollout. Preserve committed Servers/outbox data
and authoritative HTTP recovery on rollback.
