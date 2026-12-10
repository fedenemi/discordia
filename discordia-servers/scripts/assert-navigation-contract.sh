#!/usr/bin/env bash
# Verify moderation roster access and navigation with real Users, Gateway and Servers.
set -Eeuo pipefail
umask 077

env_file=$(realpath "${1:?usage: assert-navigation-contract.sh ENV_FILE COMPOSE_FILE}")
compose_file=$(realpath "${2:?usage: assert-navigation-contract.sh ENV_FILE COMPOSE_FILE}")
repository=$(realpath "$(dirname "${BASH_SOURCE[0]}")/..")
infra=$(dirname "$compose_file")
temporary_directory=$(mktemp -d /tmp/discordia-navigation.XXXXXX)
project_suffix=${temporary_directory##*.}
project_suffix=${project_suffix,,}
project="discordia-navigation-$$-$project_suffix"
compose=()
stage=prepare

cleanup() {
  local result=$?
  if (( result != 0 )); then
    echo "Navigation assertion failed during: $stage" >&2
  fi
  if (( ${#compose[@]} )); then
    "${compose[@]}" down --remove-orphans >/dev/null 2>&1 || true
    docker image rm "$project-users:test" "$project-servers:test" \
      "$project-gateway:test" >/dev/null 2>&1 || true
  fi
  [[ "$temporary_directory" == /tmp/discordia-navigation.* ]] && rm -rf -- "$temporary_directory"
  return "$result"
}
trap cleanup EXIT

export USERS_AUTH_PRIVATE_KEY_PATH="$temporary_directory/keys/private.pem"
export USERS_AUTH_PUBLIC_KEY_PATH="$temporary_directory/keys/public.pem"
bash "$infra/scripts/prepare-users-auth-keypair.sh" generate "$temporary_directory/keys"
mkdir "$temporary_directory/state"
# The parent is private; only the isolated non-root runtime writes 0600 session state.
chmod 0777 "$temporary_directory/state"
docker compose --env-file "$env_file" -f "$compose_file" config --format json \
  >"$temporary_directory/base.json"
python3 "$repository/scripts/support/admin-server-list-probe.py" prepare \
  "$temporary_directory/base.json" "$temporary_directory/compose.json" \
  "$repository" "$temporary_directory/state" "$project"
python3 "$repository/scripts/support/role-catalog-probe.py" contexts \
  "$temporary_directory/compose.json" "$repository" "$project"
compose=(docker compose --project-name "$project" -f "$temporary_directory/compose.json")

stage=start
# Migration jobs share the runtime image; build each isolated tag once.
if docker buildx version >/dev/null 2>&1; then
  "${compose[@]}" build users servers gateway
else
  COMPOSE_BAKE=false "${compose[@]}" build users servers gateway
fi
"${compose[@]}" up --detach --wait users servers identity-echo
"${compose[@]}" up --detach --wait gateway

stage=identity-fixtures
password_hash=$("${compose[@]}" exec -T users python -c \
  'from argon2 import PasswordHasher; print(PasswordHasher().hash("administrative-test-only-password"))')
"${compose[@]}" exec -T users-db-test sh -c \
  'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -v password_hash="$1"' \
  _ "$password_hash" <<'SQL' >/dev/null
INSERT INTO users (id, email, password_hash, status, is_staff, security_version)
VALUES
('00000000-0000-4000-8000-000000000275', 'navigation-owner@example.test', :'password_hash', 'active', false, 1),
('00000000-0000-4000-8000-000000000276', 'navigation-moderator@example.test', :'password_hash', 'active', false, 1),
('00000000-0000-4000-8000-000000000277', 'navigation-member@example.test', :'password_hash', 'active', false, 1),
('00000000-0000-4000-8000-000000000278', 'navigation-administrator@example.test', :'password_hash', 'active', false, 1),
('00000000-0000-4000-8000-000000000279', 'navigation-ban_moderator@example.test', :'password_hash', 'active', false, 1),
('00000000-0000-4000-8000-000000000280', 'navigation-role_manager@example.test', :'password_hash', 'active', false, 1),
('00000000-0000-4000-8000-000000000281', 'navigation-unassigned@example.test', :'password_hash', 'active', false, 1);
INSERT INTO profiles (user_id, display_name, bio)
SELECT id, email, '' FROM users;
SQL

stage=navigation-fixtures
"${compose[@]}" exec -T servers python /test-support/navigation-probe.py bootstrap
stage=navigation-and-forgery
"${compose[@]}" exec -T servers python /test-support/navigation-probe.py verify
stage=persisted-ordering
"${compose[@]}" exec -T servers python /test-support/navigation-probe.py ordering
stage=revocation
"${compose[@]}" exec -T servers python /test-support/navigation-probe.py revoked
echo 'Navigation and moderation roster Gateway contract passed.'
