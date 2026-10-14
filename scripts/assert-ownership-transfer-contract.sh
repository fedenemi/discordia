#!/usr/bin/env bash
# Exercise ownership proposal and resolution through real Users, Gateway and Servers.
set -Eeuo pipefail
umask 077

env_file=$(realpath "${1:?usage: assert-ownership-transfer-contract.sh ENV_FILE COMPOSE_FILE}")
compose_file=$(realpath "${2:?usage: assert-ownership-transfer-contract.sh ENV_FILE COMPOSE_FILE}")
repository=$(realpath "$(dirname "${BASH_SOURCE[0]}")/..")
infra=$(dirname "$compose_file")
temporary_directory=$(mktemp -d /tmp/discordia-ownership-transfer.XXXXXX)
project_suffix=${temporary_directory##*.}
project_suffix=${project_suffix,,}
project="discordia-ownership-transfer-$$-$project_suffix"
compose=()
stage=prepare

cleanup() {
  local result=$?
  if (( result != 0 )); then
    echo "Ownership transfer assertion failed during: $stage" >&2
  fi
  if (( ${#compose[@]} )); then
    "${compose[@]}" down --remove-orphans >/dev/null 2>&1 || true
    docker image rm "$project-users:test" "$project-servers:test" \
      "$project-gateway:test" >/dev/null 2>&1 || true
  fi
  if [[ "$temporary_directory" == /tmp/discordia-ownership-transfer.* ]]; then
    rm -rf -- "$temporary_directory"
  fi
  return "$result"
}
trap cleanup EXIT

export USERS_AUTH_PRIVATE_KEY_PATH="$temporary_directory/keys/private.pem"
export USERS_AUTH_PUBLIC_KEY_PATH="$temporary_directory/keys/public.pem"
bash "$infra/scripts/prepare-users-auth-keypair.sh" generate "$temporary_directory/keys"
mkdir "$temporary_directory/state"
chmod 0777 "$temporary_directory/state"
docker compose --env-file "$env_file" -f "$compose_file" config --format json \
  >"$temporary_directory/base.json"
python3 "$repository/scripts/support/admin-server-list-probe.py" prepare \
  "$temporary_directory/base.json" "$temporary_directory/compose.json" \
  "$repository" "$temporary_directory/state" "$project"
python3 "$repository/scripts/support/ownership-transfer-probe.py" contexts \
  "$temporary_directory/compose.json" "$repository" "$project"
compose=(docker compose --project-name "$project" -f "$temporary_directory/compose.json")

stage=start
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

stage=proposal-rejection-acceptance
"${compose[@]}" exec -T servers python /test-support/ownership-transfer-probe.py verify

stage=revoked-session
"${compose[@]}" exec -T servers python /test-support/ownership-transfer-probe.py revoked

stage=session-validation-unavailable
"${compose[@]}" stop users >/dev/null
"${compose[@]}" exec -T servers python /test-support/ownership-transfer-probe.py unavailable
echo 'Ownership transfer Gateway contract passed.'
