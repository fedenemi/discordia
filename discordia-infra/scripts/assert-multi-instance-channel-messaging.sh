#!/usr/bin/env bash
set -Eeuo pipefail

env_file=$(realpath "${1:?usage: assert-multi-instance-channel-messaging.sh ENV_FILE COMPOSE_FILE}")
compose_file=$(realpath "${2:?usage: assert-multi-instance-channel-messaging.sh ENV_FILE COMPOSE_FILE}")
script_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
temporary_directory="$(mktemp -d /tmp/discordia-messaging.XXXXXX)"
state_directory="$temporary_directory/state"
compose_project="discordia-messaging-$$"
stage=setup

mkdir "$state_directory"
chmod 0777 "$state_directory"

export USERS_AUTH_PRIVATE_KEY_PATH="$temporary_directory/keys/private.pem"
export USERS_AUTH_PUBLIC_KEY_PATH="$temporary_directory/keys/public.pem"
export COMMUNICATIONS_MONGODB_KEYFILE_PATH="$temporary_directory/communications.key"
compose=(docker compose --project-name "$compose_project" --env-file "$env_file" -f "$compose_file")

cleanup() {
  local status=$?
  if (( status != 0 )); then
    echo "Multi-instance assertion failed during: $stage" >&2
    test -f "$temporary_directory/probe.log" && sed -n '1,120p' "$temporary_directory/probe.log" >&2
    "${compose[@]}" logs --no-color --tail 100 \
      users gateway communications communications-replica rabbitmq-test >&2 || true
  fi
  "${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true
  rm -rf -- "$temporary_directory"
  return "$status"
}
trap cleanup EXIT

bash "$script_directory/prepare-users-auth-keypair.sh" generate "$temporary_directory/keys"
bash "$script_directory/../database-init/mongodb/prepare-keyfile.sh" \
  generate "$temporary_directory/communications.key"

"${compose[@]}" up --detach --build --wait \
  users communications communications-replica channel-access-test
# Start Kong only after both static upstream target names resolve. This avoids
# turning an orchestration race into a misleading single-instance verification.
"${compose[@]}" up --detach --build --wait gateway
stage=revocation-queues
revocation_queue_count=$("${compose[@]}" exec -T rabbitmq-test \
  rabbitmqctl -q list_queues name durable auto_delete | \
  awk '$1 ~ /^discordia\.communications\.revocations\.(primary|replica)\.test$/ && \
    $2 == "true" && $3 == "false" { count++ } END { print count + 0 }')
test "$revocation_queue_count" = '2'
stage=account-login

password_hash=$("${compose[@]}" run --rm --no-deps --entrypoint python users -c \
  'from argon2 import PasswordHasher; print(PasswordHasher().hash("correct horse battery staple"))')
"${compose[@]}" exec -T users-db-test \
  psql --username "${USERS_DATABASE_ADMIN_USER:-discordia_users_test_admin}" \
  --dbname "${USERS_DATABASE_NAME:-discordia_users_test}" \
  --set password_hash="$password_hash" <<'SQL' >/dev/null
INSERT INTO users (id, email, password_hash, status, is_staff, security_version)
VALUES (
  '00000000-0000-4000-8000-000000000001',
  'messaging-learner@example.test',
  :'password_hash',
  'active',
  false,
  1
), (
  '00000000-0000-4000-8000-000000000010',
  'messaging-staff@example.test',
  :'password_hash',
  'active',
  true,
  1
);
SQL

gateway_url="http://127.0.0.1:${GATEWAY_TEST_HOST_PORT:-18016}"
login_response=$(curl --silent --show-error --fail-with-body \
  --request POST "$gateway_url/api/v1/users/sessions" \
  --header 'Content-Type: application/json' \
  --data '{"email":"messaging-learner@example.test","password":"correct horse battery staple","refresh_token_delivery":"body"}')
