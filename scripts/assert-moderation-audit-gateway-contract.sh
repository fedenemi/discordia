#!/usr/bin/env bash
# Exercise the production Shared audit adapter against disposable real services.
set -Eeuo pipefail
umask 077
if [[ $# -ne 3 ]]; then
  echo 'Usage: assert-moderation-audit-gateway-contract.sh ENV_FILE TEST_COMPOSE_FILE SERVERS_REPOSITORY' >&2
  exit 2
fi
app_root=$(realpath "$(dirname "${BASH_SOURCE[0]}")/..")
env_file=$(realpath "$1")
compose_file=$(realpath "$2")
infra=$(dirname "$compose_file")
servers_repository=$(realpath "$3")
admin_probe="$servers_repository/scripts/support/admin-server-list-probe.py"
role_probe="$servers_repository/scripts/support/role-catalog-probe.py"
audit_router="$servers_repository/app/modules/community/moderation_audit_router.py"
for required in "$env_file" "$compose_file" "$admin_probe" "$role_probe" "$audit_router"; do
  test -f "$required" || { echo 'A required audit assertion input is missing.' >&2; exit 2; }
done
if ! grep -q 'async def list_moderation_audit_endpoint' "$audit_router"; then
  echo 'Selected Servers checkout must include the DIS-70 audit read contract.' >&2
  exit 2
fi
temporary=$(mktemp -d /tmp/discordia-moderation-audit-gateway.XXXXXX)
project="discordia-moderation-audit-${temporary##*.}"
project=${project,,}
compose=()
cleanup() {
  local result=$?
  if (( ${#compose[@]} )); then
    "${compose[@]}" down --volumes --remove-orphans >"$temporary/cleanup.log" 2>&1 || true
    docker image rm "$project-users:test" "$project-servers:test" "$project-gateway:test" >>"$temporary/cleanup.log" 2>&1 || true
  fi
  if (( result == 0 )) && [[ "$temporary" == /tmp/discordia-moderation-audit-gateway.* ]]; then
    find "$temporary" -depth -delete
  elif (( result != 0 )); then
    echo "Audit assertion failed; private diagnostics: $temporary" >&2
  fi
  return "$result"
}
trap cleanup EXIT
export USERS_AUTH_PRIVATE_KEY_PATH="$temporary/keys/private.pem"
export USERS_AUTH_PUBLIC_KEY_PATH="$temporary/keys/public.pem"
bash "$infra/scripts/prepare-users-auth-keypair.sh" generate "$temporary/keys" >"$temporary/keys.log" 2>&1
mkdir "$temporary/state"
chmod 0777 "$temporary/state"
docker compose --env-file "$env_file" -f "$compose_file" config --format json >"$temporary/base.json"
python3 "$admin_probe" prepare "$temporary/base.json" "$temporary/compose.json" "$servers_repository" "$temporary/state" "$project"
python3 "$role_probe" fixture-configuration "$temporary/compose.json"
python3 "$role_probe" contexts "$temporary/compose.json" "$servers_repository" "$project"
compose=(docker compose --project-name "$project" -f "$temporary/compose.json")
COMPOSE_BAKE=false "${compose[@]}" build users servers gateway >"$temporary/build.log" 2>&1
"${compose[@]}" up --detach --wait users servers identity-echo >"$temporary/start.log" 2>&1
"${compose[@]}" up --detach --wait gateway >>"$temporary/start.log" 2>&1
password_hash=$("${compose[@]}" exec -T users python -c 'from argon2 import PasswordHasher; print(PasswordHasher().hash("moderation-audit-test-only-password"))')
"${compose[@]}" exec -T users-db-test sh -c 'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -v password_hash="$1"' _ "$password_hash" <<'SQL' >"$temporary/fixtures.log"
INSERT INTO users (id, email, password_hash, status, is_staff, security_version)
SELECT ('00000000-0000-4000-8000-' || lpad((700000 + item)::text, 12, '0'))::uuid,
       'moderation-audit-' || item || '@example.test', :'password_hash', 'active', false, 1
FROM generate_series(1, 4) AS item;
INSERT INTO profiles (user_id, display_name, bio)
SELECT id, 'Audit fixture ' || item, ''
FROM users CROSS JOIN LATERAL (
  SELECT right(split_part(email, '@', 1), 1) AS item
) AS fixture
WHERE email LIKE 'moderation-audit-%';
SQL
unset password_hash
published=$("${compose[@]}" port gateway 8000)
[[ "$published" == 127.0.0.1:* ]] || { echo 'Expected loopback Gateway.' >&2; exit 1; }
node_image=node:22.22.3
docker run --rm --user 1000:1000 \
  -v "$app_root:/workspace" -v "$temporary:/assertion" -w /workspace "$node_image" \
  node node_modules/typescript/bin/tsc scripts/support/moderation-audit-gateway-probe.ts \
  --module commonjs --moduleResolution node10 --ignoreDeprecations 6.0 --target es2022 \
  --types node --skipLibCheck --esModuleInterop --outDir /assertion/compiled \
  >"$temporary/compile.log" 2>&1
docker run --rm --network host --user 1000:1000 \
  -v "$temporary:/assertion" -w /assertion "$node_image" \
  node compiled/scripts/support/moderation-audit-gateway-probe.js "http://$published"
