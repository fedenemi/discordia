#!/usr/bin/env bash
# Exercise settings through real Gateway sessions without changing a developer stack.
set -Eeuo pipefail
umask 077
infra=$(realpath "${1:?usage: assert-settings-live.sh INFRA_DIRECTORY SERVERS_DIRECTORY}")
repository=$(realpath "${2:?usage: assert-settings-live.sh INFRA_DIRECTORY SERVERS_DIRECTORY}")
communications=$(realpath "$(dirname "${BASH_SOURCE[0]}")/..")
# A second maintained probe reuses this same isolated real-service harness.
probe_file=$(realpath "${3:-$communications/scripts/support/settings-live-probe.py}")
temporary_directory=$(mktemp -d /tmp/discordia-settings.XXXXXX)
project="discordia-settings-${temporary_directory##*.}"
project=${project,,}
compose=()
stage=prepare
startup_pid=

stop_startup() {
  if [[ -n "$startup_pid" ]]; then
    # Only this fixture's setsid-created startup/build group is signalled.
    kill -TERM -- "-$startup_pid" 2>/dev/null || true
    wait "$startup_pid" 2>/dev/null || true
    startup_pid=
  fi
}

cleanup() {
  local result=$?
  stop_startup
  if (( result != 0 )); then echo "Settings runtime assertion failed during: $stage" >&2; fi
  if (( ${#compose[@]} )); then
    "${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true
    docker image ls --format '{{.Repository}}:{{.Tag}}' |
      while read -r image; do
        if [[ "$image" == "$project-"* ]]; then docker image rm "$image" >/dev/null 2>&1 || true; fi
      done
  fi
  if (( result == 0 )); then
    [[ "$temporary_directory" == /tmp/discordia-settings.* ]] && rm -rf -- "$temporary_directory"
  else
    echo "Private diagnostic files retained at $temporary_directory" >&2
  fi
  return "$result"
}
trap cleanup EXIT

test -f "$infra/.env"
# Expanded credentials remain in this private directory and never enter output.
docker compose --project-directory "$infra" --env-file "$infra/.env" config --format json \
  >"$temporary_directory/source.json"
mkdir "$temporary_directory/state"
chmod 0777 "$temporary_directory/state"
python3 "$repository/scripts/support/settings-probe.py" prepare \
  "$temporary_directory/source.json" "$temporary_directory/compose.json" \
  "$repository" "$communications" "$temporary_directory/state" "$project" \
  "$infra" "$temporary_directory/infra"
python3 "$probe_file" configure "$temporary_directory/compose.json"
# The isolated base names the same services/volumes as local-up's network overlay.
# An explicit file also prevents inherited caller overrides affecting teardown.
compose=(docker compose --project-name "$project" --env-file "$temporary_directory/infra/.env"
  --project-directory "$temporary_directory/infra" -f "$temporary_directory/compose.json")

stage=local-up
COMPOSE_FILE="$temporary_directory/compose.json" COMPOSE_PROJECT_NAME="$project" \
  COMPOSE_PATH_SEPARATOR=: COMPOSE_PARALLEL_LIMIT=1 \
  setsid bash "$temporary_directory/infra/scripts/local-up.sh" >"$temporary_directory/local-up.log" 2>&1 &
startup_pid=$!
runtime_ready=false
ready_attempts=${SETTINGS_LIVE_READY_ATTEMPTS:-180}
if [[ ! "$ready_attempts" =~ ^[1-9][0-9]*$ ]]; then
  echo 'SETTINGS_LIVE_READY_ATTEMPTS must be a positive integer' >&2
  exit 1
fi
for ((attempt = 1; attempt <= ready_attempts; attempt++)); do
  if python3 "$repository/scripts/support/settings-probe.py" ready \
    "$temporary_directory/compose.json" "$project" >/dev/null 2>&1; then
    runtime_ready=true
    break
  fi
  if ! kill -0 "$startup_pid" 2>/dev/null; then break; fi
  sleep 2
done
if [[ "$runtime_ready" != true ]]; then
  "${compose[@]}" logs --no-color >"$temporary_directory/container.log" 2>&1 || true
  echo 'Isolated service startup failed; inspect private diagnostics without exposing credentials' >&2
  exit 1
fi
stop_startup
echo 'Isolated local-up services are healthy; unrelated APK packaging is excluded'

stage=identity-fixtures
password_hash=$("${compose[@]}" exec -T users python -c \
  'from argon2 import PasswordHasher; print(PasswordHasher().hash("settings-runtime-test-only-password"))')
"${compose[@]}" exec -T users-db sh -c \
  'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -v password_hash="$1"' \
  _ "$password_hash" <<'SQL' >/dev/null
INSERT INTO users (id, email, password_hash, status, is_staff, security_version)
VALUES
('00000000-0000-4000-8000-000000003051', 'settings-owner@example.test', :'password_hash', 'active', false, 1),
('00000000-0000-4000-8000-000000003052', 'settings-member@example.test', :'password_hash', 'active', false, 1);
INSERT INTO profiles (user_id, display_name, bio)
VALUES
('00000000-0000-4000-8000-000000003051', 'Settings owner', ''),
('00000000-0000-4000-8000-000000003052', 'Settings member', '');
SQL
unset password_hash

stage=gateway-settings-live
"${compose[@]}" exec -T communications python /settings-live-probe.py verify &
probe_pid=$!
for attempt in {1..150}; do
  [[ -e "$temporary_directory/state/settings-subscribed" ]] && break
  kill -0 "$probe_pid" 2>/dev/null || { wait "$probe_pid"; exit 1; }
  sleep 0.1
done
test -e "$temporary_directory/state/settings-subscribed"
for service in communications communications-replica; do
  "${compose[@]}" exec -T "$service" python - <<'PY'
from pathlib import Path
rows = Path('/proc/net/tcp').read_text().splitlines()[1:]
connections = [row for row in rows if row.split()[1].endswith(':1F40')
               and row.split()[3] == '01' and not row.split()[2].startswith('0100007F:')]
assert len(connections) == 1, 'Expected exactly one established Gateway socket per instance'
PY
done
touch "$temporary_directory/state/settings-instances-verified"
wait "$probe_pid"
evidence_directory=$(mktemp -d /tmp/discordia-settings-evidence.XXXXXX)
cp "$temporary_directory/state/settings-live-evidence.json" "$evidence_directory/protocol.json"
git -C "$repository" rev-parse HEAD >"$evidence_directory/servers-revision.txt"
git -C "$communications" rev-parse HEAD >"$evidence_directory/communications-base.txt"
echo "Safe raw protocol evidence: $evidence_directory"
echo "Isolated real-Gateway live assertion passed: ${probe_file##*/}"
