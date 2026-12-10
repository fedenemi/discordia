#!/usr/bin/env bash
set -Eeuo pipefail

env_file=$(realpath "${1:?usage: assert-channel-deletion-flow.sh ENV_FILE COMPOSE_FILE}")
compose_file=$(realpath "${2:?usage: assert-channel-deletion-flow.sh ENV_FILE COMPOSE_FILE}")
script_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
temporary_directory=$(mktemp -d /tmp/discordia-deletion.XXXXXX)
project="discordia-deletion-$$"
stage=setup

# Every dependency lives in this disposable Compose project. The test exchange
# uses the same name as Notifications' fixed contract, but its broker is isolated.
export COMMUNICATIONS_TEST_SERVERS_BASE_URL=http://servers:8000
export COMMUNICATIONS_MONGODB_KEYFILE_PATH="$temporary_directory/communications.key"
export SERVERS_DATABASE_PORT=0
export NOTIFICATIONS_DATABASE_PORT=0
export COMMUNICATIONS_MONGODB_HOST_PORT=0
export RABBITMQ_PORT=0
export NOTIFICATIONS_TEST_HOST_PORT=0
export SMTP_PORT=0
export MAILPIT_UI_PORT=0
compose=(docker compose --project-name "$project" --env-file "$env_file" -f "$compose_file")
notifications_directory=$(realpath "$script_directory/../../discordia-notifications")

test_compose_config=$("${compose[@]}" config --format json)
internal_auth_header=$(jq -er '.services["communications-replica"].environment.INTERNAL_SERVICE_AUTH_HEADER' <<<"$test_compose_config")
internal_credential=$(jq -er '.services["communications-replica"].environment.INTERNAL_SERVICE_CREDENTIAL' <<<"$test_compose_config")
test "$(jq -er '.services.communications.environment.INTERNAL_SERVICE_AUTH_HEADER' <<<"$test_compose_config")" = "$internal_auth_header"
test "$(jq -er '.services.communications.environment.INTERNAL_SERVICE_CREDENTIAL' <<<"$test_compose_config")" = "$internal_credential"
test "$internal_auth_header" = 'X-Service-Authorization'

cleanup() {
  local result=$?
  if (( result != 0 )); then
    echo "Channel deletion assertion failed during: $stage" >&2
    "${compose[@]}" logs --no-color --tail 80 \
      servers communications communications-replica notifications rabbitmq-test >&2 || true
  fi
  "${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true
  rm -rf -- "$temporary_directory"
  return "$result"
}
trap cleanup EXIT

servers_sql() {
  "${compose[@]}" exec -T servers-db-test sh -c \
    'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tA -c "$1"' _ "$1"
}

notifications_sql() {
  "${compose[@]}" exec -T notifications-db-test sh -c \
    'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tA -c "$1"' _ "$1"
}

run_sequence_adapter_check() {
  local test_stage=$1
  (
    cd "$notifications_directory"
    export RUN_COMMUNICATIONS_SEQUENCE_INTEGRATION_TESTS=1
    export COMMUNICATIONS_SEQUENCE_BASE_URL="http://127.0.0.1:$communications_api_port"
    export COMMUNICATIONS_SEQUENCE_TEST_STAGE="$test_stage"
    export COMMUNICATIONS_SEQUENCE_SERVER_ID="$server_id"
    export COMMUNICATIONS_SEQUENCE_CHANNEL_ID="$channel_id"
    export INTERNAL_SERVICE_AUTH_HEADER="$internal_auth_header"
    export INTERNAL_SERVICE_CREDENTIAL="$internal_credential"
    ./gradlew --no-daemon test --rerun-tasks \
      --tests org.discordia.notifications.integration.CommunicationsSequenceContractIntegrationTests
  )
}

bash "$script_directory/../database-init/mongodb/prepare-keyfile.sh" \
  generate "$temporary_directory/communications.key"

