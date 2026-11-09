#!/usr/bin/env bash
# Verify mention discovery through real Users sessions, Gateway and Servers.
set -Eeuo pipefail
umask 077

env_file=$(realpath "${1:?usage: assert-mention-options-contract.sh ENV_FILE COMPOSE_FILE}")
compose_file=$(realpath "${2:?usage: assert-mention-options-contract.sh ENV_FILE COMPOSE_FILE}")
repository=$(realpath "$(dirname "${BASH_SOURCE[0]}")/..")
infra=$(dirname "$compose_file")
temporary_directory=$(mktemp -d /tmp/discordia-mention-options.XXXXXX)
project_suffix=${temporary_directory##*.}
project_suffix=${project_suffix,,}
project="discordia-mention-options-$$-$project_suffix"
compose=()
stage=prepare

cleanup() {
  local result=$?
  if (( result != 0 )); then
    echo "Mention options assertion failed during: $stage" >&2
  fi
  if (( ${#compose[@]} )); then
    # Only this uniquely named project uses these tmpfs databases and image tags.
    "${compose[@]}" down --remove-orphans >/dev/null 2>&1 || true
    docker image rm "$project-users:test" "$project-servers:test" \
      "$project-gateway:test" >/dev/null 2>&1 || true
  fi
  [[ "$temporary_directory" == /tmp/discordia-mention-options.* ]] && rm -rf -- "$temporary_directory"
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
python3 "$repository/scripts/support/role-catalog-probe.py" fixture-configuration \
  "$temporary_directory/compose.json"
python3 "$repository/scripts/support/role-catalog-probe.py" contexts \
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
('00000000-0000-4000-8000-000000000177', 'role-stranger@example.test', :'password_hash', 'active', false, 1);
INSERT INTO profiles (user_id, display_name, bio)
VALUES
('00000000-0000-4000-8000-000000000174', 'Role owner', ''),
('00000000-0000-4000-8000-000000000175', 'Role member', ''),
('00000000-0000-4000-8000-000000000176', 'Role outsider', ''),
('00000000-0000-4000-8000-000000000177', 'Role stranger', '');
SQL
unset password_hash
"${compose[@]}" exec -T servers python /test-support/role-catalog-probe.py bootstrap

stage=membership-fixture
# Fixture-only seeding in this disposable Servers database; no production endpoint is added.
"${compose[@]}" exec -T servers-db-test sh -c \
  'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' <<'SQL' >/dev/null
INSERT INTO memberships (id, server_id, user_id)
SELECT '00000000-0000-4000-8000-000000001175', id, '00000000-0000-4000-8000-000000000175'
FROM servers WHERE created_by_user_id = '00000000-0000-4000-8000-000000000174';
INSERT INTO membership_roles (server_id, membership_id, role_id)
SELECT id, '00000000-0000-4000-8000-000000001175', default_role_id
FROM servers WHERE created_by_user_id = '00000000-0000-4000-8000-000000000174';
SQL

stage=selector-and-forgery
"${compose[@]}" exec -T servers python /test-support/mention-options-probe.py verify
stage=mass-permission
"${compose[@]}" exec -T servers-db-test sh -c \
  'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' <<'SQL' >/dev/null
INSERT INTO role_permissions (role_id, permission)
SELECT default_role_id, 'mention_everyone' FROM servers
WHERE created_by_user_id = '00000000-0000-4000-8000-000000000174';
SQL
"${compose[@]}" exec -T servers python /test-support/mention-options-probe.py permitted
stage=current-mute
"${compose[@]}" exec -T servers-db-test sh -c \
  'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' <<'SQL' >/dev/null
INSERT INTO member_mutes (id, server_id, membership_id, created_by_user_id, request_id, expires_at)
SELECT gen_random_uuid(), server_id, id, '00000000-0000-4000-8000-000000000174',
       gen_random_uuid(), clock_timestamp() + interval '10 minutes'
FROM memberships WHERE user_id = '00000000-0000-4000-8000-000000000175';
SQL
"${compose[@]}" exec -T servers python /test-support/mention-options-probe.py muted
stage=revoked-session
"${compose[@]}" exec -T servers python /test-support/mention-options-probe.py revoked
echo 'Mention options Gateway contract passed.'
