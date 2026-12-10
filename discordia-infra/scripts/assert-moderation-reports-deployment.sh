#!/usr/bin/env bash
# Prove DIS-373 with disposable real Gateway, owner services and databases.
set -Eeuo pipefail
umask 077
export COMPOSE_BAKE=false

if [[ $# -ne 6 ]]; then
  echo 'Usage: assert-moderation-reports-deployment.sh ENV_FILE COMPOSE_FILE USERS_REPOSITORY GATEWAY_REPOSITORY SERVERS_REPOSITORY COMMUNICATIONS_REPOSITORY' >&2
  exit 2
fi

env_file=$(realpath "$1")
compose_file=$(realpath "$2")
users_repository=$(realpath "$3")
gateway_repository=$(realpath "$4")
servers_repository=$(realpath "$5")
communications_repository=$(realpath "$6")
infra_directory=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
for required in \
  "$env_file" \
  "$compose_file" \
  "$users_repository/Dockerfile" \
  "$gateway_repository/Dockerfile" \
  "$servers_repository/app/modules/community/reports_router.py" \
  "$communications_repository/app/modules/messages/internal_router.py"; do
  test -f "$required" || {
    echo 'A required moderation-report deployment input is missing.' >&2
    exit 2
  }
done

temporary_directory=$(mktemp -d /tmp/discordia-moderation-report-deployment.XXXXXX)
project="discordia-moderation-report-${temporary_directory##*.}"
project=${project,,}
state_directory="$temporary_directory/state"
mkdir "$state_directory"
chmod 0777 "$state_directory"
compose=()
communications_paused=0
stage=setup

cleanup() {
  local result=$?
  if (( communications_paused )) && (( ${#compose[@]} )); then
    "${compose[@]}" unpause communications >/dev/null 2>&1 || true
  fi
  if (( result != 0 )); then
    echo "Moderation-report deployment assertion failed during: $stage" >&2
    if (( ${#compose[@]} )); then
      "${compose[@]}" ps --all \
        --format 'table {{.Service}}\t{{.State}}\t{{.Health}}\t{{.ExitCode}}' \
        >"$temporary_directory/services.log" 2>&1 || true
      "${compose[@]}" logs --no-color --tail 200 \
        >"$temporary_directory/failure-runtime.log" 2>&1 || true
    fi
  fi
  if (( ${#compose[@]} )); then
    # This removes only the randomly named project and its three test-owned volumes.
    "${compose[@]}" down --volumes --remove-orphans \
      >"$temporary_directory/cleanup.log" 2>&1 || true
    docker image rm \
      "$project-users:test" \
      "$project-gateway:test" \
      "$project-servers:test" \
      "$project-communications:test" \
      >>"$temporary_directory/cleanup.log" 2>&1 || true
  fi
  if [[ $result == 0 ]]; then
    case "$temporary_directory" in
      /tmp/discordia-moderation-report-deployment.*)
        rm -rf -- "$temporary_directory"
        ;;
    esac
  else
    echo "Private diagnostics retained at: $temporary_directory" >&2
  fi
  return "$result"
}
trap cleanup EXIT

export USERS_AUTH_PRIVATE_KEY_PATH="$temporary_directory/keys/private.pem"
export USERS_AUTH_PUBLIC_KEY_PATH="$temporary_directory/keys/public.pem"
export COMMUNICATIONS_MONGODB_KEYFILE_PATH="$temporary_directory/mongodb.key"
bash "$infra_directory/scripts/prepare-users-auth-keypair.sh" generate \
  "$temporary_directory/keys" >"$temporary_directory/key-generation.log" 2>&1
bash "$infra_directory/database-init/mongodb/prepare-keyfile.sh" generate \
  "$temporary_directory/mongodb.key" >>"$temporary_directory/key-generation.log" 2>&1

docker compose --env-file "$env_file" -f "$compose_file" config --format json \
  >"$temporary_directory/base.json"
python3 "$infra_directory/scripts/support/prepare-moderation-reports-fixture.py" \
  "$temporary_directory/base.json" "$temporary_directory/compose.json" \
  "$infra_directory" "$state_directory" "$users_repository" \
  "$gateway_repository" "$servers_repository" "$communications_repository" \
  "$project"
compose=(docker compose --project-name "$project" -f "$temporary_directory/compose.json")
"${compose[@]}" config --quiet

stage=build-compatible-images
"${compose[@]}" build users communications servers gateway \
  >"$temporary_directory/build.log" 2>&1

# Deployment ordering is intentional: the provider is healthy first, the additive
# Servers migration is then applied, and only then does report-enabled Servers start.
stage=deploy-communications
"${compose[@]}" up --detach --no-deps --wait --wait-timeout 120 \
  communications-db-test rabbitmq-test \
  >"$temporary_directory/communications-start.log" 2>&1
# The Mongo image briefly exposes an initialization server before replacing it
# with the final replica-set process. Require consecutive authenticated TCP pings
# so bootstrap cannot race that handoff.
stable_pings=0
for _ in {1..30}; do
  if "${compose[@]}" exec -T communications-db-test bash -c \
    'mongosh --quiet --host 127.0.0.1 --port 27017 --username "$MONGO_INITDB_ROOT_USERNAME" --password "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin --eval "quit(db.adminCommand({ping:1}).ok ? 0 : 1)"' \
    >/dev/null 2>&1; then
    stable_pings=$((stable_pings + 1))
    (( stable_pings >= 4 )) && break
  else
    stable_pings=0
  fi
  sleep 1
done
test "$stable_pings" -ge 4
"${compose[@]}" run --rm --no-deps communications-db-bootstrap-test \
  >>"$temporary_directory/communications-start.log" 2>&1
"${compose[@]}" run --rm --no-deps communications-migrations-test \
  >>"$temporary_directory/communications-start.log" 2>&1
"${compose[@]}" up --detach --no-deps --wait --wait-timeout 90 communications \
  >>"$temporary_directory/communications-start.log" 2>&1

stage=apply-servers-migration
"${compose[@]}" up --detach --no-deps --wait --wait-timeout 90 servers-db-test \
  >"$temporary_directory/servers-migration.log" 2>&1
# PostgreSQL also exposes a temporary initialization process. Wait for the final
# TCP listener and initialized database to answer repeatedly before bootstrapping
# least-privilege roles and applying migrations.
stable_pings=0
for _ in {1..30}; do
  if "${compose[@]}" exec -T servers-db-test sh -c \
    'PGPASSWORD="$POSTGRES_PASSWORD" psql --host 127.0.0.1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --tuples-only --no-align --command "SELECT 1"' \
    | grep --quiet --fixed-strings '1'; then
    stable_pings=$((stable_pings + 1))
    (( stable_pings >= 4 )) && break
  else
    stable_pings=0
  fi
  sleep 1
done
test "$stable_pings" -ge 4
"${compose[@]}" run --rm --no-deps servers-db-bootstrap-test \
  >>"$temporary_directory/servers-migration.log" 2>&1
"${compose[@]}" run --rm --no-deps servers-migrations-test \
  >>"$temporary_directory/servers-migration.log" 2>&1
"${compose[@]}" exec -T servers-db-test sh -c \
  'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" --tuples-only --no-align --command "SELECT to_regclass('\''public.moderation_reports'\'') IS NOT NULL"' \
  | grep --quiet --fixed-strings 't'

stage=start-report-enabled-servers
"${compose[@]}" up --detach --no-deps --wait --wait-timeout 90 servers \
  >"$temporary_directory/servers-start.log" 2>&1

stage=start-users-and-gateway
"${compose[@]}" up --detach --wait --wait-timeout 180 users \
  >"$temporary_directory/users-start.log" 2>&1
"${compose[@]}" up --detach --no-deps --wait --wait-timeout 90 gateway \
  >"$temporary_directory/gateway-start.log" 2>&1

probe() {
  "${compose[@]}" exec -T -e PYTHONPATH=/app users \
    python /test-support/moderation-reports-deployment-probe.py "$1"
}

stage=create-list-and-concurrent-duplicate
probe setup

stage=communications-unavailable
# Keep Compose DNS stable so Servers observes provider timeout, not a routing typo.
communications_paused=1
"${compose[@]}" pause communications >/dev/null
probe provider-down
"${compose[@]}" unpause communications >/dev/null
communications_paused=0
"${compose[@]}" restart communications >/dev/null
"${compose[@]}" up --detach --no-deps --wait --wait-timeout 90 communications \
  >/dev/null
probe provider-recovered

stage=database-and-service-restart
"${compose[@]}" restart communications-db-test >/dev/null
"${compose[@]}" up --detach --no-deps --wait --wait-timeout 120 \
  communications-db-test >/dev/null
"${compose[@]}" restart communications >/dev/null
"${compose[@]}" up --detach --no-deps --wait --wait-timeout 90 communications \
  >/dev/null
"${compose[@]}" restart servers-db-test >/dev/null
"${compose[@]}" up --detach --no-deps --wait --wait-timeout 90 servers-db-test \
  >/dev/null
"${compose[@]}" restart servers >/dev/null
"${compose[@]}" up --detach --no-deps --wait --wait-timeout 90 servers \
  >/dev/null
probe restart-and-review

stage=server-deletion-cleanup
probe delete-server
server_id=$(python3 -c \
  'import json,sys; print(json.load(open(sys.argv[1], encoding="utf-8"))["server_id"])' \
  "$state_directory/moderation-reports.json")
"${compose[@]}" exec -T servers-db-test sh -c \
  'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" --tuples-only --no-align --command "SELECT count(*) FROM moderation_reports WHERE server_id = '\''$1'\''::uuid"' \
  _ "$server_id" | grep --quiet --fixed-strings '0'
unset server_id

stage=privacy-log-scan
"${compose[@]}" logs --no-color >"$temporary_directory/runtime.log" 2>&1
for forbidden in \
  'PRIVATE-DIS373-CONTENT-MUST-NOT-ENTER-LOGS' \
  'PRIVATE-DIS373-REASON-MUST-NOT-ENTER-LOGS' \
  'DIS-373 disposable acceptance password'; do
  if grep --quiet --fixed-strings "$forbidden" "$temporary_directory/runtime.log"; then
    echo 'A private moderation-report fixture value entered service logs.' >&2
    exit 1
  fi
done
python3 - "$state_directory/moderation-reports.json" <<'PY' |
import json
import sys

with open(sys.argv[1], encoding="utf-8") as source:
    state = json.load(source)
for account in state["accounts"].values():
    print(account["access_token"])
    print(account["refresh_token"])
PY
while IFS= read -r credential; do
  if grep --quiet --fixed-strings "$credential" "$temporary_directory/runtime.log"; then
    echo 'A disposable session credential entered service logs.' >&2
    exit 1
  fi
done

echo 'Moderation-report deployment assertions passed.'