stage=start
"${compose[@]}" up --detach --build --wait servers communications-replica
communications_api_binding=$("${compose[@]}" port communications-replica 8000)
communications_api_port=${communications_api_binding##*:}

stage=topology
bindings=$("${compose[@]}" exec -T rabbitmq-test rabbitmqctl -q list_bindings \
  source_name routing_key destination_name)
for destination in discordia.communications.events \
  discordia.notifications.channel-deletion.v1; do
  grep -F "servers.channel_deleted.v1" <<<"$bindings" | grep -F "$destination" >/dev/null
done
for routing_key in communications.channel_history_deleted.v1 \
  notifications.channel_state_deleted.v1; do
  grep -F "$routing_key" <<<"$bindings" | \
    grep -F discordia.servers.channel-deletion-acks.v1 >/dev/null
done

stage=create
created=$("${compose[@]}" exec -T servers python /test-support/channel-deletion-probe.py create)
server_id=$(jq -er .server_id <<<"$created")
channel_id=$(jq -er .channel_id <<<"$created")
membership_id=$(jq -er .membership_id <<<"$created")

stage=seed
"${compose[@]}" exec -T -e "TEST_SERVER_ID=$server_id" -e "TEST_CHANNEL_ID=$channel_id" \
  communications python /test-support/channel-deletion-probe.py seed-message
"${compose[@]}" exec -T notifications-db-test sh -c \
  'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v server_id="$1" -v channel_id="$2" -v membership_id="$3" -v user_id="00000000-0000-4000-8000-000000000061"' \
  _ "$server_id" "$channel_id" "$membership_id" <<'SQL' >/dev/null
INSERT INTO channel_activity(channel_id, server_id, latest_message_sequence, latest_message_at)
VALUES (:'channel_id'::uuid, :'server_id'::uuid, 1, now())
ON CONFLICT DO NOTHING;
INSERT INTO membership_read_scopes(membership_id, server_id, user_id, access_version, changed_at)
VALUES (:'membership_id'::uuid, :'server_id'::uuid, :'user_id'::uuid, 1, now())
ON CONFLICT DO NOTHING;
INSERT INTO channel_reads(membership_id, channel_id, server_id, read_sequence, read_at)
VALUES (:'membership_id'::uuid, :'channel_id'::uuid, :'server_id'::uuid, 1, now())
ON CONFLICT DO NOTHING;
SQL

stage=communications-contract
sequence_body=$(jq -cn --arg server_id "$server_id" --arg channel_id "$channel_id" \
  '{server_id: $server_id, channel_id: $channel_id, sequence: "1"}')
sequence_status=$(curl --noproxy '*' --silent --show-error \
  --output "$temporary_directory/sequence-probe.json" --write-out '%{http_code}' \
  --header "$internal_auth_header: $internal_credential" \
  --header 'Content-Type: application/json' --data "$sequence_body" \
  "http://127.0.0.1:$communications_api_port/internal/v1/channel-sequence-validations")
test "$sequence_status" = 200
test "$(jq -er .committed "$temporary_directory/sequence-probe.json")" = true
run_sequence_adapter_check before-deletion

stage=authorization
"${compose[@]}" exec -T -e "TEST_SERVER_ID=$server_id" -e "TEST_CHANNEL_ID=$channel_id" \
  servers python /test-support/channel-deletion-probe.py deny
test "$(servers_sql "SELECT count(*) FROM channels WHERE id = '$channel_id'")" = 1

stage=delete
"${compose[@]}" exec -T -e "TEST_SERVER_ID=$server_id" -e "TEST_CHANNEL_ID=$channel_id" \
  servers python /test-support/channel-deletion-probe.py delete
test "$(servers_sql "SELECT count(*) FROM channels WHERE id = '$channel_id'")" = 0

stage=acknowledgements
for _ in $(seq 1 60); do
  completed=$(servers_sql "SELECT (messages_purged_at IS NOT NULL AND notifications_purged_at IS NOT NULL) FROM channel_deletions WHERE channel_id = '$channel_id'")
  [[ "$completed" == t ]] && break
  sleep 1
done
test "$completed" = t
test "$(servers_sql "SELECT count(*) FROM community_outbox WHERE event_type = 'servers.channel_deleted.v1' AND payload->>'channel_id' = '$channel_id' AND published_at IS NOT NULL")" = 1

stage=owned-data
test "$(notifications_sql "SELECT is_deleted FROM channel_activity WHERE channel_id = '$channel_id'")" = t
test "$(notifications_sql "SELECT count(*) FROM channel_reads WHERE channel_id = '$channel_id'")" = 0
mongo_state=$("${compose[@]}" exec -T -e "TEST_SERVER_ID=$server_id" -e "TEST_CHANNEL_ID=$channel_id" \
  communications python /test-support/channel-deletion-probe.py check-message)
test "$(jq -er .fenced <<<"$mongo_state")" = true
test "$(jq -er .purged <<<"$mongo_state")" = true
test "$(jq -er .messages <<<"$mongo_state")" = 0

stage=communications-fence-rejection
run_sequence_adapter_check after-deletion

stage=broker-interruption
second=$("${compose[@]}" exec -T servers python /test-support/channel-deletion-probe.py create)
second_server_id=$(jq -er .server_id <<<"$second")
second_channel_id=$(jq -er .channel_id <<<"$second")
"${compose[@]}" stop rabbitmq-test >/dev/null
"${compose[@]}" exec -T -e "TEST_SERVER_ID=$second_server_id" \
  -e "TEST_CHANNEL_ID=$second_channel_id" \
  servers python /test-support/channel-deletion-probe.py delete
test "$(servers_sql "SELECT count(*) FROM channels WHERE id = '$second_channel_id'")" = 0
test "$(servers_sql "SELECT count(*) FROM community_outbox WHERE event_type = 'servers.channel_deleted.v1' AND payload->>'channel_id' = '$second_channel_id' AND published_at IS NULL")" = 1

stage=broker-recovery
"${compose[@]}" up --detach --no-build --wait rabbitmq-test >/dev/null
for _ in $(seq 1 60); do
  recovered=$(servers_sql "SELECT (messages_purged_at IS NOT NULL AND notifications_purged_at IS NOT NULL) FROM channel_deletions WHERE channel_id = '$second_channel_id'")
  [[ "$recovered" == t ]] && break
  sleep 1
done
test "$recovered" = t
test "$(servers_sql "SELECT count(*) FROM community_outbox WHERE event_type = 'servers.channel_deleted.v1' AND payload->>'channel_id' = '$second_channel_id' AND published_at IS NOT NULL")" = 1

echo 'Channel deletion workflow assertions passed.'
