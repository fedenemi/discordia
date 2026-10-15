#!/usr/bin/env bash
# Run the Shared ownership client through an isolated real Users/Gateway/Servers stack.
set -Eeuo pipefail
umask 077

if [[ $# -ne 3 ]]; then
  echo 'Usage: assert-ownership-transfer-gateway-contract.sh ENV_FILE COMPOSE_FILE SERVERS_REPOSITORY' >&2
  exit 2
fi

app_root=$(realpath "$(dirname "${BASH_SOURCE[0]}")/..")
if [[ $(realpath "$PWD") != "$app_root" ]]; then
  echo 'Run the ownership Gateway assertion from the discordia-app repository root.' >&2
  exit 2
fi

env_file=$(realpath "$1")
compose_file=$(realpath "$2")
servers_repository=$(realpath "$3")
infra=$(dirname "$compose_file")
schemas="$servers_repository/app/modules/community/ownership_transfer_schemas.py"
router="$servers_repository/app/modules/community/ownership_transfers_router.py"
probe="$servers_repository/scripts/support/ownership-transfer-probe.py"
admin_probe="$servers_repository/scripts/support/admin-server-list-probe.py"

for required_file in \
  "$env_file" \
  "$compose_file" \
  "$infra/scripts/prepare-users-auth-keypair.sh" \
  "$servers_repository/Dockerfile" \
  "$schemas" \
  "$router" \
  "$probe" \
  "$admin_probe"; do
  if [[ ! -f "$required_file" ]]; then
    echo "Required ownership Gateway input is missing: $required_file" >&2
    exit 2
  fi
done

if ! grep -q 'class CreateOwnershipTransferRequest' "$schemas" || \
  ! grep -q 'class ResolveOwnershipTransferRequest' "$schemas" || \
  ! grep -q 'class OwnershipTransferResponse' "$schemas" || \
  ! grep -q 'async def propose_ownership_transfer' "$router" || \
  ! grep -q 'async def get_pending_ownership_transfer' "$router" || \
  ! grep -q 'async def resolve_ownership_transfer' "$router" || \
  ! grep -q 'action == "contexts"' "$probe" || \
  ! grep -q 'action == "bootstrap"' "$probe" || \
  ! grep -q 'action == "fixtures"' "$probe"; then
  echo 'The selected Servers checkout lacks the DIS-210 ownership contract or probe.' >&2
  exit 2
fi

temporary_directory=$(mktemp -d /tmp/discordia-app-ownership.XXXXXX)
temporary_state="$temporary_directory/state"
project_suffix=${temporary_directory##*.}
project_suffix=${project_suffix,,}
project="discordia-app-ownership-$$-$project_suffix"
compose=()
stage=prepare

cleanup() {
  local result=$?
  trap - EXIT
  if (( ${#compose[@]} )); then
    "${compose[@]}" down --remove-orphans >/dev/null 2>&1 || true
    docker image rm "$project-users:test" "$project-servers:test" \
      "$project-gateway:test" >/dev/null 2>&1 || true
  fi
  case "$temporary_directory" in
    /tmp/discordia-app-ownership.*) rm -rf -- "$temporary_directory" ;;
  esac
  if (( result != 0 )); then
    echo "App ownership Gateway assertion failed during: $stage" >&2
  fi
  return "$result"
}
trap cleanup EXIT

export USERS_AUTH_PRIVATE_KEY_PATH="$temporary_directory/keys/private.pem"
export USERS_AUTH_PUBLIC_KEY_PATH="$temporary_directory/keys/public.pem"
bash "$infra/scripts/prepare-users-auth-keypair.sh" generate \
  "$temporary_directory/keys"
mkdir "$temporary_state"
chmod 0777 "$temporary_state"
docker compose --env-file "$env_file" -f "$compose_file" config --format json \
  >"$temporary_directory/base.json"
python3 "$admin_probe" prepare \
  "$temporary_directory/base.json" "$temporary_directory/compose.json" \
  "$servers_repository" "$temporary_state" "$project"
python3 "$probe" contexts \
  "$temporary_directory/compose.json" "$servers_repository" "$project"
compose=(docker compose --project-name "$project" \
  -f "$temporary_directory/compose.json")

printf 'App Shared source revision: %s\n' "$(git -C "$app_root" rev-parse HEAD)"
printf 'Servers dependency revision: %s\n' "$(git -C "$servers_repository" rev-parse HEAD)"

stage=build-and-start
"${compose[@]}" build users servers gateway
"${compose[@]}" up --detach --wait users servers identity-echo
"${compose[@]}" up --detach --wait gateway

stage=identity-fixtures
password_hash=$("${compose[@]}" exec -T users python -c \
  'from argon2 import PasswordHasher; print(PasswordHasher().hash("ownership-test-only-password"))')
"${compose[@]}" exec -T users-db-test sh -c \
  'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -v password_hash="$1"' \
  _ "$password_hash" <<'SQL' >/dev/null
INSERT INTO users (id, email, password_hash, status, is_staff, security_version)
VALUES
('00000000-0000-4000-8000-000000000210', 'transfer-owner@example.test', :'password_hash', 'active', false, 1),
('00000000-0000-4000-8000-000000000211', 'transfer-target@example.test', :'password_hash', 'active', false, 1),
('00000000-0000-4000-8000-000000000212', 'transfer-third@example.test', :'password_hash', 'active', false, 1);
INSERT INTO profiles (user_id, display_name, bio)
VALUES
('00000000-0000-4000-8000-000000000210', 'Transfer owner', ''),
('00000000-0000-4000-8000-000000000211', 'Transfer target', ''),
('00000000-0000-4000-8000-000000000212', 'Transfer third', '');
SQL
unset password_hash

stage=server-and-memberships
"${compose[@]}" exec -T servers python /test-support/ownership-transfer-probe.py bootstrap
"${compose[@]}" exec -T servers python /test-support/ownership-transfer-probe.py fixtures

host_state_file="$temporary_directory/ownership-public.json"
: >"$host_state_file"
chmod 600 "$host_state_file"
if [[ $(stat -c '%a:%u' "$host_state_file") != "600:$(id -u)" ]] || \
  [[ ! -r "$host_state_file" ]]; then
  echo 'Projected ownership metadata must be private and runner-owned.' >&2
  exit 1
fi
"${compose[@]}" exec -T servers python -c \
  'import json; from pathlib import Path; state=json.loads(Path("/test-state/ownership-transfer-session.json").read_text()); print(json.dumps({key: state[key] for key in ("server_id", "owner_membership_id", "memberships")}))' \
  >"$host_state_file"

published_gateway=$("${compose[@]}" port gateway 8000)
gateway_port=${published_gateway##*:}
if [[ $published_gateway != 127.0.0.1:* ]] || [[ ! $gateway_port =~ ^[0-9]+$ ]]; then
  echo 'Compose did not publish the isolated Gateway on a dynamic loopback port.' >&2
  exit 1
fi
export DISCORDIA_OWNERSHIP_TEST_GATEWAY_URL="http://127.0.0.1:$gateway_port"
export DISCORDIA_OWNERSHIP_TEST_STATE_FILE="$host_state_file"

stage=shared-ownership-flow
export DISCORDIA_OWNERSHIP_TEST_MODE=flow
npm run test --workspace=@discordia/shared -- \
  --config vitest.ownership-gateway.config.ts

stage=invalid-session
export DISCORDIA_OWNERSHIP_TEST_MODE=invalid-session
npm run test --workspace=@discordia/shared -- \
  --config vitest.ownership-gateway.config.ts

stage=servers-unavailable
"${compose[@]}" stop servers >/dev/null
export DISCORDIA_OWNERSHIP_TEST_MODE=unavailable
npm run test --workspace=@discordia/shared -- \
  --config vitest.ownership-gateway.config.ts

echo 'App ownership transfer Gateway acceptance passed.'
