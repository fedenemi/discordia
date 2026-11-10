#!/usr/bin/env bash
# Own a disposable Users/Gateway/two-instance presence stack and temporary credentials.
set -Eeuo pipefail
umask 077
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
infra="$(cd "${DISCORDIA_INFRA_ROOT:-$repo/../discordia-infra}" && pwd)"
temporary="$(mktemp -d "${TMPDIR:-/tmp}/discordia-presence.XXXXXX")"
project="discordia-presence-${temporary##*.}"
project=${project,,}
export COMPOSE_BAKE=false COMPOSE_PROJECT_NAME="$project"
export USERS_AUTH_PRIVATE_KEY_PATH="$temporary/keys/private.pem"
export USERS_AUTH_PUBLIC_KEY_PATH="$temporary/keys/public.pem"
export COMMUNICATIONS_MONGODB_KEYFILE_PATH="$temporary/communications.key"
compose=(docker compose --project-name "$project" --env-file "$infra/.env.test.example"
  -f "$infra/compose.test.yaml" -f "$repo/tests/integration/direct-stack.compose.yaml"
  -f "$repo/tests/integration/presence-stack.compose.yaml")
stage=prepare
cleanup() {
  local result=$?
  if (( result != 0 )); then
    echo "Presence flow failed during $stage; private logs: $temporary" >&2
    "${compose[@]}" logs --no-color >"$temporary/services.log" 2>&1 || true
  fi
  "${compose[@]}" unpause rabbitmq-test >"$temporary/unpause.log" 2>&1 || true
  "${compose[@]}" down --remove-orphans >"$temporary/cleanup.log" 2>&1 || true
  if (( result == 0 )); then rm -rf -- "$temporary"; fi
  return "$result"
}
trap cleanup EXIT
bash "$infra/scripts/prepare-users-auth-keypair.sh" generate "$temporary/keys" >/dev/null
bash "$infra/database-init/mongodb/prepare-keyfile.sh" generate "$temporary/communications.key" >/dev/null
stage=build
for service in users communications gateway; do
  "${compose[@]}" build "$service" >>"$temporary/startup.log" 2>&1
done
stage=startup
"${compose[@]}" up --detach --no-build --wait users communications >>"$temporary/startup.log" 2>&1
"${compose[@]}" up --detach --no-build --wait communications-replica >>"$temporary/startup.log" 2>&1
"${compose[@]}" up --detach --no-build --wait gateway >>"$temporary/startup.log" 2>&1
stage=probe
mkdir "$temporary/state"
chmod 0777 "$temporary/state"
"${compose[@]}" run --rm --no-deps -T --entrypoint python \
  --volume "$repo/tests/integration:/presence-support:ro" \
  --volume "$temporary/state:/presence-state" communications \
  /presence-support/presence_flow_probe.py >"$temporary/probe.log" 2>&1 &
probe_pid=$!
for event in pause-broker resume-broker kill-primary; do
  stage="$event"
  for (( attempt=0; attempt<120; attempt++ )); do
    [[ -f "$temporary/state/$event" ]] && break
    if ! kill -0 "$probe_pid" 2>/dev/null; then wait "$probe_pid"; exit 1; fi
    sleep 0.5
  done
  test -f "$temporary/state/$event"
  case "$event" in
    pause-broker) "${compose[@]}" pause rabbitmq-test >>"$temporary/fault.log" 2>&1 ;;
    resume-broker) "${compose[@]}" unpause rabbitmq-test >>"$temporary/fault.log" 2>&1 ;;
    kill-primary) docker kill -s SIGKILL "$project-communications-1" >>"$temporary/fault.log" 2>&1 ;;
  esac
  touch "$temporary/state/$event-done"
done
stage=verification
wait "$probe_pid"
cat "$temporary/probe.log"
