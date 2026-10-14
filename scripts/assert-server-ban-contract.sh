#!/usr/bin/env bash
# Verify Gateway ban/revocation/rejoin and real membership consumers.
set -Eeuo pipefail
umask 077
infra=$(realpath "${1:?usage: assert-server-ban-contract.sh INFRA_DIRECTORY}")
repository=$(realpath "$(dirname "${BASH_SOURCE[0]}")/..")
temporary_directory=$(mktemp -d /tmp/discordia-ban.XXXXXX)
project="discordia-ban-${temporary_directory##*.}"
project=${project,,}
compose=()
stage=prepare

cleanup() {
  local result=$?
  if (( result != 0 )); then echo "Ban runtime assertion failed during: $stage" >&2; fi
  if (( ${#compose[@]} )); then
    "${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true
    docker image ls --format '{{.Repository}}:{{.Tag}}' |
      while read -r image; do
        if [[ "$image" == "$project-"* ]]; then docker image rm "$image" >/dev/null 2>&1 || true; fi
      done
  fi
  if (( result == 0 )); then
    [[ "$temporary_directory" == /tmp/discordia-ban.* ]] && rm -rf -- "$temporary_directory"
  else
    echo "Private diagnostic files retained at $temporary_directory" >&2
  fi
  return "$result"
}
trap cleanup EXIT

# The existing ignored Infra environment is consumed without printing or rewriting it.
test -f "$infra/.env"
docker compose --project-directory "$infra" --env-file "$infra/.env" \
  -f "$infra/compose.yaml" config --format json >"$temporary_directory/source.json"
mkdir "$temporary_directory/state"
# Parent is private; only this isolated container needs to write mode-0600 state.
chmod 0777 "$temporary_directory/state"
python3 "$repository/scripts/support/server-ban-probe.py" prepare \
  "$temporary_directory/source.json" "$temporary_directory/compose.json" \
  "$repository" "$temporary_directory/state" "$project"
compose=(docker compose --project-name "$project" -f "$temporary_directory/compose.json")

stage=local-up
# Preparation retains one build per shared image; bound Compose work on this host.
COMPOSE_FILE="$temporary_directory/compose.json" COMPOSE_PROJECT_NAME="$project" \
  COMPOSE_PARALLEL_LIMIT=1 \
  bash "$infra/scripts/local-up.sh" >"$temporary_directory/local-up.log" 2>&1 || {
    # Compose input contains credentials: retain logs privately and expose only the stage.
    "${compose[@]}" logs --no-color >"$temporary_directory/container.log" 2>&1 || true
    echo "Isolated local-up failed; inspect Docker service state without exposing credentials" >&2
    exit 1
  }

stage=identity-fixtures
password_hash=$("${compose[@]}" exec -T users python -c \
  'from argon2 import PasswordHasher; print(PasswordHasher().hash("ban-runtime-test-only-password"))')
"${compose[@]}" exec -T users-db sh -c \
  'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -v password_hash="$1"' \
  _ "$password_hash" <<'SQL' >/dev/null
INSERT INTO users (id, email, password_hash, status, is_staff, security_version)
VALUES
('00000000-0000-4000-8000-000000002121', 'ban-owner@example.test', :'password_hash', 'active', false, 1),
('00000000-0000-4000-8000-000000002122', 'ban-member@example.test', :'password_hash', 'active', false, 1);
INSERT INTO profiles (user_id, display_name, bio)
VALUES
('00000000-0000-4000-8000-000000002121', 'Ban owner', ''),
('00000000-0000-4000-8000-000000002122', 'Ban member', '');
SQL
unset password_hash

stage=gateway-bootstrap
"${compose[@]}" exec -T communications python /test-support/ban.py bootstrap
server_id=$("${compose[@]}" exec -T communications python -c \
  'import json; print(json.load(open("/test-state/ban.json"))["server_id"])')
original_membership_id=$("${compose[@]}" exec -T communications python -c \
  'import json; print(json.load(open("/test-state/ban.json"))["membership_id"])')

projection() {
  local membership_id=${1:-$original_membership_id}
  "${compose[@]}" exec -T notifications-db sh -c \
    'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -At -c "$1"' \
    _ "SELECT is_active::text || ':' || access_version::text FROM membership_read_scopes WHERE server_id='$server_id' AND user_id='00000000-0000-4000-8000-000000002122' AND membership_id='$membership_id'" \
    2>/dev/null
}

await_projection() {
  local expected=$1
  local membership_id=${2:-$original_membership_id}
  for attempt in {1..60}; do
    if [[ "$(projection "$membership_id")" == "$expected" ]]; then return; fi
    sleep 1
  done
  echo "Notifications membership projection did not reach expected state" >&2
  return 1
}

stage=join-projection
await_projection true:2
stage=gateway-ban-and-socket-eviction
"${compose[@]}" exec -T communications python /test-support/ban.py verify
stage=removal-projection
await_projection false:3
echo 'Notifications consumed membership removal at access_version 3'

stage=committed-producer-evidence
evidence=$("${compose[@]}" exec -T servers-db sh -c \
  'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -At -c "$1"' \
  _ "SELECT (SELECT count(*) FROM server_bans WHERE server_id='$server_id' AND revoked_at IS NULL), (SELECT count(*) FROM memberships WHERE server_id='$server_id' AND user_id='00000000-0000-4000-8000-000000002122'), (SELECT count(*) FROM community_outbox WHERE server_id='$server_id' AND payload->>'present'='false' AND published_at IS NOT NULL), (SELECT use_count FROM invitations WHERE server_id='$server_id'), (SELECT access_version FROM servers WHERE id='$server_id')")
test "$evidence" = '1|0|1|1|3'
echo 'Retained ban, membership deletion, one published removal, unchanged invitation uses and version passed'

stage=gateway-revocation
"${compose[@]}" exec -T communications python /test-support/ban.py revoke
stage=revocation-producer-evidence
evidence=$("${compose[@]}" exec -T servers-db sh -c \
  'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -At -c "$1"' \
  _ "SELECT (SELECT count(*) FROM server_bans WHERE server_id='$server_id' AND revoked_at IS NOT NULL AND revoked_by_user_id='00000000-0000-4000-8000-000000002121'), (SELECT count(*) FROM memberships WHERE server_id='$server_id' AND user_id='00000000-0000-4000-8000-000000002122'), (SELECT count(*) FROM community_outbox WHERE server_id='$server_id'), (SELECT use_count FROM invitations WHERE server_id='$server_id'), (SELECT access_version FROM servers WHERE id='$server_id')")
test "$evidence" = '1|0|3|1|3'
test "$(projection)" = 'false:3'
echo 'Revocation retained audit without membership, outbox, invitation-use or version changes'

stage=gateway-rejoin
"${compose[@]}" exec -T communications python /test-support/ban.py rejoin
stage=rejoin-projection
rejoined_membership_id=$("${compose[@]}" exec -T communications python -c \
  'import json; print(json.load(open("/test-state/ban.json"))["rejoined_membership_id"])')
test "$rejoined_membership_id" != "$original_membership_id"
await_projection true:4 "$rejoined_membership_id"
test "$(projection)" = 'false:3'
stage=rejoin-producer-evidence
evidence=$("${compose[@]}" exec -T servers-db sh -c \
  'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -At -c "$1"' \
  _ "SELECT (SELECT count(*) FROM server_bans WHERE server_id='$server_id' AND revoked_at IS NOT NULL), (SELECT count(*) FROM memberships WHERE server_id='$server_id' AND id='$rejoined_membership_id'), (SELECT count(*) FROM community_outbox WHERE server_id='$server_id' AND payload->>'user_id'='00000000-0000-4000-8000-000000002122' AND payload->>'present'='true' AND published_at IS NOT NULL), (SELECT use_count FROM invitations WHERE server_id='$server_id'), (SELECT access_version FROM servers WHERE id='$server_id')")
test "$evidence" = '1|1|2|2|4'
echo 'New membership, one additional invitation use and published join projected at version 4'
echo 'DIS-212 and DIS-214 real-system contracts passed'
