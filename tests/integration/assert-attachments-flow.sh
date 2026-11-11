#!/usr/bin/env bash
# Run private attachments against disposable real services, never development volumes.
set -Eeuo pipefail
umask 077
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
infra="$(cd "${DISCORDIA_INFRA_ROOT:-$repo/../discordia-infra}" && pwd)"
temporary="$(mktemp -d /tmp/discordia-attachments.XXXXXX)"
export COMPOSE_PROJECT_NAME="discordia-attachments-${temporary##*.}"
COMPOSE_PROJECT_NAME=${COMPOSE_PROJECT_NAME,,}
export COMPOSE_BAKE=false
export COMMUNICATIONS_MONGODB_KEYFILE_PATH="$temporary/communications.key"
export USERS_AUTH_PRIVATE_KEY_PATH="$temporary/keys/private.pem"
export USERS_AUTH_PUBLIC_KEY_PATH="$temporary/keys/public.pem"
compose=(docker compose --project-name "$COMPOSE_PROJECT_NAME" --env-file "$infra/.env.test.example"
  -f "$infra/compose.test.yaml" -f "$repo/tests/integration/voice-stack.compose.yaml"
  -f "$repo/tests/integration/search-stack.compose.yaml"
  -f "$repo/tests/integration/attachments-stack.compose.yaml")
stage=prepare
cleanup() {
  local result=$?
  if (( result != 0 )); then
    echo "Attachment flow failed during $stage; private logs: $temporary" >&2
    "${compose[@]}" logs --no-color >"$temporary/services.log" 2>&1 || true
    tail -n 15 "$temporary/probe.log" 2>/dev/null || true
  fi
  "${compose[@]}" down --remove-orphans >"$temporary/cleanup.log" 2>&1 || true
  if (( result == 0 )); then rm -rf -- "$temporary"; fi
  return "$result"
}
trap cleanup EXIT
bash "$infra/database-init/mongodb/prepare-keyfile.sh" generate "$temporary/communications.key" >/dev/null
bash "$infra/scripts/prepare-users-auth-keypair.sh" generate "$temporary/keys" >/dev/null
stage=build
for service in users servers communications gateway cdn; do
  "${compose[@]}" build "$service" >>"$temporary/startup.log" 2>&1
done
stage=startup
"${compose[@]}" up --detach --no-build --wait users servers communications communications-replica \
  >>"$temporary/startup.log" 2>&1
"${compose[@]}" up --detach --no-build --no-deps --wait gateway >>"$temporary/startup.log" 2>&1
stage=probe
mkdir "$temporary/state"
chmod 0777 "$temporary/state"
"${compose[@]}" run --rm --no-deps -T --env PYTHONPATH=/app --entrypoint python \
  --volume "$repo/tests/integration:/attachments-support:ro" \
  --volume "$temporary/state:/attachments-state" \
  communications /attachments-support/attachments_flow_probe.py >"$temporary/probe.log" 2>&1 &
probe_pid=$!
for event in stop-cdn restart-cdn; do
  for (( attempt=0; attempt<300; attempt++ )); do
    [[ -f "$temporary/state/$event" ]] && break
    if ! kill -0 "$probe_pid" 2>/dev/null; then wait "$probe_pid"; exit 1; fi
    sleep .2
  done
  test -f "$temporary/state/$event"
  if [[ "$event" == stop-cdn ]]; then
    "${compose[@]}" stop cdn >>"$temporary/startup.log" 2>&1
  else
    "${compose[@]}" up --detach --no-build --no-deps --wait cdn >>"$temporary/startup.log" 2>&1
  fi
  touch "$temporary/state/$event-done"
done
wait "$probe_pid"
cat "$temporary/probe.log"
