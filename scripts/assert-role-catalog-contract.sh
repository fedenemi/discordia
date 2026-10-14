#!/usr/bin/env bash
# Exercise role creation, catalog, default selection, deletion and joins through Gateway.
set -Eeuo pipefail
umask 077

env_file=$(realpath "${1:?usage: assert-role-catalog-contract.sh ENV_FILE COMPOSE_FILE}")
compose_file=$(realpath "${2:?usage: assert-role-catalog-contract.sh ENV_FILE COMPOSE_FILE}")
repository=$(realpath "$(dirname "${BASH_SOURCE[0]}")/..")
infra=$(dirname "$compose_file")
temporary_directory=$(mktemp -d /tmp/discordia-role-catalog.XXXXXX)
project_suffix=${temporary_directory##*.}
project_suffix=${project_suffix,,}
project="discordia-role-catalog-$$-$project_suffix"
compose=()
stage=prepare

cleanup() {
  local result=$?
  if (( result != 0 )); then
    echo "Role catalog assertion failed during: $stage" >&2
  fi
  if (( ${#compose[@]} )); then
    # Only this uniquely named project uses these tmpfs databases and image tags.
    "${compose[@]}" down --remove-orphans >/dev/null 2>&1 || true
    docker image rm "$project-users:test" "$project-servers:test" \
      "$project-gateway:test" >/dev/null 2>&1 || true
  fi
  [[ "$temporary_directory" == /tmp/discordia-role-catalog.* ]] && rm -rf -- "$temporary_directory"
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

stage=roles-and-forgery
"${compose[@]}" exec -T servers python /test-support/role-catalog-probe.py verify
stage=selected-join-snapshot
# Private fixture output goes directly to the non-root assertion process, never to logs.
"${compose[@]}" exec -T servers-db-test sh -c \
  'exec psql -tA -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' <<'SQL' \
  | "${compose[@]}" exec -T servers python /test-support/role-catalog-probe.py join-snapshot
SELECT json_build_object(
  'default_role_id', s.default_role_id,
  'access_version', s.access_version,
  'member_roles', (SELECT json_agg(mr.role_id ORDER BY mr.role_id)
    FROM membership_roles mr JOIN memberships m ON m.id = mr.membership_id
    WHERE m.server_id = s.id AND m.user_id = '00000000-0000-4000-8000-000000000175'),
  'outsider_roles', (SELECT json_agg(mr.role_id ORDER BY mr.role_id)
    FROM membership_roles mr JOIN memberships m ON m.id = mr.membership_id
    WHERE m.server_id = s.id AND m.user_id = '00000000-0000-4000-8000-000000000176'),
  'outsider_memberships', (SELECT json_agg(m.id ORDER BY m.id) FROM memberships m
    WHERE m.server_id = s.id AND m.user_id = '00000000-0000-4000-8000-000000000176'),
  'invitation_uses', (SELECT json_agg(i.use_count ORDER BY i.id) FROM invitations i
    WHERE i.server_id = s.id),
  'events', (SELECT json_agg(json_build_object('event_type', o.event_type, 'payload', o.payload)
    ORDER BY o.id) FROM community_outbox o WHERE o.server_id = s.id)
)
FROM servers s WHERE s.created_by_user_id = '00000000-0000-4000-8000-000000000174';
SQL
stage=deletion-fixture
"${compose[@]}" exec -T servers python /test-support/role-catalog-probe.py prepare-deletion
# Assignment/edit APIs are separate issues. Seed only this project's owned target.
"${compose[@]}" exec -T servers-db-test sh -c \
  'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' <<'SQL' >/dev/null
BEGIN;
SELECT id FROM servers
WHERE created_by_user_id = '00000000-0000-4000-8000-000000000174' FOR UPDATE;
INSERT INTO role_permissions (role_id, permission)
SELECT r.id, 'manage_messages' FROM roles r JOIN servers s ON s.id = r.server_id
WHERE s.created_by_user_id = '00000000-0000-4000-8000-000000000174'
  AND r.name = 'Delete assigned';
INSERT INTO membership_roles (server_id, membership_id, role_id)
SELECT s.id, m.id, r.id FROM servers s JOIN memberships m ON m.server_id = s.id
JOIN roles r ON r.server_id = s.id AND r.name = 'Delete assigned'
WHERE s.created_by_user_id = '00000000-0000-4000-8000-000000000174'
  AND m.user_id IN ('00000000-0000-4000-8000-000000000174', '00000000-0000-4000-8000-000000000175');
COMMIT;
SQL

deletion_snapshot() {
  # Non-secret fixture observations go to the private assertion process, never stdout.
  "${compose[@]}" exec -T servers-db-test sh -c \
    'exec psql -tA -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' <<'SQL' \
    | "${compose[@]}" exec -T servers python /test-support/role-catalog-probe.py deletion-snapshot "$1"
SELECT json_build_object(
  'default_role_id', s.default_role_id,
  'access_version', s.access_version,
  'text_channel_id', (SELECT c.id FROM channels c WHERE c.server_id = s.id AND c.kind = 'text' ORDER BY c.id LIMIT 1),
  'roles', (SELECT json_agg(json_build_object('id', r.id, 'name', r.name,
    'hierarchy_position', r.hierarchy_position, 'version', r.version) ORDER BY r.id)
    FROM roles r WHERE r.server_id = s.id),
  'permissions', COALESCE((SELECT json_agg(json_build_object('role_id', p.role_id, 'permission', p.permission)
    ORDER BY p.role_id, p.permission) FROM role_permissions p JOIN roles r ON r.id = p.role_id
    WHERE r.server_id = s.id), '[]'::json),
  'assignments', COALESCE((SELECT json_agg(json_build_object('role_id', mr.role_id, 'membership_id', mr.membership_id)
    ORDER BY mr.membership_id, mr.role_id) FROM membership_roles mr WHERE mr.server_id = s.id), '[]'::json),
  'memberships', (SELECT json_agg(m.id ORDER BY m.id) FROM memberships m WHERE m.server_id = s.id),
  'invitation_uses', (SELECT json_agg(i.use_count ORDER BY i.id) FROM invitations i WHERE i.server_id = s.id),
  'events', (SELECT json_agg(json_build_object('id', o.id, 'server_id', o.server_id,
    'event_type', o.event_type, 'access_version', o.access_version, 'payload', o.payload,
    'created_at', o.created_at, 'published_at', o.published_at) ORDER BY o.id)
    FROM community_outbox o WHERE o.server_id = s.id)
)
FROM servers s WHERE s.created_by_user_id = '00000000-0000-4000-8000-000000000174';
SQL
}

deletion_snapshot before
stage=deletion-denials
"${compose[@]}" exec -T servers python /test-support/role-catalog-probe.py deletion-denials
deletion_snapshot denied
stage=assigned-role-deletion
"${compose[@]}" exec -T servers python /test-support/role-catalog-probe.py deletion-success
deletion_snapshot after
stage=bootstrap-role-deletion
"${compose[@]}" exec -T servers python /test-support/role-catalog-probe.py bootstrap-deletion
deletion_snapshot bootstrap-after
stage=logout-and-revoked-session
"${compose[@]}" exec -T servers python /test-support/role-catalog-probe.py revoked
deletion_snapshot unchanged
stage=session-validation-unavailable
"${compose[@]}" stop users >/dev/null
"${compose[@]}" exec -T servers python /test-support/role-catalog-probe.py unavailable
deletion_snapshot unchanged
echo 'Role catalog, default selection, deletion and real join Gateway contract passed.'
