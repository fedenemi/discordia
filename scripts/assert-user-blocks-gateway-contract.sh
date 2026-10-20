#!/usr/bin/env bash
# Exercise the production Shared block adapter against disposable real Users/Gateway.
set -Eeuo pipefail
umask 077

if [[ $# -ne 3 ]]; then
  echo 'Usage: assert-user-blocks-gateway-contract.sh ENV_FILE COMPOSE_FILE USERS_REPOSITORY' >&2
  exit 2
fi

app_root=$(realpath "$(dirname "${BASH_SOURCE[0]}")/..")
env_file=$(realpath "$1")
compose_file=$(realpath "$2")
users_repository=$(realpath "$3")
infra=$(dirname "$compose_file")
probe="$app_root/scripts/support/user-blocks-gateway-probe.ts"

for required in \
  "$env_file" \
  "$compose_file" \
  "$infra/scripts/prepare-users-auth-keypair.sh" \
  "$users_repository/Dockerfile" \
  "$users_repository/alembic/versions/0002_user_blocks.py" \
  "$users_repository/app/modules/identity/blocks/router.py" \
  "$probe"; do
  if [[ ! -f "$required" ]]; then
    echo "Required user-block assertion input is missing: $required" >&2
    exit 2
  fi
done

if ! grep -q 'async def block_user_endpoint' \
  "$users_repository/app/modules/identity/blocks/router.py" || \
  ! grep -q 'async def unblock_user_endpoint' \
  "$users_repository/app/modules/identity/blocks/router.py"; then
  echo 'The selected Users checkout lacks the DIS-314 public block contract.' >&2
  exit 2
fi

temporary=$(mktemp -d /tmp/discordia-app-user-blocks.XXXXXX)
project="discordia-app-user-blocks-${temporary##*.}"
project=${project,,}
export USERS_AUTH_PRIVATE_KEY_PATH="$temporary/keys/private.pem"
export USERS_AUTH_PUBLIC_KEY_PATH="$temporary/keys/public.pem"
export GATEWAY_TEST_HOST_PORT=0
export USERS_TEST_HOST_PORT=0
export USERS_DATABASE_PORT=0
export COMPOSE_BAKE=false
compose=(docker compose --project-name "$project" --env-file "$env_file" -f "$compose_file")
stage=prepare

cleanup() {
  local result=$?
  trap - EXIT
  if (( result != 0 )); then
    "${compose[@]}" logs --no-color --tail 100 users gateway >&2 || true
    echo "User-block assertion failed during $stage; private diagnostics: $temporary" >&2
  fi
  "${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true
  if (( result == 0 )); then
    case "$temporary" in
      /tmp/discordia-app-user-blocks.*) rm -rf -- "$temporary" ;;
    esac
  fi
  return "$result"
}
trap cleanup EXIT

"${compose[@]}" config --format json >"$temporary/compose.json"
configured_users=$(python3 -c \
  'import json,sys; print(json.load(open(sys.argv[1]))["services"]["users"]["build"]["context"])' \
  "$temporary/compose.json")
if [[ $(realpath "$configured_users") != "$users_repository" ]]; then
  echo 'COMPOSE_FILE does not build Users from the selected repository.' >&2
  exit 2
fi

bash "$infra/scripts/prepare-users-auth-keypair.sh" generate "$temporary/keys"
stage=build-and-start
"${compose[@]}" build users gateway
"${compose[@]}" up --detach --wait users gateway identity-echo

stage=identity-fixtures
password_hash=$("${compose[@]}" run --rm --no-deps --entrypoint python users -c \
  'from argon2 import PasswordHasher; print(PasswordHasher().hash("user-blocks-test-only-password"))')
"${compose[@]}" exec -T users-db-test sh -c \
  'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -v password_hash="$1"' \
  _ "$password_hash" <<'SQL' >"$temporary/fixtures.log"
INSERT INTO users (id, email, password_hash, status, is_staff, security_version)
VALUES
('00000000-0000-4000-8000-000000000316', 'block-owner@example.test', :'password_hash', 'active', false, 1),
('00000000-0000-4000-8000-000000000317', 'block-target@example.test', :'password_hash', 'active', false, 1);
INSERT INTO profiles (user_id, display_name, bio)
VALUES
('00000000-0000-4000-8000-000000000316', 'Block owner', ''),
('00000000-0000-4000-8000-000000000317', 'Block target', '');
SQL
unset password_hash

published_gateway=$("${compose[@]}" port gateway 8000)
if [[ $published_gateway != 127.0.0.1:* ]]; then
  echo 'Expected Gateway on a dynamic loopback port.' >&2
  exit 1
fi

stage=compile-probe
docker run --rm \
  --user "$(id -u):$(id -g)" \
  --volume "$app_root:/workspace:ro" \
  --volume "$temporary:/output" \
  --workdir /workspace \
  node:22.22.3-alpine3.23 \
  node node_modules/typescript/bin/tsc \
  scripts/support/user-blocks-gateway-probe.ts \
  --module commonjs --moduleResolution node10 --ignoreDeprecations 6.0 \
  --target es2022 --types node --skipLibCheck --esModuleInterop \
  --outDir /output/compiled >"$temporary/compile.log" 2>&1

stage=shared-adapter-flow
docker run --rm --network host \
  --volume "$temporary:/output:ro" \
  node:22.22.3-alpine3.23 \
  node /output/compiled/scripts/support/user-blocks-gateway-probe.js \
  "http://$published_gateway"
