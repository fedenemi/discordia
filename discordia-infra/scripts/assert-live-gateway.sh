#!/usr/bin/env bash
# Prove realtime gateway v1 end to end in one disposable Compose project:
# real Kong, Users, Servers and two Communications processes. A role created
# through Gateway must reach every session socket of a member as a payload, on
# both processes, and must not reach a signed-in non-member.
set -Eeuo pipefail

usage='usage: assert-live-gateway.sh ENV_FILE COMPOSE_FILE'
env_file=$(realpath "${1:?$usage}")
compose_file=$(realpath "${2:?$usage}")
script_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
temporary_directory="$(mktemp -d /tmp/discordia-live-gateway.XXXXXX)"
compose_project="discordia-live-gateway-$$"
stage=setup

export USERS_AUTH_PRIVATE_KEY_PATH="$temporary_directory/keys/private.pem"
export USERS_AUTH_PUBLIC_KEY_PATH="$temporary_directory/keys/public.pem"
export COMMUNICATIONS_MONGODB_KEYFILE_PATH="$temporary_directory/communications.key"
# Communications must ask the real Servers service, not the channel-access stub.
export COMMUNICATIONS_TEST_SERVERS_BASE_URL=http://servers:8000
compose=(docker compose --project-name "$compose_project" --env-file "$env_file" -f "$compose_file")

cleanup() {
  local status=$?
  if (( status != 0 )); then
    echo "Live gateway assertion failed during: $stage" >&2
    test -f "$temporary_directory/probe.log" && sed -n '1,120p' "$temporary_directory/probe.log" >&2
    "${compose[@]}" logs --no-color --tail 80 \
      gateway servers communications communications-replica >&2 || true
  fi
  "${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true
  rm -rf -- "$temporary_directory"
  return "$status"
}
trap cleanup EXIT

bash "$script_directory/prepare-users-auth-keypair.sh" generate "$temporary_directory/keys"
bash "$script_directory/../database-init/mongodb/prepare-keyfile.sh" \
  generate "$temporary_directory/communications.key"

"${compose[@]}" up --detach --build --wait users communications communications-replica servers
# Start Kong only after both Communications target names resolve.
"${compose[@]}" up --detach --build --wait gateway

stage=live-queues
live_queue_count=$("${compose[@]}" exec -T rabbitmq-test \
  rabbitmqctl -q list_queues name exclusive auto_delete consumers | \
  awk '$1 ~ /^discordia\.communications\.live\.v1\./ && $2 == "true" && $3 == "true" && $4 == "1" \
    { count++ } END { print count + 0 }')
test "$live_queue_count" = '2'

stage=accounts
password='correct horse battery staple'
password_hash=$("${compose[@]}" run --rm --no-deps --entrypoint python users -c \
  'from argon2 import PasswordHasher; print(PasswordHasher().hash("correct horse battery staple"))')
"${compose[@]}" exec -T users-db-test \
  psql --username "${USERS_DATABASE_ADMIN_USER:-discordia_users_test_admin}" \
  --dbname "${USERS_DATABASE_NAME:-discordia_users_test}" \
  --set ON_ERROR_STOP=1 --set password_hash="$password_hash" <<'SQL' >/dev/null
INSERT INTO users (id, email, password_hash, status, is_staff, security_version)
VALUES
  ('00000000-0000-4000-8000-0000000000a1', 'live-owner@example.test', :'password_hash', 'active', false, 1),
  ('00000000-0000-4000-8000-0000000000a2', 'live-outsider@example.test', :'password_hash', 'active', false, 1);
SQL

stage=probe
"${compose[@]}" run --rm -T --no-deps \
  --env TEST_ACCOUNT_PASSWORD="$password" \
  live-gateway-probe >"$temporary_directory/probe.log" 2>&1
test "$(tail -n 1 "$temporary_directory/probe.log" | jq -er '.sockets')" = '2'

stage=outbox
unpublished=$("${compose[@]}" exec -T servers-db-test \
  psql --username "${SERVERS_DATABASE_ADMIN_USER:-discordia_servers_test_admin}" \
  --dbname "${SERVERS_DATABASE_NAME:-discordia_servers_test}" --tuples-only --no-align \
  --command "SELECT count(*) FROM community_outbox WHERE event_type = 'servers.live_dispatch.v1' AND published_at IS NULL")
test "$unpublished" = '0'

echo 'Live gateway assertions passed.'
