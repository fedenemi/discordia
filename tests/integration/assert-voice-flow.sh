#!/usr/bin/env bash
# Run the real voice control path in an isolated, disposable Compose project.
set -Eeuo pipefail
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
infra="$(cd "${DISCORDIA_INFRA_ROOT:-$repo/../discordia-infra}" && pwd)"
context_root="$(cd "$infra/.." && pwd)"
if [[ ! -d "$context_root/discordia-users" ]]; then
  context_root="$(cd "$infra/../../.." && pwd)"
fi
communications_root="$(cd "${DISCORDIA_COMMUNICATIONS_ROOT:-$repo}" && pwd)"
servers_root="$(cd "${DISCORDIA_SERVERS_ROOT:-$context_root/discordia-servers}" && pwd)"
users_root="$(cd "${DISCORDIA_USERS_ROOT:-$context_root/discordia-users}" && pwd)"
gateway_root="$(cd "${DISCORDIA_GATEWAY_ROOT:-$context_root/discordia-gateway}" && pwd)"
temporary="$(mktemp -d /tmp/discordia-voice.XXXXXX)"
project="discordia-voice-$$"
# Compose's Bake planner panics when this isolated stack builds the primary and
# replica from the same context. The traditional builder still uses BuildKit and
# produces the same images without sharing that planner state.
export COMPOSE_BAKE=false
export COMMUNICATIONS_MONGODB_KEYFILE_PATH="$temporary/communications.key"
mkdir "$temporary/state"
chmod 0777 "$temporary/state"

compose=(docker compose --project-name "$project" --env-file "$infra/.env.test.example"
  -f "$infra/compose.test.yaml" -f "$repo/tests/integration/voice-stack.compose.yaml")
cleanup() {
  local result=$?
  if (( result != 0 )); then
    # The probe emits fixed assertion labels, never credentials or negotiation data.
    test ! -f "$temporary/probe.log" || tail -n 20 "$temporary/probe.log" >&2
    "${compose[@]}" logs --no-color --tail=30 communications-db-test >&2 || true
    "${compose[@]}" logs --no-color --tail=30 communications-db-bootstrap-test >&2 || true
    "${compose[@]}" logs --no-color --tail=30 rabbitmq-test >&2 || true
    "${compose[@]}" logs --no-color --tail=30 servers-db-test servers >&2 || true
    "${compose[@]}" logs --no-color --tail=30 communications communications-replica >&2 || true
    "${compose[@]}" logs --no-color --tail=30 gateway >&2 || true
    echo 'Voice runtime assertion failed; check the reported stage.' >&2
  fi
  "${compose[@]}" down --remove-orphans >/dev/null 2>&1 || true
  rm -rf -- "$temporary"
  return "$result"
}
trap cleanup EXIT
bash "$infra/database-init/mongodb/prepare-keyfile.sh" generate "$temporary/communications.key"
"${compose[@]}" up --detach --build --wait servers communications communications-replica
"${compose[@]}" up --detach --build --wait --no-deps gateway
"${compose[@]}" run --rm --no-deps -T --entrypoint python \
  --volume "$repo/tests/integration:/voice-support:ro" \
  --volume "$temporary/state:/voice-state" communications \
  "/voice-support/${VOICE_FLOW_PROBE:-voice_flow_probe.py}" \
  > "$temporary/probe.log" 2>&1 &
probe_pid=$!
for (( attempt=0; attempt<120; attempt++ )); do
  if [[ -f "$temporary/state/ready" ]]; then break; fi
  if ! kill -0 "$probe_pid" 2>/dev/null; then wait "$probe_pid"; exit 1; fi
  sleep 0.5
done
test -f "$temporary/state/ready"
channel_id=$(cat "$temporary/state/channel")
if [[ "${VOICE_FLOW_PROBE:-}" == 'voice_observers_probe.py' ]]; then
  server_id=$(cat "$temporary/state/server")
  "${compose[@]}" exec -T servers-db-test psql \
    --username discordia_servers_test_admin --dbname discordia_servers_test \
    --set ON_ERROR_STOP=1 --set server_id="$server_id" <<'SQL' >/dev/null
DELETE FROM role_permissions
WHERE role_id = (SELECT default_role_id FROM servers WHERE id = :'server_id')
  AND permission = 'connect_voice';
SQL
fi
bindings=$("${compose[@]}" exec -T rabbitmq-test rabbitmqctl -q list_bindings source_name routing_key | \
  awk -v key="voice.$channel_id" '$1 == "discordia.realtime.test" && $2 == key { count++ } END { print count+0 }')
test "$bindings" -eq 2
permission_bindings=$("${compose[@]}" exec -T rabbitmq-test rabbitmqctl -q list_bindings source_name routing_key | \
  awk '$1 == "discordia.events" && $2 == "servers.permissions_changed.v1" { count++ } END { print count+0 }')
test "$permission_bindings" -eq 2
access_bindings=$("${compose[@]}" exec -T rabbitmq-test rabbitmqctl -q list_bindings source_name routing_key | \
  awk '$1 == "discordia.events" && $2 == "servers.access_changed.v1" { count++ } END { print count+0 }')
test "$access_bindings" -eq 2
touch "$temporary/state/continue"
if [[ "${VOICE_FLOW_PROBE:-}" == 'voice_observers_probe.py' ]]; then
  for (( attempt=0; attempt<120; attempt++ )); do
    [[ ! -f "$temporary/state/revoke" ]] || break
    if ! kill -0 "$probe_pid" 2>/dev/null; then wait "$probe_pid"; exit 1; fi
    sleep 0.5
  done
  test -f "$temporary/state/revoke"
  "${compose[@]}" exec -T servers-db-test psql \
    --username discordia_servers_test_admin --dbname discordia_servers_test \
    --set ON_ERROR_STOP=1 --set server_id="$server_id" <<'SQL' >/dev/null
DELETE FROM role_permissions
WHERE role_id = (SELECT default_role_id FROM servers WHERE id = :'server_id')
  AND permission = 'view_channels';
SQL
  touch "$temporary/state/revoked"
fi
wait "$probe_pid"
cat "$temporary/probe.log"
echo 'Gateway, Servers, two Communications processes and RabbitMQ: passed.'
