#!/usr/bin/env bash
# Exercise role permission replacement through real Users, Gateway and the issue Servers image.
set -Eeuo pipefail
umask 077

env_file=$(realpath "${1:?usage: assert-role-permissions-contract.sh ENV_FILE COMPOSE_FILE}")
compose_file=$(realpath "${2:?usage: assert-role-permissions-contract.sh ENV_FILE COMPOSE_FILE}")
repository=$(realpath "$(dirname "${BASH_SOURCE[0]}")/..")
infra=$(dirname "$compose_file")
temporary_directory=$(mktemp -d /tmp/discordia-role-permissions.XXXXXX)
project_suffix=${temporary_directory##*.}
project_suffix=${project_suffix,,}
project="discordia-role-permissions-$$-$project_suffix"
compose=()
stage=prepare

cleanup() {
  local result=$?
  if (( result != 0 )); then
    echo "Role permissions assertion failed during: $stage" >&2
  fi
  if (( ${#compose[@]} )); then
    # Only this uniquely named project uses these tmpfs databases and image tags.
    "${compose[@]}" down --remove-orphans >/dev/null 2>&1 || true
    docker image rm "$project-users:test" "$project-servers:test" \
      "$project-gateway:test" >/dev/null 2>&1 || true
  fi
  [[ "$temporary_directory" == /tmp/discordia-role-permissions.* ]] && rm -rf -- "$temporary_directory"
  return "$result"
}
trap cleanup EXIT

export USERS_AUTH_PRIVATE_KEY_PATH="$temporary_directory/keys/private.pem"
export USERS_AUTH_PUBLIC_KEY_PATH="$temporary_directory/keys/public.pem"
bash "$infra/scripts/prepare-users-auth-keypair.sh" generate "$temporary_directory/keys"
mkdir "$temporary_directory/state"
# The private parent is 0700; the non-root container writes files with mode 0600.
chmod 0777 "$temporary_directory/state"
docker compose --env-file "$env_file" -f "$compose_file" config --format json \
  >"$temporary_directory/base.json"
# Reuse preparation only. The administrative verify/revoked assertions are not invoked.
python3 "$repository/scripts/support/admin-server-list-probe.py" prepare \
  "$temporary_directory/base.json" "$temporary_directory/compose.json" \
  "$repository" "$temporary_directory/state" "$project"
python3 "$repository/scripts/support/role-permissions-probe.py" contexts \
  "$temporary_directory/compose.json" "$repository" "$project"
compose=(docker compose --project-name "$project" -f "$temporary_directory/compose.json")

stage=start
# Build each runtime tag once; its migration job uses the same image.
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
('00000000-0000-4000-8000-000000000178', 'role-manager@example.test', :'password_hash', 'active', false, 1),
('00000000-0000-4000-8000-000000000179', 'role-administrator@example.test', :'password_hash', 'active', false, 1),
('00000000-0000-4000-8000-000000000180', 'role-stranger@example.test', :'password_hash', 'active', false, 1);
INSERT INTO profiles (user_id, display_name, bio)
VALUES
('00000000-0000-4000-8000-000000000174', 'Role owner', ''),
('00000000-0000-4000-8000-000000000175', 'Role member', ''),
('00000000-0000-4000-8000-000000000176', 'Role outsider', ''),
('00000000-0000-4000-8000-000000000177', 'Role peer', ''),
('00000000-0000-4000-8000-000000000178', 'Role manager', ''),
('00000000-0000-4000-8000-000000000179', 'Role administrator', ''),
('00000000-0000-4000-8000-000000000180', 'Role stranger', '');
SQL
unset password_hash
"${compose[@]}" exec -T servers python /test-support/role-permissions-probe.py bootstrap

stage=membership-fixture
"${compose[@]}" exec -T servers python /test-support/role-permissions-probe.py fixtures

stage=roles-and-forgery
"${compose[@]}" exec -T servers python /test-support/role-permissions-probe.py verify
stage=owner-self-demotion
"${compose[@]}" exec -T servers python /test-support/role-permissions-probe.py owner-guard-fixture
"${compose[@]}" exec -T servers python /test-support/role-permissions-probe.py owner-guard
stage=logout-and-revoked-session
"${compose[@]}" exec -T servers python /test-support/role-permissions-probe.py revoked
stage=session-validation-unavailable
"${compose[@]}" stop users >/dev/null
"${compose[@]}" exec -T servers python /test-support/role-permissions-probe.py unavailable
echo 'Role permissions Gateway contract passed.'
