#!/usr/bin/env bash
set -Eeuo pipefail

env_file=${1:?usage: assert-notifications-migration-failure.sh ENV_FILE COMPOSE_FILE}
compose_file=${2:?usage: assert-notifications-migration-failure.sh ENV_FILE COMPOSE_FILE}
override_file=$(mktemp)
compose=(
  docker compose
  --project-name notifications-migration-failure
  --env-file "$env_file"
  -f "$compose_file"
  -f "$override_file"
)

cleanup() {
  "${compose[@]}" down --remove-orphans --volumes >/dev/null 2>&1 || true
  rm -f "$override_file"
}
trap cleanup EXIT

cat >"$override_file" <<'YAML'
services:
  notifications-migrations:
    entrypoint: ["/bin/sh", "-c"]
    command: ["exit 42"]
volumes:
  notifications_postgres_data:
    name: notifications-migration-failure-postgres
    external: false
  rabbitmq_data:
    name: notifications-migration-failure-rabbitmq
    external: false
YAML

"${compose[@]}" build notifications

up_status=0
if "${compose[@]}" up --detach --wait notifications; then
  up_status=0
else
  up_status=$?
fi

migration_exit=$(
  "${compose[@]}" ps --all --format '{{.Service}}={{.ExitCode}}' |
    awk -F= '$1 == "notifications-migrations" { print $2; exit }'
)
if [[ "$migration_exit" != "42" ]]; then
  echo "Expected notifications migration to exit 42, got ${migration_exit:-missing}." >&2
  exit 1
fi

if "${compose[@]}" ps --status running --services | grep --quiet --fixed-strings --line-regexp notifications; then
  echo 'Notifications API started despite a failed migration.' >&2
  exit 1
fi

if (( up_status == 0 )); then
  echo 'Compose reported success despite a failed notifications migration.' >&2
  exit 1
fi

echo 'Notifications migration failure blocks API startup.'
