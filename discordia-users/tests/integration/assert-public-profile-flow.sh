#!/usr/bin/env bash
# Own a real Users/Servers/Gateway fixture without development ports or volumes.
set -Eeuo pipefail
umask 077
repository=$(realpath "$(dirname "${BASH_SOURCE[0]}")/../..")
workspace=$(dirname "$(dirname "$(git -C "$repository" rev-parse --path-format=absolute --git-common-dir)")")
infra=$(realpath "${DISCORDIA_INFRA_ROOT:-$workspace/discordia-infra}")
servers=$(realpath "${DISCORDIA_SERVERS_ROOT:-$repository/../discordia-servers}")
gateway=$(realpath "${DISCORDIA_GATEWAY_ROOT:-$workspace/discordia-gateway}")
temporary=$(mktemp -d /tmp/discordia-public-profile.XXXXXX)
project="discordia-public-profile-${temporary##*.}"
project=${project,,}
stage=prepare
compose=()
cleanup() {
  local result=$?
  if (( result != 0 )); then
    echo "Public profile assertion failed during $stage; private diagnostics: $temporary" >&2
    if (( ${#compose[@]} )); then "${compose[@]}" logs --no-color >"$temporary/services.log" 2>&1 || true; fi
  fi
  if (( ${#compose[@]} )); then "${compose[@]}" down --remove-orphans >"$temporary/cleanup.log" 2>&1 || true; fi
  if (( result == 0 )); then rm -rf -- "$temporary"; fi
  return "$result"
}
trap cleanup EXIT
export USERS_AUTH_PRIVATE_KEY_PATH="$temporary/keys/private.pem"
export USERS_AUTH_PUBLIC_KEY_PATH="$temporary/keys/public.pem"
bash "$infra/scripts/prepare-users-auth-keypair.sh" generate "$temporary/keys" >/dev/null
docker compose --env-file "$infra/.env.test.example" -f "$infra/compose.test.yaml" config --format json >"$temporary/base.json"
python3 "$repository/tests/integration/public_profile_flow_probe.py" prepare \
  "$temporary/base.json" "$temporary/compose.json" "$repository" "$servers" "$gateway" "$project"
compose=(docker compose --project-name "$project" -f "$temporary/compose.json")
stage=startup
"${compose[@]}" build users servers gateway >"$temporary/startup.log" 2>&1
"${compose[@]}" up --detach --no-build --wait users servers identity-echo gateway >>"$temporary/startup.log" 2>&1
stage=fixtures
password_hash=$("${compose[@]}" exec -T users python -c \
  'from argon2 import PasswordHasher; print(PasswordHasher().hash("public-profile-test-only-password"))')
"${compose[@]}" exec -T users-db-test sh -c \
  'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -v password_hash="$1"' _ "$password_hash" <<'SQL' >"$temporary/fixtures.log" 2>&1
INSERT INTO users (id, email, password_hash, status, is_staff) VALUES
('00000000-0000-4000-8000-000000000243', 'viewer@example.test', :'password_hash', 'active', true),
('00000000-0000-4000-8000-000000000244', 'target@example.test', :'password_hash', 'active', false),
('00000000-0000-4000-8000-000000000245', 'other@example.test', :'password_hash', 'active', false),
('00000000-0000-4000-8000-000000000246', 'suspended@example.test', :'password_hash', 'suspended', false);
INSERT INTO profiles (user_id, display_name, bio, avatar_url, custom_status) VALUES
('00000000-0000-4000-8000-000000000243', 'Viewer', '', NULL, ''),
('00000000-0000-4000-8000-000000000244', 'Public target', 'Public target biography', 'https://images.example.test/target.png', 'Excluded from this view'),
('00000000-0000-4000-8000-000000000245', 'Other viewer', '', NULL, ''),
('00000000-0000-4000-8000-000000000246', 'Unavailable target', '', NULL, '');
SQL
stage=gateway-profile-and-membership
"${compose[@]}" exec -T users python /public-profile-tests/public_profile_flow_probe.py verify >"$temporary/probe.log" 2>&1
cat "$temporary/probe.log"
