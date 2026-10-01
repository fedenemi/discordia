#!/usr/bin/env bash
# Verify administrative reads through real Users, Gateway and Servers in a disposable stack.
set -Eeuo pipefail

env_file=$(realpath "${1:?usage: assert-admin-server-list-contract.sh ENV_FILE COMPOSE_FILE}")
compose_file=$(realpath "${2:?usage: assert-admin-server-list-contract.sh ENV_FILE COMPOSE_FILE}")
repository=$(realpath "$(dirname "${BASH_SOURCE[0]}")/..")
infra=$(dirname "$compose_file")
temporary_directory=$(mktemp -d /tmp/discordia-admin-list.XXXXXX)
project="discordia-admin-list-$$"
compose=()
stage=prepare

cleanup() {
  local result=$?
  if (( result != 0 )); then
    echo "Administrative listing assertion failed during: $stage" >&2
  fi
  if (( ${#compose[@]} )); then
    # Databases are tmpfs; no user stack or persistent volume is removed.
    "${compose[@]}" down --remove-orphans >/dev/null 2>&1 || true
  fi
  [[ "$temporary_directory" == /tmp/discordia-admin-list.* ]] && rm -rf -- "$temporary_directory"
  return "$result"
}
trap cleanup EXIT

export USERS_AUTH_PRIVATE_KEY_PATH="$temporary_directory/keys/private.pem"
export USERS_AUTH_PUBLIC_KEY_PATH="$temporary_directory/keys/public.pem"
bash "$infra/scripts/prepare-users-auth-keypair.sh" generate "$temporary_directory/keys"
mkdir "$temporary_directory/state"
chmod 0777 "$temporary_directory/state"
docker compose --env-file "$env_file" -f "$compose_file" config --format json >"$temporary_directory/base.json"
python3 "$repository/scripts/support/admin-server-list-probe.py" prepare \
  "$temporary_directory/base.json" "$temporary_directory/compose.json" \
  "$repository" "$temporary_directory/state" "$project"
compose=(docker compose --project-name "$project" -f "$temporary_directory/compose.json")

stage=start
# Migration jobs share the runtime image; build each tag once to avoid parallel exports.
"${compose[@]}" build users servers gateway
"${compose[@]}" up --detach --wait users servers identity-echo
"${compose[@]}" up --detach --wait gateway

stage=fixtures
password_hash=$("${compose[@]}" exec -T users python -c \
  'from argon2 import PasswordHasher; print(PasswordHasher().hash("administrative-test-only-password"))')
"${compose[@]}" exec -T users-db-test sh -c \
  'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -v password_hash="$1"' _ "$password_hash" <<'SQL' >/dev/null
INSERT INTO users (id, email, password_hash, status, is_staff, security_version)
VALUES
('00000000-0000-4000-8000-000000000241', 'staff-list@example.test', :'password_hash', 'active', true, 1),
('00000000-0000-4000-8000-000000000242', 'owner-list@example.test', :'password_hash', 'active', false, 1);
INSERT INTO profiles (user_id, display_name, bio)
VALUES
('00000000-0000-4000-8000-000000000241', 'Staff fixture', ''),
('00000000-0000-4000-8000-000000000242', 'Owner fixture', '');
SQL

stage=list-and-forgery
"${compose[@]}" exec -T servers python /test-support/admin-server-list-probe.py verify

stage=revoke-staff
"${compose[@]}" exec -T users-db-test sh -c \
  'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' <<'SQL' >/dev/null
UPDATE users SET is_staff = false WHERE id = '00000000-0000-4000-8000-000000000241';
SQL
"${compose[@]}" exec -T servers python /test-support/admin-server-list-probe.py revoked
echo 'Administrative listing Gateway contract passed.'
