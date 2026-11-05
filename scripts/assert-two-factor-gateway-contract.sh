#!/usr/bin/env bash
# Exercise the production Shared 2FA clients against disposable real Users/Gateway.
set -Eeuo pipefail
umask 077

if [[ $# -ne 4 ]]; then
  echo 'Usage: assert-two-factor-gateway-contract.sh ENV_FILE COMPOSE_FILE GATEWAY_REPOSITORY USERS_REPOSITORY' >&2
  exit 2
fi

app_root=$(realpath "$(dirname "${BASH_SOURCE[0]}")/..")
env_file=$(realpath "$1")
compose_file=$(realpath "$2")
gateway_repository=$(realpath "$3")
users_repository=$(realpath "$4")
infra=$(dirname "$compose_file")
compose_override="$gateway_repository/tests/support/compose.two-factor-authentication.yaml"
probe="$app_root/scripts/support/two-factor-gateway-probe.ts"

for required in \
  "$env_file" \
  "$compose_file" \
  "$compose_override" \
  "$infra/scripts/prepare-users-auth-keypair.sh" \
  "$gateway_repository/Dockerfile" \
  "$gateway_repository/config/kong.yaml" \
  "$users_repository/Dockerfile" \
  "$users_repository/alembic/versions/0005_two_factor_authentication.py" \
  "$users_repository/app/modules/identity/two_factor/router.py" \
  "$probe"; do
  if [[ ! -f "$required" ]]; then
    echo "Required 2FA assertion input is missing: $required" >&2
    exit 2
  fi
done

if ! grep -q '~/api/v1/users/sessions/two-factor\$' \
  "$gateway_repository/config/kong.yaml"; then
  echo 'The selected Gateway checkout lacks the exact DIS-330 public route.' >&2
  exit 2
fi
if ! grep -q 'async def create_two_factor_session' \
  "$users_repository/app/modules/identity/two_factor/router.py"; then
  echo 'The selected Users checkout lacks the DIS-329 2FA contract.' >&2
  exit 2
fi

temporary=$(mktemp -d /tmp/discordia-app-two-factor.XXXXXX)
project="discordia-app-two-factor-${temporary##*.}"
project=${project,,}
export USERS_AUTH_PRIVATE_KEY_PATH="$temporary/keys/private.pem"
export USERS_AUTH_PUBLIC_KEY_PATH="$temporary/keys/public.pem"
export DIS330_GATEWAY_CONTEXT="$gateway_repository"
export DIS330_USERS_CONTEXT="$users_repository"
export DIS330_TWO_FACTOR_ENCRYPTION_KEY
DIS330_TWO_FACTOR_ENCRYPTION_KEY=$(python3 - <<'PY'
import base64
import secrets

print(base64.urlsafe_b64encode(secrets.token_bytes(32)).decode().rstrip('='))
PY
)
export COMPOSE_BAKE=false
export USERS_DATABASE_PORT=0
export USERS_TEST_HOST_PORT=0
export GATEWAY_TEST_HOST_PORT=0
export USERS_RECOVERY_ENABLED=false
export USERS_RECOVERY_PUBLISHER_ENABLED=false
compose=(
  docker compose --project-name "$project" --env-file "$env_file"
  -f "$compose_file" -f "$compose_override"
)
stage=prepare

cleanup() {
  local result=$?
  trap - EXIT
  if (( result != 0 )); then
    "${compose[@]}" logs --no-color --tail 100 users gateway >&2 || true
    echo "2FA assertion failed during $stage; private diagnostics: $temporary" >&2
  fi
  "${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true
  if (( result == 0 )); then
    case "$temporary" in
      /tmp/discordia-app-two-factor.*) rm -rf -- "$temporary" ;;
    esac
  fi
  return "$result"
}
trap cleanup EXIT

"${compose[@]}" config --format json >"$temporary/compose.json"
python3 - "$temporary/compose.json" "$gateway_repository" "$users_repository" <<'PY'
import json
import os
import sys

with open(sys.argv[1], encoding='utf-8') as source:
    services = json.load(source)['services']
assert os.path.realpath(services['gateway']['build']['context']) == sys.argv[2]
assert os.path.realpath(services['users']['build']['context']) == sys.argv[3]
PY

bash "$infra/scripts/prepare-users-auth-keypair.sh" generate "$temporary/keys"
stage=build-and-start
"${compose[@]}" up --detach --build --wait users gateway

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
  scripts/support/two-factor-gateway-probe.ts \
  --module commonjs --moduleResolution node10 --ignoreDeprecations 6.0 \
  --target es2022 --types node --skipLibCheck --esModuleInterop \
  --outDir /output/compiled >"$temporary/compile.log" 2>&1

stage=shared-client-flow
docker run --rm --network host \
  --volume "$temporary:/output:ro" \
  node:22.22.3-alpine3.23 \
  node /output/compiled/scripts/support/two-factor-gateway-probe.js \
  "http://$published_gateway"
