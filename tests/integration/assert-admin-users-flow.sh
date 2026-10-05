#!/usr/bin/env bash
# Exercise real Gateway session validation and Users discovery in an isolated stack.
set -Eeuo pipefail
repository=$(realpath "$(dirname "${BASH_SOURCE[0]}")/../..")
env_file=$(realpath "${1:-$repository/../discordia-infra/.env.test.example}")
compose_file=$(realpath "${2:-$repository/../discordia-infra/compose.test.yaml}")
infra=$(dirname "$compose_file")
temporary=$(mktemp -d /tmp/discordia-admin-users.XXXXXX)
project="discordia-admin-users-$$"
compose=()
stage=prepare

cleanup() {
  local result=$?
  if (( result != 0 )); then
    echo "Administrative users assertion failed during: $stage" >&2
  fi
  if (( ${#compose[@]} )); then
    "${compose[@]}" down --remove-orphans >/dev/null 2>&1 || true
  fi
  [[ "$temporary" == /tmp/discordia-admin-users.* ]] && rm -rf -- "$temporary"
  return "$result"
}
trap cleanup EXIT

export USERS_AUTH_PRIVATE_KEY_PATH="$temporary/keys/private.pem"
export USERS_AUTH_PUBLIC_KEY_PATH="$temporary/keys/public.pem"
bash "$infra/scripts/prepare-users-auth-keypair.sh" generate "$temporary/keys"
mkdir "$temporary/state"
chmod 0700 "$temporary/state"
docker compose --env-file "$env_file" -f "$compose_file" config --format json >"$temporary/base.json"
python3 "$repository/tests/integration/admin_users_probe.py" prepare \
  "$temporary/base.json" "$temporary/compose.json" "$repository" "$temporary/state" "$project"
compose=(docker compose --project-name "$project" -f "$temporary/compose.json")

stage=start
"${compose[@]}" build users gateway
"${compose[@]}" up --detach --wait users identity-echo
"${compose[@]}" up --detach --wait gateway

stage=fixtures
password_hash=$("${compose[@]}" exec -T users python -c \
  'from argon2 import PasswordHasher; print(PasswordHasher().hash("administrative-test-only-password"))')
"${compose[@]}" exec -T users-db-test sh -c \
  'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -v password_hash="$1"' _ "$password_hash" <<'SQL' >/dev/null
INSERT INTO users (id, email, password_hash, status, is_staff, created_at) VALUES
('00000000-0000-4000-8000-000000000243', 'alpha-staff@example.test', :'password_hash', 'active', true, '2026-10-01'),
('00000000-0000-4000-8000-000000000244', 'beta-member@example.test', :'password_hash', 'active', false, '2026-10-01'),
('00000000-0000-4000-8000-000000000245', 'other-target@example.test', :'password_hash', 'suspended', false, '2026-10-01');
INSERT INTO profiles (user_id, display_name) VALUES
('00000000-0000-4000-8000-000000000243', 'Staff fixture'),
('00000000-0000-4000-8000-000000000244', 'Member fixture'),
('00000000-0000-4000-8000-000000000245', 'Alpha target');
SQL

stage=list-and-forgery
"${compose[@]}" exec -T users python /test-support/admin_users_probe.py verify
stage=reactivation-session
"${compose[@]}" exec -T users python /test-support/reactivation_probe.py capture
# Fixture-only suspension leaves old sessions unrevoked to prove reactivation
# cannot rehabilitate their refresh credentials even without DIS-237.
"${compose[@]}" exec -T users-db-test sh -c \
  'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' <<'SQL' >/dev/null
UPDATE users SET status = 'suspended', security_version = security_version + 1
WHERE id = '00000000-0000-4000-8000-000000000244';
SQL
stage=reactivation
"${compose[@]}" exec -T users python /test-support/reactivation_probe.py verify
"${compose[@]}" exec -T users-db-test sh -c \
  'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' <<'SQL' >/dev/null
DO $$
BEGIN
  IF (SELECT count(*) FROM account_actions
      WHERE user_id = '00000000-0000-4000-8000-000000000244'
      AND actor_user_id = '00000000-0000-4000-8000-000000000243'
      AND action = 'reactivated' AND security_version = 3) <> 1 THEN
    RAISE EXCEPTION 'Expected one attributed reactivation';
  END IF;
END $$;
SQL
stage=revoke-staff
"${compose[@]}" exec -T users-db-test sh -c \
  'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' <<'SQL' >/dev/null
UPDATE users SET is_staff = false WHERE id = '00000000-0000-4000-8000-000000000243';
SQL
"${compose[@]}" exec -T users python /test-support/admin_users_probe.py revoked
"${compose[@]}" exec -T users-db-test sh -c \
  'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' <<'SQL' >/dev/null
UPDATE users SET is_staff = true WHERE id = '00000000-0000-4000-8000-000000000243';
SQL
stage=logout
"${compose[@]}" exec -T users python /test-support/admin_users_probe.py logout
stage=suspend-actor
"${compose[@]}" exec -T users-db-test sh -c \
  'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' <<'SQL' >/dev/null
UPDATE users SET status = 'suspended' WHERE id = '00000000-0000-4000-8000-000000000243';
SQL
"${compose[@]}" exec -T users python /test-support/admin_users_probe.py suspended
echo 'Administrative users and reactivation Gateway contract passed.'
