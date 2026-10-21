#!/usr/bin/env bash
# Actual owner cleanup in an isolated stack; no existing deployment is used.
set -Eeuo pipefail
repo_directory=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
workspace_directory=$(realpath "${1:-$(git -C "$repo_directory" rev-parse --path-format=absolute --git-common-dir)/../..}")
infra_directory="$workspace_directory/discordia-infra"
fixture_directory=$(mktemp -d "${TMPDIR:-/tmp}/discordia-backoffice-deletion.XXXXXX")
umask 077
# Public test images need no registry login or desktop credential helper. Keep
# this fixture independent of the caller's Docker credentials and configuration.
mkdir "$fixture_directory/docker"
printf '{}\n' > "$fixture_directory/docker/config.json"
export DOCKER_CONFIG="$fixture_directory/docker"
project="discordia-backoffice-deletion-$$"
cleanup() {
  result=$?
  if [[ -n "${review_pid:-}" ]]; then kill "$review_pid" 2>/dev/null || true; fi
  "${compose[@]}" down --volumes --remove-orphans >"$fixture_directory/cleanup.log" 2>&1 || true
  rm -rf -- "$fixture_directory"
  return "$result"
}
export USERS_AUTH_PRIVATE_KEY_PATH="$fixture_directory/keys/private.pem"
export USERS_AUTH_PUBLIC_KEY_PATH="$fixture_directory/keys/public.pem"
export COMMUNICATIONS_MONGODB_KEYFILE_PATH="$fixture_directory/communications.key"
compose=(docker compose --project-name "$project" --env-file "$infra_directory/.env.test.example" -f "$infra_directory/compose.test.yaml")
trap cleanup EXIT
bash "$infra_directory/scripts/prepare-users-auth-keypair.sh" generate "$fixture_directory/keys"
bash "$infra_directory/database-init/mongodb/prepare-keyfile.sh" generate "$fixture_directory/communications.key"
"${compose[@]}" config --format json > "$fixture_directory/base.json"
python3 "$repo_directory/tests/integration/prepare-deletion-fixture.py" \
  "$fixture_directory/base.json" "$fixture_directory/stack.json" "$repo_directory/tests/integration" "$project"
compose=(docker compose --project-name "$project" -f "$fixture_directory/stack.json")
"${compose[@]}" config --quiet
COMPOSE_BAKE=false "${compose[@]}" build users servers communications notifications gateway cdn
"${compose[@]}" up --detach --wait --wait-timeout 180 users servers communications-replica gateway
# Tokens stay in memory; this password belongs only to disposable fixture accounts.
"${compose[@]}" exec -T users python - <<'PY' | "${compose[@]}" exec -T users-db-test psql --username discordia_users_test_admin --dbname discordia_users_test >/dev/null
from argon2 import PasswordHasher
password_hash = PasswordHasher().hash('backoffice test password')
for suffix, email, staff in [('1', 'staff@example.test', 'true'), ('2', 'member@example.test', 'false')]:
    user_id = f'00000000-0000-4000-8000-00000000000{suffix}'
    print(f"INSERT INTO users (id,email,password_hash,status,is_staff,security_version) VALUES ('{user_id}','{email}','{password_hash}','active',{staff},1);")
PY
export DISCORDIA_TEST_USERS_DB=$("${compose[@]}" ps -q users-db-test)
export DISCORDIA_TEST_SERVERS_DB=$("${compose[@]}" ps -q servers-db-test)
export DISCORDIA_TEST_NOTIFICATIONS_DB=$("${compose[@]}" ps -q notifications-db-test)
export DISCORDIA_TEST_COMMUNICATIONS=$("${compose[@]}" ps -q communications)
export DISCORDIA_TEST_BROKER=$("${compose[@]}" ps -q rabbitmq-test)
gateway_port=$("${compose[@]}" port gateway 8000)
gateway_origin="http://127.0.0.1:${gateway_port##*:}"
export VITE_API_BASE_URL="$gateway_origin/api"
cd "$repo_directory"
RUN_SERVER_DELETION_INTEGRATION=1 npx vitest run src/features/servers/deletion.integration.test.ts --testTimeout 90000 --hookTimeout 60000
if [[ "${BACKOFFICE_TEST_REVIEW:-0}" == 1 ]]; then
  VITE_API_BASE_URL=/api VITE_API_PROXY_TARGET="$gateway_origin" \
    node node_modules/vite/bin/vite.js --host 0.0.0.0 --port 5173 --strictPort &
  review_pid=$!
  echo "Disposable deletion fixture: $project"
  read -r -p 'Review http://localhost:5173. Press Enter to remove the fixture.'
fi
