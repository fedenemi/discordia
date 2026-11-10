#!/usr/bin/env bash
# Own an isolated real Users/Gateway/two-process DM stack and its temporary keys.
set -Eeuo pipefail
umask 077
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
infra="$(cd "${DISCORDIA_INFRA_ROOT:-$repo/../discordia-infra}" && pwd)"
temporary="$(mktemp -d "${TMPDIR:-/tmp}/discordia-direct.XXXXXX")"
project="discordia-direct-${temporary##*.}"
project=${project,,}
export COMPOSE_BAKE=false
export COMPOSE_PROJECT_NAME="$project"
export USERS_AUTH_PRIVATE_KEY_PATH="$temporary/keys/private.pem"
export USERS_AUTH_PUBLIC_KEY_PATH="$temporary/keys/public.pem"
export COMMUNICATIONS_MONGODB_KEYFILE_PATH="$temporary/communications.key"
compose=(docker compose --project-name "$project" --env-file "$infra/.env.test.example"
  -f "$infra/compose.test.yaml" -f "$repo/tests/integration/direct-stack.compose.yaml")
stage=prepare
probe=direct_flow_probe.py
prefix=dm.user
database_tests=false
full_validation=false
for option in "$@"; do
  case "$option" in
    --database-tests) database_tests=true ;;
    --full-validation) full_validation=true ;;
    --private-calls) probe=private_calls_flow_probe.py; prefix=call.user ;;
    *) echo "Unknown private-flow option" >&2; exit 2 ;;
  esac
done
cleanup() {
  local result=$?
  if (( result != 0 )); then
    echo "DM runtime assertion failed during $stage; private logs: $temporary" >&2
    "${compose[@]}" logs --no-color >"$temporary/services.log" 2>&1 || true
  fi
  if [[ "$prefix" == call.user ]]; then
    "${compose[@]}" unpause rabbitmq-test >"$temporary/unpause.log" 2>&1 || true
  fi
  "${compose[@]}" down --remove-orphans >"$temporary/cleanup.log" 2>&1 || true
  if (( result == 0 )); then rm -rf -- "$temporary"; fi
  return "$result"
}
trap cleanup EXIT
mkdir "$temporary/state"
chmod 0777 "$temporary/state"
bash "$infra/scripts/prepare-users-auth-keypair.sh" generate "$temporary/keys" >/dev/null
bash "$infra/database-init/mongodb/prepare-keyfile.sh" generate "$temporary/communications.key" >/dev/null
stage=build
for service in users communications gateway; do
  "${compose[@]}" build "$service" >>"$temporary/startup.log" 2>&1
done
stage=startup
"${compose[@]}" up --detach --no-build --wait users communications communications-replica \
  >>"$temporary/startup.log" 2>&1
"${compose[@]}" up --detach --no-build --wait gateway >>"$temporary/startup.log" 2>&1
if [[ "$full_validation" == true ]]; then
  stage=repository-validation
  # Keep the mutation tests' explicit isolated-config guard intact.
  cp "$infra/.env.test.example" "$temporary/.env.test"
  # Match CI's database/broker-only environment while the full suite owns its fixtures.
  "${compose[@]}" stop communications communications-replica >>"$temporary/startup.log" 2>&1
  (cd "$repo" && .venv/bin/ruff check . && .venv/bin/ruff format --check . && \
    TEST_DATABASE_ENV_FILE="$temporary/.env.test" RUN_MONGODB_INTEGRATION_TESTS=1 \
    RUN_RABBITMQ_INTEGRATION_TESTS=1 .venv/bin/pytest -W default --cov=app --cov-report=term-missing) \
    >"$temporary/repository-validation.log" 2>&1
  tail -n 2 "$temporary/repository-validation.log"
  "${compose[@]}" up --detach --no-build --wait communications communications-replica \
    >>"$temporary/startup.log" 2>&1
elif [[ "$database_tests" == true ]]; then
  stage=database-tests
  (cd "$repo" && TEST_DATABASE_ENV_FILE="$infra/.env.test.example" \
    RUN_MONGODB_INTEGRATION_TESTS=1 RUN_RABBITMQ_INTEGRATION_TESTS=1 \
    .venv/bin/pytest -q tests/integration/test_mongodb.py \
      tests/integration/test_direct_persistence.py \
      tests/integration/test_direct_fanout.py \
      tests/integration/test_private_call_persistence.py \
      tests/integration/test_private_call_fanout.py) >"$temporary/database-tests.log" 2>&1
  tail -n 2 "$temporary/database-tests.log"
fi
stage=probe
"${compose[@]}" run --rm --no-deps -T --entrypoint python \
  --volume "$repo/tests/integration:/dm-support:ro" \
  --volume "$temporary/state:/dm-state" communications \
  "/dm-support/$probe" >"$temporary/probe.log" 2>&1 &
probe_pid=$!
for (( attempt=0; attempt<120; attempt++ )); do
  if [[ -f "$temporary/state/ready" ]]; then break; fi
  if ! kill -0 "$probe_pid" 2>/dev/null; then wait "$probe_pid"; exit 1; fi
  sleep 0.5
done
test -f "$temporary/state/ready"
user_id=$(cat "$temporary/state/user")
bindings=$("${compose[@]}" exec -T rabbitmq-test rabbitmqctl -q list_bindings source_name routing_key |
  awk -v key="$prefix.$user_id" '$1 == "discordia.realtime.test" && $2 == key { n++ } END { print n+0 }')
test "$bindings" -eq 2
touch "$temporary/state/continue"
if [[ "$prefix" == call.user ]]; then
  while kill -0 "$probe_pid" 2>/dev/null; do
    if [[ -f "$temporary/state/interrupt-broker" && ! -f "$temporary/state/interrupt-broker-done" ]]; then
      "${compose[@]}" pause rabbitmq-test >>"$temporary/broker-control.log" 2>&1
      touch "$temporary/state/interrupt-broker-done"
    fi
    if [[ -f "$temporary/state/recover-broker" && ! -f "$temporary/state/recover-broker-done" ]]; then
      "${compose[@]}" unpause rabbitmq-test >>"$temporary/broker-control.log" 2>&1
      touch "$temporary/state/recover-broker-done"
    fi
    sleep 0.5
  done
fi
wait "$probe_pid"
cat "$temporary/probe.log"
echo "Private runtime: two $prefix broker bindings and authenticated flow passed."
