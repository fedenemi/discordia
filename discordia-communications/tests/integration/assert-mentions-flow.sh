#!/usr/bin/env bash
# Run real Servers, Gateway, MongoDB and RabbitMQ in an isolated Compose project.
# Verifies the end-to-end /ws -> Servers (DIS-366) -> MongoDB -> RabbitMQ mentions flow.
set -Eeuo pipefail
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
infra="$(cd "$repo/../discordia-infra" && pwd)"
temporary="$(mktemp -d /tmp/discordia-mentions.XXXXXX)"
project="discordia-mentions-$$"
export COMPOSE_BAKE=false
export COMMUNICATIONS_MONGODB_KEYFILE_PATH="$temporary/communications.key"
export USERS_AUTH_PRIVATE_KEY_PATH="$temporary/keys/private.pem"
export USERS_AUTH_PUBLIC_KEY_PATH="$temporary/keys/public.pem"
compose=(docker compose --project-name "$project" --env-file "$infra/.env.test.example"
  -f "$infra/compose.test.yaml" -f "$repo/tests/integration/voice-stack.compose.yaml"
  -f "$repo/tests/integration/search-stack.compose.yaml"
  -f "$repo/tests/integration/mentions-stack.compose.yaml")
cleanup() {
  local result=$?
  if (( result != 0 )); then
    test ! -f "$temporary/probe.log" || tail -n 25 "$temporary/probe.log" >&2
    "${compose[@]}" logs --no-color --tail 100 notifications servers communications >"$temporary/services.log" 2>&1 || true
    echo "Mentions runtime failed; startup log: $temporary/startup.log" >&2
  fi
  "${compose[@]}" down --volumes --remove-orphans >"$temporary/cleanup.log" 2>&1 || true
  if (( result == 0 )); then rm -rf -- "$temporary"; fi
  return "$result"
}
trap cleanup EXIT
mkdir "$temporary/state"
chmod 777 "$temporary/state"
bash "$infra/database-init/mongodb/prepare-keyfile.sh" generate "$temporary/communications.key" >/dev/null
bash "$infra/scripts/prepare-users-auth-keypair.sh" generate "$temporary/keys" >/dev/null
"${compose[@]}" up --detach --build --wait rabbitmq-test users servers notifications communications communications-replica >"$temporary/startup.log" 2>&1
"${compose[@]}" up --detach --build --wait --no-deps gateway >>"$temporary/startup.log" 2>&1
"${compose[@]}" run --rm --no-deps -T --entrypoint python \
  --volume "$repo/tests/integration:/search-support:ro" --volume "$temporary/state:/probe-state" \
  communications /search-support/mentions_flow_probe.py >"$temporary/probe.log" 2>&1 &
probe_pid=$!
for marker in stop-servers restart-servers; do
  for (( attempt=0; attempt<450; attempt++ )); do
    test ! -f "$temporary/state/$marker" || break
    kill -0 "$probe_pid" 2>/dev/null || { wait "$probe_pid"; exit 1; }
    sleep 0.2
  done
  test -f "$temporary/state/$marker"
  if [[ "$marker" == stop-servers ]]; then
    "${compose[@]}" stop servers >>"$temporary/startup.log" 2>&1
  else
    "${compose[@]}" up --detach --no-build --no-deps --wait servers >>"$temporary/startup.log" 2>&1
  fi
  touch "$temporary/state/$marker-continue"
done
wait "$probe_pid"
cat "$temporary/probe.log"
