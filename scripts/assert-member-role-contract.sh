#!/usr/bin/env bash
# Assert assignments and member enumeration through isolated Users/Gateway/Servers.
set -Eeuo pipefail
umask 077

env_file=$(realpath "${1:?usage: assert-member-role-contract.sh ENV_FILE COMPOSE_FILE}")
compose_file=$(realpath "${2:?usage: assert-member-role-contract.sh ENV_FILE COMPOSE_FILE}")
repository=$(realpath "$(dirname "${BASH_SOURCE[0]}")/..")
infra=$(dirname "$compose_file")
temporary_directory=$(mktemp -d /tmp/discordia-member-role.XXXXXX)
project_suffix=${temporary_directory##*.}
project_suffix=${project_suffix,,}
project="discordia-member-role-$$-$project_suffix"
compose=()
stage=prepare

cleanup() {
  local result=$?
  if (( result != 0 )); then
    echo "Member role assertion failed during: $stage" >&2
  fi
  if (( ${#compose[@]} )); then
    "${compose[@]}" down --remove-orphans >/dev/null 2>&1 || true
    docker image rm "$project-users:test" "$project-servers:test" \
      "$project-gateway:test" >/dev/null 2>&1 || true
  fi
  [[ "$temporary_directory" == /tmp/discordia-member-role.* ]] && rm -rf -- "$temporary_directory"
  return "$result"
}
trap cleanup EXIT

export USERS_AUTH_PRIVATE_KEY_PATH="$temporary_directory/keys/private.pem"
export USERS_AUTH_PUBLIC_KEY_PATH="$temporary_directory/keys/public.pem"
bash "$infra/scripts/prepare-users-auth-keypair.sh" generate "$temporary_directory/keys"
mkdir "$temporary_directory/state"
# The private parent is 0700; only the isolated non-root runtime writes mode 0600 state.
chmod 0777 "$temporary_directory/state"
docker compose --env-file "$env_file" -f "$compose_file" config --format json \
  >"$temporary_directory/base.json"
python3 "$repository/scripts/support/admin-server-list-probe.py" prepare \
  "$temporary_directory/base.json" "$temporary_directory/compose.json" \
  "$repository" "$temporary_directory/state" "$project"
python3 "$repository/scripts/support/member-role-probe.py" contexts \
  "$temporary_directory/compose.json" "$repository" "$project" "$infra"
compose=(docker compose --project-name "$project" -f "$temporary_directory/compose.json")

stage=start
"${compose[@]}" build users servers gateway
"${compose[@]}" up --detach --wait users servers identity-echo
"${compose[@]}" up --detach --wait gateway

stage=real-login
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
('00000000-0000-4000-8000-000000000180', 'role-stranger@example.test', :'password_hash', 'active', false, 1);
INSERT INTO profiles (user_id, display_name, bio)
VALUES
('00000000-0000-4000-8000-000000000174', 'Role owner', ''),
('00000000-0000-4000-8000-000000000175', 'Role member', ''),
('00000000-0000-4000-8000-000000000176', 'Role outsider', ''),
('00000000-0000-4000-8000-000000000180', 'Role stranger', '');
SQL
unset password_hash
"${compose[@]}" exec -T servers python /test-support/member-role-probe.py bootstrap

stage=disposable-membership-and-role-fixtures
# Only fixture identities/grants absent from public creation APIs are seeded here.
"${compose[@]}" exec -T servers-db-test sh -c \
  'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' <<'SQL' >/dev/null
INSERT INTO memberships (id, server_id, user_id)
SELECT '00000000-0000-4000-8000-000000001175', id, '00000000-0000-4000-8000-000000000175'
FROM servers WHERE created_by_user_id = '00000000-0000-4000-8000-000000000174';
INSERT INTO memberships (id, server_id, user_id)
SELECT '00000000-0000-4000-8000-000000001180', id, '00000000-0000-4000-8000-000000000180'
FROM servers WHERE created_by_user_id = '00000000-0000-4000-8000-000000000174';
INSERT INTO roles (id, server_id, name, hierarchy_position)
SELECT fixture.id::uuid, servers.id, fixture.name, fixture.position
FROM servers CROSS JOIN (VALUES
('00000000-0000-4000-8000-000000002182', 'Management', 1),
('00000000-0000-4000-8000-000000003182', 'Overlap', 2),
('00000000-0000-4000-8000-000000004182', 'Empty', 3)
) AS fixture(id, name, position)
WHERE created_by_user_id = '00000000-0000-4000-8000-000000000174';
INSERT INTO role_permissions (role_id, permission) VALUES
('00000000-0000-4000-8000-000000002182', 'manage_roles'),
('00000000-0000-4000-8000-000000003182', 'view_channels'),
('00000000-0000-4000-8000-000000003182', 'send_messages'),
('00000000-0000-4000-8000-000000003182', 'manage_messages');
SQL

stage=assignment-enumeration-access-retries-and-forgery
"${compose[@]}" exec -T servers python /test-support/member-role-probe.py verify
stage=privileged-member-read-contract
"${compose[@]}" exec -T servers python /test-support/member-role-probe.py reads
stage=committed-mutation-refresh-failure
"${compose[@]}" stop users >/dev/null
"${compose[@]}" exec -T servers python /test-support/member-role-probe.py unavailable
"${compose[@]}" up --detach --wait users
stage=departed-incarnation-fixture
"${compose[@]}" exec -T servers-db-test sh -c \
  'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' <<'SQL' >/dev/null
BEGIN;
-- Fixture-only departure/rejoin; all tested reads and role mutations use HTTP.
DELETE FROM memberships WHERE id = '00000000-0000-4000-8000-000000001175';
INSERT INTO memberships (id, server_id, user_id)
SELECT '00000000-0000-4000-8000-000000001277', server_id,
       '00000000-0000-4000-8000-000000000175'
FROM memberships WHERE id = '00000000-0000-4000-8000-000000001180';
COMMIT;
SQL
stage=stale-incarnation-read
"${compose[@]}" exec -T servers python /test-support/member-role-probe.py stale-incarnation
stage=revoked-native-session
"${compose[@]}" exec -T servers python /test-support/member-role-probe.py revoked
echo 'Member role Gateway contract passed.'
