#!/usr/bin/env bash
# Exercise the Users preference against project-owned, disposable dependencies.
set -Eeuo pipefail
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
infra="$(cd "${DISCORDIA_INFRA_ROOT:-$repo/../discordia-infra}" && pwd)"
temporary="$(mktemp -d /tmp/discordia-activity-preference.XXXXXX)"
project="discordia-activity-preference-$$"
cat > "$temporary/ports.yaml" <<'YAML'
services:
  users-db-test:
    ports: !override
      - "127.0.0.1::5432"
  rabbitmq-test:
    ports: !override
      - "127.0.0.1::5672"
YAML
compose=(docker compose --project-name "$project" --env-file "$infra/.env.test.example"
  -f "$infra/compose.test.yaml" -f "$temporary/ports.yaml")
cleanup() {
  local result=$?
  "${compose[@]}" down --remove-orphans >/dev/null 2>&1 || true
  rm -rf -- "$temporary"
  return "$result"
}
trap cleanup EXIT
"${compose[@]}" up -d --wait users-db-test rabbitmq-test
"${compose[@]}" run --rm users-db-bootstrap-test
db_port="$("${compose[@]}" port users-db-test 5432)"
broker_port="$("${compose[@]}" port rabbitmq-test 5672)"
DB_PORT="${db_port##*:}" BROKER_PORT="${broker_port##*:}" \
  "$repo/.venv/bin/python" - "$infra/.env.test.example" "$temporary/test.env" <<'PY'
import os
import sys
from pathlib import Path

source, target = map(Path, sys.argv[1:])
changes = {"USERS_DATABASE_HOST": "127.0.0.1", "USERS_DATABASE_PORT": os.environ["DB_PORT"],
           "RABBITMQ_HOST": "127.0.0.1", "RABBITMQ_PORT": os.environ["BROKER_PORT"]}
lines = source.read_text().splitlines()
target.write_text("\n".join(f"{key}={changes[key]}" if (key := line.partition("=")[0]) in changes else line for line in lines) + "\n")
PY
cd "$repo"
RUN_POSTGRES_INTEGRATION_TESTS=1 RUN_RABBITMQ_INTEGRATION_TESTS=1 \
SKIP_POSTGRES_SCHEMA_RESET=1 TEST_DATABASE_ENV_FILE="$temporary/test.env" \
RABBITMQ_TEST_ENV_FILE="$temporary/test.env" \
  .venv/bin/pytest -q tests/integration/test_activity_preference_postgres.py
