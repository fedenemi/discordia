#!/usr/bin/env bash
set -Eeuo pipefail

env_file=$(realpath "${1:?usage: assert-server-icon-flow.sh ENV_FILE COMPOSE_FILE [CONTEXT_MAP_JSON]}")
compose_file=$(realpath "${2:?usage: assert-server-icon-flow.sh ENV_FILE COMPOSE_FILE [CONTEXT_MAP_JSON]}")
context_map=${3:-}
script_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
infra_directory=$(realpath "$script_directory/..")
temporary_directory=$(mktemp -d /tmp/discordia-server-icons.XXXXXX)
project="discordia-server-icons-$$"
stage=setup
compose=()
cdn_paused=0

cleanup() {
  local status=$?
  if (( cdn_paused )) && (( ${#compose[@]} )); then
    "${compose[@]}" unpause cdn >/dev/null 2>&1 || true
  fi
  if (( status != 0 )); then
    echo "Server icon assertion failed during: $stage" >&2
    if (( ${#compose[@]} )); then
      # State and exit codes omit commands, environment values and request payloads.
      "${compose[@]}" ps --all \
        --format 'table {{.Service}}\t{{.State}}\t{{.Health}}\t{{.ExitCode}}' >&2 || true
    fi
  fi
  if (( ${#compose[@]} )); then
    # Retain the image volume; deleting persistent storage requires authorization.
    "${compose[@]}" down --remove-orphans >/dev/null 2>&1 || true
  fi
  # Only this assertion's mktemp directory is removed; local volumes are untouched.
  [[ "$temporary_directory" == /tmp/discordia-server-icons.* ]] && rm -rf -- "$temporary_directory"
  return "$status"
}
trap cleanup EXIT

export USERS_AUTH_PRIVATE_KEY_PATH="$temporary_directory/keys/private.pem"
export USERS_AUTH_PUBLIC_KEY_PATH="$temporary_directory/keys/public.pem"
bash "$script_directory/prepare-users-auth-keypair.sh" generate "$temporary_directory/keys"
mkdir "$temporary_directory/state"
chmod 0777 "$temporary_directory/state"

# A generated standalone configuration permits test-only dependency removal and
# context substitution without modifying Compose or service production settings.
docker compose --env-file "$env_file" -f "$compose_file" config --format json >"$temporary_directory/base.json"
python3 "$script_directory/support/server-icon-probe.py" prepare-compose \
  "$temporary_directory/base.json" "$temporary_directory/compose.json" \
  "$infra_directory" "$temporary_directory/state" "$context_map"
compose=(docker compose --project-name "$project" -f "$temporary_directory/compose.json")

probe() {
  "${compose[@]}" exec -T servers python /test-support/server-icon-probe.py "$1"
}

stage=start-origin
"${compose[@]}" up --detach --build --wait cdn
origin_binding=$("${compose[@]}" port cdn 8000)
origin_port=${origin_binding##*:}
python3 "$script_directory/support/server-icon-probe.py" set-public-origin-port \
  "$temporary_directory/compose.json" "$origin_port"
stage=start-services
"${compose[@]}" up --detach --build --wait users servers identity-echo
"${compose[@]}" up --detach --build --wait gateway

stage=account-fixture
password_hash=$("${compose[@]}" run --rm --no-deps --entrypoint python users -c \
  'from argon2 import PasswordHasher; print(PasswordHasher().hash("correct horse battery staple"))')
"${compose[@]}" exec -T users-db-test sh -c \
  'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v password_hash="$1"' _ "$password_hash" <<'SQL' >/dev/null
INSERT INTO users (id, email, password_hash, status, is_staff, security_version)
VALUES ('00000000-0000-4000-8000-000000000265', 'server-icons@example.test',
        :'password_hash', 'active', false, 1);
INSERT INTO profiles (user_id, display_name, bio)
VALUES ('00000000-0000-4000-8000-000000000265', 'Icon learner', 'Test fixture');
SQL

stage=create-and-replay
probe create
stage=origin-contract
probe origin
stage=restart-persistence
"${compose[@]}" restart cdn servers >/dev/null
"${compose[@]}" up --detach --no-build --wait cdn servers >/dev/null
probe read
stage=provider-failure
# Keep the origin's DNS entry so Servers observes an HTTP timeout, not DNS loss.
cdn_paused=1
"${compose[@]}" pause cdn >/dev/null
probe failure
"${compose[@]}" unpause cdn >/dev/null
cdn_paused=0
probe read
stage=session-rejection
probe logout
echo 'Server icon Gateway workflow assertions passed.'
