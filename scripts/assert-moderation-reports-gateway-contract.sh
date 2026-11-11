#!/usr/bin/env bash
# Exercise the DIS-372 production adapters against disposable real services.
set -Eeuo pipefail
umask 077
# Compose 2.40 may auto-select Bake even when the local Buildx plugin is absent.
export COMPOSE_BAKE=false
if [[ $# -ne 4 ]]; then
  echo 'Usage: assert-moderation-reports-gateway-contract.sh ENV_FILE TEST_COMPOSE_FILE SERVERS_REPOSITORY COMMUNICATIONS_REPOSITORY' >&2
  exit 2
fi
app_root=$(realpath "$(dirname "${BASH_SOURCE[0]}")/..")
env_file=$(realpath "$1")
compose_file=$(realpath "$2")
infra=$(dirname "$compose_file")
servers_repository=$(realpath "$3")
communications_repository=$(realpath "$4")
workspace=$(dirname "$app_root")
users_repository=$(realpath "${USERS_REPOSITORY:-$workspace/discordia-users}")
gateway_repository=$(realpath "${GATEWAY_REPOSITORY:-$workspace/discordia-gateway}")
for required in "$env_file" "$compose_file" "$users_repository/Dockerfile" "$gateway_repository/Dockerfile" "$servers_repository/app/modules/community/reports_router.py" "$communications_repository/app/modules/messages/internal_router.py"; do
  test -f "$required" || { echo 'A required moderation-report assertion input is missing.' >&2; exit 2; }
done
temporary=$(mktemp -d /tmp/discordia-moderation-reports.XXXXXX)
project="discordia-moderation-reports-${temporary##*.}"
project=${project,,}
compose=()
cleanup() {
  local result=$?
  if (( ${#compose[@]} )); then
    if (( result != 0 )); then
      "${compose[@]}" ps --all >"$temporary/services.log" 2>&1 || true
      "${compose[@]}" logs --no-color >"$temporary/runtime.log" 2>&1 || true
    fi
    "${compose[@]}" down --volumes --remove-orphans >"$temporary/cleanup.log" 2>&1 || true
    docker image rm "$project-users:test" "$project-gateway:test" "$project-servers:test" "$project-communications:test" >>"$temporary/cleanup.log" 2>&1 || true
  fi
  if (( result == 0 )); then rm -rf -- "$temporary";
  else echo "Moderation-report assertion failed; private diagnostics: $temporary" >&2; fi
  return "$result"
}
trap cleanup EXIT
export USERS_AUTH_PRIVATE_KEY_PATH="$temporary/keys/private.pem"
export USERS_AUTH_PUBLIC_KEY_PATH="$temporary/keys/public.pem"
bash "$infra/scripts/prepare-users-auth-keypair.sh" generate "$temporary/keys" >"$temporary/keys.log" 2>&1
docker compose --env-file "$env_file" -f "$compose_file" config --format json >"$temporary/base.json"
python3 "$app_root/scripts/support/moderation-reports-stack.py" \
  "$temporary/base.json" "$temporary/compose.json" \
  "$users_repository" "$gateway_repository" "$servers_repository" \
  "$communications_repository" "$project"
compose=(docker compose --project-name "$project" -f "$temporary/compose.json")
"${compose[@]}" build users communications servers gateway >"$temporary/build.log" 2>&1
"${compose[@]}" up --detach --wait users >"$temporary/start.log" 2>&1
"${compose[@]}" up --detach --wait communications >>"$temporary/start.log" 2>&1
# Start the remaining one-shot dependencies explicitly. A later recursive `up`
# would otherwise rerun Communications' completed Mongo bootstrap because
# Servers depends on that service for its internal validation call.
"${compose[@]}" up --detach --no-deps --wait servers-db-test >>"$temporary/start.log" 2>&1
"${compose[@]}" run --rm --no-deps servers-db-bootstrap-test >>"$temporary/start.log" 2>&1
"${compose[@]}" run --rm --no-deps servers-migrations-test >>"$temporary/start.log" 2>&1
"${compose[@]}" up --detach --no-deps --wait servers >>"$temporary/start.log" 2>&1
"${compose[@]}" up --detach --no-deps --wait gateway >>"$temporary/start.log" 2>&1
password_hash=$("${compose[@]}" exec -T users python -c 'from argon2 import PasswordHasher; print(PasswordHasher(time_cost=1, memory_cost=8192, parallelism=1).hash("moderation-report-app-test-only-password"))')
"${compose[@]}" exec -T users-db-test sh -c 'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -v password_hash="$1"' _ "$password_hash" <<'SQL' >"$temporary/fixtures.log"
INSERT INTO users (id, email, password_hash, status, is_staff, security_version)
SELECT ('00000000-0000-4000-8000-' || lpad((372000 + item)::text, 12, '0'))::uuid,
       'moderation-report-app-' || item || '@example.test', :'password_hash', 'active', false, 1
FROM generate_series(1, 4) AS item;
INSERT INTO profiles (user_id, display_name, bio)
SELECT id, 'Report fixture ' || right(email, 14), ''
FROM users WHERE email LIKE 'moderation-report-app-%';
SQL
unset password_hash
published=$("${compose[@]}" port gateway 8000)
[[ "$published" == 127.0.0.1:* ]] || { echo 'Expected loopback Gateway.' >&2; exit 1; }
node "$app_root/node_modules/typescript/bin/tsc" "$app_root/scripts/support/moderation-reports-gateway-probe.ts" \
  --module commonjs --moduleResolution node10 --ignoreDeprecations 6.0 --target es2022 \
  --types node --skipLibCheck --esModuleInterop --outDir "$temporary/compiled" >"$temporary/compile.log" 2>&1
ln -s "$app_root/node_modules" "$temporary/node_modules"
node "$temporary/compiled/scripts/support/moderation-reports-gateway-probe.js" "http://$published"
