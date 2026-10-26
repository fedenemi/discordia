#!/usr/bin/env bash
# Prove DIS-88 through the actual owners and Gateway in one disposable test stack.
set -Eeuo pipefail
infra_directory=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
workspace_directory=$(realpath "${1:-$(git -C "$infra_directory" rev-parse --path-format=absolute --git-common-dir)/../..}")
env_file=$(realpath "${2:-$infra_directory/.env.test.example}")
fixture_directory=$(mktemp -d "${TMPDIR:-/tmp}/discordia-metrics.XXXXXX")
umask 077
fixture_id=$$
project="discordia-metrics-$fixture_id"
cleanup() {
  result=$?
  if [[ -n ${review_pid:-} ]]; then
    kill "$review_pid" 2>/dev/null || true
    for _ in {1..20}; do
      kill -0 "$review_pid" 2>/dev/null || break
      sleep 0.1
    done
    kill -KILL "$review_pid" 2>/dev/null || true
    wait "$review_pid" 2>/dev/null || true
  fi
  if [[ $result != 0 ]]; then
    "${compose[@]}" logs --no-color --tail 100 > "$fixture_directory/runtime.log" 2>&1 || true
  fi
  "${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true
  if [[ $result != 0 ]]; then
    echo "Metrics fixture failed; private logs: $fixture_directory" >&2
  else
    rm -rf -- "$fixture_directory"
  fi
  return "$result"
}
export USERS_AUTH_PRIVATE_KEY_PATH="$fixture_directory/keys/private.pem"
export USERS_AUTH_PUBLIC_KEY_PATH="$fixture_directory/keys/public.pem"
export COMMUNICATIONS_MONGODB_KEYFILE_PATH="$fixture_directory/mongodb.key"
# Unique names also isolate an explicitly selected disposable MongoDB VM.
export USERS_DATABASE_NAME="discordia_metrics_users_${fixture_id}_test"
export SERVERS_DATABASE_NAME="discordia_metrics_servers_${fixture_id}_test"
export COMMUNICATIONS_MONGODB_NAME="discordia_metrics_messages_${fixture_id}_test"
export COMMUNICATIONS_MONGODB_AUTH_SOURCE="$COMMUNICATIONS_MONGODB_NAME"
export COMMUNICATIONS_MONGODB_USER="metrics_${fixture_id}_app"
export COMMUNICATIONS_MONGODB_MIGRATION_USER="metrics_${fixture_id}_migration"
export COMMUNICATIONS_MONGODB_RUNTIME_ROLE="metrics_${fixture_id}_runtime"
compose=(docker compose --project-name "$project" --env-file "$env_file" -f "$infra_directory/compose.test.yaml")
optional_services=()
if [[ ${METRICS_TEST_DATADOG_LOCAL:-0} == 1 ]]; then
  export DATADOG_LOCAL_CREDENTIAL
  DATADOG_LOCAL_CREDENTIAL="$(python3 "$infra_directory/scripts/support/prepare-datadog-local.py" "$fixture_directory/datadog-credential")"
  compose+=(-f "$infra_directory/compose.datadog-local.yaml" --profile datadog-local)
  optional_services=(datadog-emulator)
fi
trap cleanup EXIT
bash "$infra_directory/scripts/prepare-users-auth-keypair.sh" generate "$fixture_directory/keys"
bash "$infra_directory/database-init/mongodb/prepare-keyfile.sh" generate "$fixture_directory/mongodb.key"
"${compose[@]}" config --format json > "$fixture_directory/base.json"
python3 "$infra_directory/scripts/support/prepare-metrics-fixture.py" \
  "$fixture_directory/base.json" "$fixture_directory/stack.json" "$infra_directory" "$workspace_directory" "$project"
compose=(docker compose --project-name "$project" -f "$fixture_directory/stack.json")
if [[ ${METRICS_TEST_DATADOG_LOCAL:-0} == 1 ]]; then
  compose+=(--profile datadog-local)
fi
"${compose[@]}" config --quiet
COMPOSE_BAKE=false "${compose[@]}" build users servers communications gateway "${optional_services[@]}" > "$fixture_directory/build.log" 2>&1
"${compose[@]}" up --detach --wait --wait-timeout 180 users servers communications communications-replica gateway "${optional_services[@]}" > "$fixture_directory/start.log" 2>&1
"${compose[@]}" exec -T -e PYTHONPATH=/app -e METRICS_TEST_DATADOG_LOCAL="${METRICS_TEST_DATADOG_LOCAL:-0}" users python /test-support/global-metrics-probe.py
if [[ ${METRICS_TEST_REVIEW:-0} == 1 ]]; then
  python3 - <<'PORTCHECK'
import socket
with socket.socket() as listener:
    try:
        listener.bind(("127.0.0.1", 5173))
    except OSError:
        raise SystemExit("Port 5173 must be free for the disposable Backoffice review.")
PORTCHECK
  backoffice_directory="$infra_directory/../discordia-backoffice"
  gateway_port=$("${compose[@]}" port gateway 8000)
  cd "$backoffice_directory"
  VITE_API_BASE_URL=/api VITE_API_PROXY_TARGET="http://127.0.0.1:${gateway_port##*:}" \
    node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5173 --strictPort > "$fixture_directory/vite.log" 2>&1 &
  review_pid=$!
  echo 'Review Backoffice at http://localhost:5173 with staff-metrics@example.com / Metrics test password 123.'
  read -r -p 'Press Enter after reviewing the disposable fixture. ' || true
fi
