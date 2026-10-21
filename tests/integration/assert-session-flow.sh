#!/usr/bin/env bash
# Disposable Users/Servers/PostgreSQL/Kong fixture; never uses an existing local deployment.
set -Eeuo pipefail
repo_directory=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
workspace_directory=$(realpath "$(git -C "$repo_directory" rev-parse --path-format=absolute --git-common-dir)/../..")
# Worktree callers can pass the workspace root second. Keep the earlier
# Users/Servers/Infra positional form working for existing local scripts.
if [[ -n "${2:-}" && -d "${2%/}/discordia-infra" && -d "${2%/}/discordia-servers" ]]; then
  workspace_directory=$(realpath "$2")
  servers_directory=$(realpath "${3:-$workspace_directory/discordia-servers}")
  infra_directory=$(realpath "${4:-$workspace_directory/discordia-infra}")
else
  servers_directory=$(realpath "${2:-$workspace_directory/discordia-servers}")
  infra_directory=$(realpath "${3:-$workspace_directory/discordia-infra}")
fi
fixture_directory=$(mktemp -d "${TMPDIR:-/tmp}/discordia-backoffice-session.XXXXXX")
project="discordia-backoffice-session-$$"
cleanup() {
  status=$?
  if [[ -n "${review_pid:-}" ]]; then kill "$review_pid" 2>/dev/null || true; fi
  "${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true
  rm -rf -- "$fixture_directory"
  return "$status"
}
export USERS_AUTH_PRIVATE_KEY_PATH="$fixture_directory/keys/private.pem"
export USERS_AUTH_PUBLIC_KEY_PATH="$fixture_directory/keys/public.pem"
# Keep published fixture ports stable across Gateway restarts between test groups.
export USERS_DATABASE_PORT=${BACKOFFICE_TEST_DB_PORT:-55523}
export USERS_TEST_HOST_PORT=${BACKOFFICE_TEST_USERS_PORT:-18120}
export GATEWAY_TEST_HOST_PORT=${BACKOFFICE_TEST_GATEWAY_PORT:-18126}
export USERS_AUTH_REFRESH_COOKIE_ALLOWED_ORIGINS='["http://localhost:5173"]'
# An optional source checkout lets callers test an unmerged backend prerequisite
# without switching or modifying the sibling repository's active branch.
export BACKOFFICE_TEST_USERS_CONTEXT
BACKOFFICE_TEST_USERS_CONTEXT=$(realpath "${1:-$workspace_directory/discordia-users}")
cat > "$fixture_directory/compose.yaml" <<'YAML'
services:
  users:
    build:
      context: ${BACKOFFICE_TEST_USERS_CONTEXT:?Users source directory required}
    environment:
      SESSION_REVOCATION_PUBLISHER_ENABLED: "false"
  users-migrations:
    build:
      context: ${BACKOFFICE_TEST_USERS_CONTEXT:?Users source directory required}
YAML
compose=(docker compose --project-name "$project" --env-file "$infra_directory/.env.test.example"
  -f "$infra_directory/compose.test.yaml" -f "$fixture_directory/compose.yaml")
trap cleanup EXIT
bash "$infra_directory/scripts/prepare-users-auth-keypair.sh" generate "$fixture_directory/keys"
# Reuse Servers' maintained fixture preparation: real Servers replaces its DNS echo.
# Generated configuration and image names belong only to this disposable project.
"${compose[@]}" config --format json > "$fixture_directory/base.json"
mkdir "$fixture_directory/state"
python3 "$servers_directory/scripts/support/admin-server-list-probe.py" prepare \
  "$fixture_directory/base.json" "$fixture_directory/stack.json" \
  "$servers_directory" "$fixture_directory/state" "$project"
# The shared helper allocates ports dynamically; preserve this runner's existing
# overrides so restarting Gateway does not move its listening port mid-test.
python3 - "$fixture_directory/stack.json" <<'PYTHON'
import json, os, sys
from pathlib import Path
path = Path(sys.argv[1])
config = json.loads(path.read_text())
for service, variable in [("users-db-test", "USERS_DATABASE_PORT"),
                          ("users", "USERS_TEST_HOST_PORT"),
                          ("gateway", "GATEWAY_TEST_HOST_PORT")]:
    config["services"][service]["ports"][0]["published"] = os.environ[variable]
path.write_text(json.dumps(config))
PYTHON
compose=(docker compose --project-name "$project" -f "$fixture_directory/stack.json")
"${compose[@]}" build users servers gateway
"${compose[@]}" up --detach --wait users servers identity-echo
"${compose[@]}" up --detach --wait gateway
# These disposable accounts exist only in this process's isolated fixture database.
"${compose[@]}" exec -T users python - <<'PY' | "${compose[@]}" exec -T users-db-test psql --username discordia_users_test_admin --dbname discordia_users_test >/dev/null
from argon2 import PasswordHasher
password_hash = PasswordHasher().hash('backoffice test password')
for suffix, email, staff in [('1', 'staff@example.test', 'true'), ('2', 'member@example.test', 'false')]:
    user_id = f'00000000-0000-4000-8000-00000000000{suffix}'
    print(f"INSERT INTO users (id,email,password_hash,status,is_staff,security_version) VALUES ('{user_id}','{email}','{password_hash}','active',{staff},1);")
    print(f"INSERT INTO profiles (user_id,display_name) VALUES ('{user_id}','Test {suffix}');")
PY
export DISCORDIA_TEST_USERS_CONTAINER=$("${compose[@]}" ps -q users)
export DISCORDIA_TEST_DB_CONTAINER=$("${compose[@]}" ps -q users-db-test)
export DISCORDIA_TEST_GATEWAY_CONTAINER=$("${compose[@]}" ps -q gateway)
gateway_port=$("${compose[@]}" port gateway 8000)
gateway_port=${gateway_port##*:}
export VITE_API_BASE_URL="http://127.0.0.1:$gateway_port/api"
cd "$repo_directory"
RUN_GATEWAY_INTEGRATION=1 npx vitest run src/lib/auth/session.integration.test.ts --testTimeout 20000 --hookTimeout 30000
if [[ "${BACKOFFICE_TEST_REVIEW:-0}" == 1 ]]; then
  VITE_API_BASE_URL=/api VITE_API_PROXY_TARGET="http://127.0.0.1:$gateway_port" \
    node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5173 --strictPort &
  review_pid=$!
  read -r -p 'Review http://localhost:5173 with the disposable fixture. Press Enter to clean up.'
fi
