#!/usr/bin/env bash
# Run the Shared role adapter against an isolated real Users/Gateway/Servers stack.
set -Eeuo pipefail
umask 077

if [[ $# -ne 3 ]]; then
  echo "Usage: assert-role-gateway-contract.sh ENV_FILE COMPOSE_FILE SERVERS_REPOSITORY" >&2
  exit 2
fi

app_root=$(realpath "$(dirname "${BASH_SOURCE[0]}")/..")
if [[ $(realpath "$PWD") != "$app_root" ]]; then
  echo 'Run the role Gateway assertion from the discordia-app repository root.' >&2
  exit 2
fi

env_file=$(realpath "$1")
compose_file=$(realpath "$2")
servers_repository=$(realpath "$3")
infra=$(dirname "$compose_file")
role_schemas="$servers_repository/app/modules/community/schemas.py"
role_router="$servers_repository/app/modules/community/router.py"
role_probe="$servers_repository/scripts/support/role-catalog-probe.py"
admin_probe="$servers_repository/scripts/support/admin-server-list-probe.py"

for required_file in \
  "$env_file" \
  "$compose_file" \
  "$infra/scripts/prepare-users-auth-keypair.sh" \
  "$servers_repository/Dockerfile" \
  "$role_schemas" \
  "$role_router" \
  "$servers_repository/app/modules/community/role_repository.py" \
  "$role_probe" \
  "$admin_probe"; do
  if [[ ! -f "$required_file" ]]; then
    echo "Required role Gateway input is missing: $required_file" >&2
    exit 2
  fi
done

if ! grep -q 'class CreateRoleRequest' "$role_schemas" || \
  ! grep -q 'class RoleResponse' "$role_schemas" || \
  ! grep -q 'class RoleListResponse' "$role_schemas" || \
  ! grep -q 'class DeleteRoleRequest' "$role_schemas" || \
  ! grep -q 'class ReplaceRolePermissionsRequest' "$role_schemas" || \
  ! grep -q 'async def create_role_endpoint' "$role_router" || \
  ! grep -q 'async def list_roles_endpoint' "$role_router" || \
  ! grep -q 'async def select_default_role_endpoint' "$role_router" || \
  ! grep -q 'async def delete_role_endpoint' "$role_router" || \
  ! grep -q 'async def replace_role_permissions_endpoint' "$role_router" || \
  ! grep -q 'async def assign_role_endpoint' "$role_router" || \
  ! grep -q 'action == "contexts"' "$role_probe" || \
  ! grep -q 'action == "bootstrap"' "$role_probe"; then
  echo 'The selected Servers checkout lacks the catalog, create, selection, deletion, permission replacement, assignment, or fixture contracts.' >&2
  exit 2
fi

if ! grep -q 'class SelectDefaultRoleRequest' "$role_schemas" || \
  ! grep -Fq '"/{server_id}/default-role"' "$role_router" || \
  ! grep -q 'async def select_default_role_endpoint' "$role_router"; then
  echo 'The selected Servers checkout does not contain the DIS-186 default-role selection route.' >&2
  exit 2
fi

temporary_directory=$(mktemp -d /tmp/discordia-role-gateway.XXXXXX)
temporary_state="$temporary_directory/state"
project_suffix=${temporary_directory##*.}
project_suffix=${project_suffix,,}
project="discordia-role-gateway-$$-$project_suffix"
compose=()
stage=prepare

cleanup() {
  local result=$?
  trap - EXIT
  if (( ${#compose[@]} )); then
    # The unique project owns these tmpfs databases and image tags.
    "${compose[@]}" down --remove-orphans >/dev/null 2>&1 || true
    docker image rm "$project-users:test" "$project-servers:test" \
      "$project-gateway:test" >/dev/null 2>&1 || true
  fi
  case "$temporary_directory" in
    /tmp/discordia-role-gateway.*) rm -rf -- "$temporary_directory" ;;
  esac
  if (( result != 0 )); then
    echo "Role Gateway assertion failed during: $stage" >&2
  fi
  return "$result"
}
trap cleanup EXIT

export USERS_AUTH_PRIVATE_KEY_PATH="$temporary_directory/keys/private.pem"
export USERS_AUTH_PUBLIC_KEY_PATH="$temporary_directory/keys/public.pem"
bash "$infra/scripts/prepare-users-auth-keypair.sh" generate \
  "$temporary_directory/keys"
mkdir "$temporary_state"
# The parent remains private; the container writes the bootstrap file as 0600.
chmod 0777 "$temporary_state"
docker compose --env-file "$env_file" -f "$compose_file" config --format json \
  >"$temporary_directory/base.json"
python3 "$admin_probe" prepare \
  "$temporary_directory/base.json" "$temporary_directory/compose.json" \
  "$servers_repository" "$temporary_state" "$project"
python3 "$role_probe" contexts \
  "$temporary_directory/compose.json" "$servers_repository" "$project"
compose=(docker compose --project-name "$project" \
  -f "$temporary_directory/compose.json")

app_revision=$(git -C "$app_root" rev-parse HEAD)
printf 'App Shared source revision: %s\n' "$app_revision"

stage=build-and-start
"${compose[@]}" build users servers gateway
"${compose[@]}" up --detach --wait users servers identity-echo
"${compose[@]}" up --detach --wait gateway

stage=identity-fixtures
password_hash=$("${compose[@]}" exec -T users python -c \
  'from argon2 import PasswordHasher; print(PasswordHasher().hash("role-catalog-test-only-password"))')
"${compose[@]}" exec -T users-db-test sh -c \
  'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -v password_hash="$1"' \
  _ "$password_hash" <<'SQL' >/dev/null
INSERT INTO users (id, email, password_hash, status, is_staff, security_version)
VALUES
('00000000-0000-4000-8000-000000000174', 'role-owner@example.test', :'password_hash', 'active', false, 1),
('00000000-0000-4000-8000-000000000175', 'role-member@example.test', :'password_hash', 'active', false, 1),
('00000000-0000-4000-8000-000000000176', 'role-outsider@example.test', :'password_hash', 'active', false, 1),
('00000000-0000-4000-8000-000000000177', 'role-peer@example.test', :'password_hash', 'active', false, 1),
('00000000-0000-4000-8000-000000000178', 'role-stranger@example.test', :'password_hash', 'active', false, 1);
INSERT INTO profiles (user_id, display_name, bio)
VALUES
('00000000-0000-4000-8000-000000000174', 'Role owner', ''),
('00000000-0000-4000-8000-000000000175', 'Role member', ''),
('00000000-0000-4000-8000-000000000176', 'Role outsider', ''),
('00000000-0000-4000-8000-000000000177', 'Second role assignee', ''),
('00000000-0000-4000-8000-000000000178', 'Role stranger', '');
SQL
unset password_hash
"${compose[@]}" exec -T servers python /test-support/role-catalog-probe.py bootstrap

stage=member-fixture
# Seed two ordinary current assignees of the edited default role only in this
# driver's disposable Servers database. This is setup, not a client endpoint.
"${compose[@]}" exec -T servers-db-test sh -c \
  'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' <<'SQL' >/dev/null
INSERT INTO memberships (id, server_id, user_id)
SELECT '00000000-0000-4000-8000-000000001175', id, '00000000-0000-4000-8000-000000000175'
FROM servers WHERE created_by_user_id = '00000000-0000-4000-8000-000000000174';
INSERT INTO membership_roles (server_id, membership_id, role_id)
SELECT id, '00000000-0000-4000-8000-000000001175', default_role_id
FROM servers WHERE created_by_user_id = '00000000-0000-4000-8000-000000000174';
INSERT INTO memberships (id, server_id, user_id)
SELECT '00000000-0000-4000-8000-000000001177', id, '00000000-0000-4000-8000-000000000177'
FROM servers WHERE created_by_user_id = '00000000-0000-4000-8000-000000000174';
INSERT INTO membership_roles (server_id, membership_id, role_id)
SELECT id, '00000000-0000-4000-8000-000000001177', default_role_id
FROM servers WHERE created_by_user_id = '00000000-0000-4000-8000-000000000174';
SQL

stage=foreign-role-fixture
# Fixture bootstrap belongs to this isolated driver. Use the public Gateway
# contract for a second server; retain only its role ID in private metadata.
"${compose[@]}" exec -T servers python - <<'PY'
import json
import urllib.request
from pathlib import Path
from uuid import uuid4

filename = Path("/test-state/role-session.json")
state = json.loads(filename.read_text())
request = urllib.request.Request(
    "http://gateway:8000/api/v1/servers",
    method="POST",
    data=json.dumps({"name": "Foreign role scope fixture", "request_id": str(uuid4())}).encode(),
    headers={"Authorization": "Bearer " + state["owner"], "Content-Type": "application/json"},
)
with urllib.request.urlopen(request, timeout=15) as response:
    assert response.status == 201, "Foreign role fixture creation failed"
    state["foreign_role_id"] = json.load(response)["server"]["default_role_id"]
filename.write_text(json.dumps(state))
filename.chmod(0o600)
PY

# Bootstrap metadata is owned by the Servers container (mode 0600). Project
# only non-secret fixture IDs into a runner-owned, private host file for Vitest.
host_state_file="$temporary_directory/role-session.json"
: >"$host_state_file"
chmod 600 "$host_state_file"
if [[ $(stat -c '%a:%u' "$host_state_file") != "600:$(id -u)" ]] || \
  [[ ! -r "$host_state_file" ]]; then
  echo 'Projected role metadata must be runner-owned, readable, and mode 0600.' >&2
  exit 1
fi
"${compose[@]}" exec -T servers python -c \
  'import json; from pathlib import Path; state = json.loads(Path("/test-state/role-session.json").read_text()); public = {key: state[key] for key in ("server_id", "default_role_id", "foreign_role_id")}; public["member_membership_id"] = "00000000-0000-4000-8000-000000001175"; print(json.dumps(public))' \
  >"$host_state_file"

stage=shared-role-gateway-suite
published_gateway=$("${compose[@]}" port gateway 8000)
gateway_port=${published_gateway##*:}
if [[ $published_gateway != 127.0.0.1:* ]] || [[ ! $gateway_port =~ ^[0-9]+$ ]]; then
  echo 'Compose did not publish the isolated Gateway on a dynamic loopback port.' >&2
  exit 1
fi
export DISCORDIA_ROLE_TEST_GATEWAY_URL="http://127.0.0.1:$gateway_port"
export DISCORDIA_ROLE_TEST_STATE_FILE="$host_state_file"
npm run test --workspace=@discordia/shared -- --config vitest.gateway.config.ts

echo 'App role Gateway acceptance passed.'