access_token=$(jq -er '.access_token' <<<"$login_response")
staff_login_response=$(curl --silent --show-error --fail-with-body \
  --request POST "$gateway_url/api/v1/users/sessions" \
  --header 'Content-Type: application/json' \
  --data '{"email":"messaging-staff@example.test","password":"correct horse battery staple","refresh_token_delivery":"body"}')
staff_access_token=$(jq -er '.access_token' <<<"$staff_login_response")

probe_log="$temporary_directory/probe.log"
"${compose[@]}" run --rm -T --no-deps \
  --env TEST_ACCESS_TOKEN="$access_token" \
  --volume "$state_directory:/test-state" \
  messaging-probe >"$probe_log" 2>&1 &
probe_pid=$!
stage=probe-subscription

for _ in $(seq 1 100); do
  [[ -e "$state_directory/subscribed" ]] && break
  kill -0 "$probe_pid" 2>/dev/null || { wait "$probe_pid"; exit 1; }
  sleep 0.1
done
test -e "$state_directory/subscribed"

stage=fanout-bindings
routing_key='channel.00000000-0000-4000-8000-000000000020'
binding_count=$("${compose[@]}" exec -T rabbitmq-test \
  rabbitmqctl -q list_bindings source_name routing_key | \
  awk -v exchange='discordia.realtime.test' -v key="$routing_key" \
    '$1 == exchange && $2 == key { count++ } END { print count + 0 }')
test "$binding_count" = '2'

touch "$state_directory/continue"
stage=message-delivery
for _ in $(seq 1 150); do
  [[ -e "$state_directory/ready-for-revocation" ]] && break
  kill -0 "$probe_pid" 2>/dev/null || { wait "$probe_pid"; exit 1; }
  sleep 0.1
done
test -e "$state_directory/ready-for-revocation"
test -s "$state_directory/result.json"
client_message_id=$(jq -er '.client_message_id' "$state_directory/result.json")
test "$(jq -er '.sequence' "$state_directory/result.json")" = '2'
test "$(jq -er '.denied_channel' "$state_directory/result.json")" = 'forbidden'

stage=persistence
persisted_count=$("${compose[@]}" exec -T communications \
  python - "$client_message_id" <<'PY'
import asyncio
import sys
from uuid import UUID

from app.core.config import Settings
from app.db.client import create_mongo_client


async def main() -> None:
    settings = Settings()
    client = create_mongo_client(settings.mongodb)
    try:
        count = await client[settings.mongodb.name].messages.count_documents(
            {"client_message_id": UUID(sys.argv[1])}
        )
        print(count)
    finally:
        await client.close()


asyncio.run(main())
PY
)
test "$persisted_count" = '1'

stage=revocation
curl --silent --show-error --fail-with-body --request POST \
  "$gateway_url/api/v1/users/admin/00000000-0000-4000-8000-000000000001/suspensions" \
  --header "Authorization: Bearer $staff_access_token" >/dev/null
revoked_status=$(curl --silent --output /dev/null --write-out '%{http_code}' --http1.1 \
  "$gateway_url/ws" --header "Authorization: Bearer $access_token" \
  --header 'Connection: Upgrade' --header 'Upgrade: websocket' \
  --header 'Sec-WebSocket-Version: 13' \
  --header 'Sec-WebSocket-Key: ZGlzY29yZGlhLXRlc3Q=' || true)
test "$revoked_status" = '401'
touch "$state_directory/revocation-complete"
wait "$probe_pid"
test "$(jq -er '.established_sockets_revoked' "$state_directory/result.json")" = '2'
test "$(jq -er '.revocation_close_codes | sort | join(",")' \
  "$state_directory/result.json")" = '1008,1008'

stage=broker-readiness
"${compose[@]}" stop rabbitmq-test >/dev/null
readiness_status=$("${compose[@]}" exec -T communications python - <<'PY'
import urllib.error
import urllib.request

try:
    urllib.request.urlopen("http://127.0.0.1:8000/readyz", timeout=5)
except urllib.error.HTTPError as exc:
    print(exc.code)
else:
    print(200)
PY
)
test "$readiness_status" = '503'

echo 'Multi-instance channel messaging assertions passed.'
