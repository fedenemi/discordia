#!/usr/bin/env bash
set -Eeuo pipefail

# Prove that DIS-373 configuration reaches only the Servers runtime and that
# migrations and Communications readiness fence report-enabled startup.
env_file=${1:?usage: assert-moderation-reports-compose-contract.sh ENV_FILE COMPOSE_FILE}
compose_file=${2:?usage: assert-moderation-reports-compose-contract.sh ENV_FILE COMPOSE_FILE}

test "$(grep --count '^SERVERS_COMMUNICATIONS_BASE_URL=http://communications:8000$' "$env_file")" = '1'
test "$(grep --count '^SERVERS_COMMUNICATIONS_TIMEOUT_SECONDS=2$' "$env_file")" = '1'

temporary_directory=$(mktemp -d /tmp/discordia-moderation-reports-compose.XXXXXX)
trap 'rm -rf -- "$temporary_directory"' EXIT
sentinel_url=http://moderation-report-target.test:8123

SERVERS_COMMUNICATIONS_BASE_URL="$sentinel_url" \
SERVERS_COMMUNICATIONS_TIMEOUT_SECONDS=7 \
  docker compose --env-file "$env_file" -f "$compose_file" config --format json \
    >"$temporary_directory/config.json"

python3 - "$temporary_directory/config.json" "$sentinel_url" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as source:
    model = json.load(source)
sentinel_url = sys.argv[2]
services = model["services"]
servers = services["servers"]
environment = servers["environment"]

assert environment["COMMUNICATIONS_BASE_URL"] == sentinel_url
assert environment["COMMUNICATIONS_TIMEOUT_SECONDS"] == "7"
assert environment["INTERNAL_SERVICE_AUTH_HEADER"]
assert environment["INTERNAL_SERVICE_CREDENTIAL"]

migration_name = next(
    name for name in ("servers-migrations", "servers-migrations-test") if name in services
)
assert servers["depends_on"][migration_name]["condition"] == "service_completed_successfully"
assert servers["depends_on"]["communications"]["condition"] == "service_healthy"

migration_environment = services[migration_name].get("environment", {})
for key in (
    "COMMUNICATIONS_BASE_URL",
    "COMMUNICATIONS_TIMEOUT_SECONDS",
    "INTERNAL_SERVICE_AUTH_HEADER",
    "INTERNAL_SERVICE_CREDENTIAL",
):
    assert key not in migration_environment

# The prefixed operator settings are interpolation names, never container names.
for service in services.values():
    current = service.get("environment", {})
    assert "SERVERS_COMMUNICATIONS_BASE_URL" not in current
    assert "SERVERS_COMMUNICATIONS_TIMEOUT_SECONDS" not in current

# Notifications owns another Communications URL. The unique report-target value
# must still reach only Servers, and no public client may receive internal auth.
owners = [
    name
    for name, service in services.items()
    if sentinel_url in service.get("environment", {}).values()
]
assert owners == ["servers"]
for name in ("web", "app", "mobile"):
    service = services.get(name)
    if service is None:
        continue
    client_environment = service.get("environment", {})
    client_build_args = service.get("build", {}).get("args", {})
    for key in (
        "INTERNAL_SERVICE_AUTH_HEADER",
        "INTERNAL_SERVICE_CREDENTIAL",
        "DISCORDIA_BACKEND_SERVICE_CREDENTIAL",
        "COMMUNICATIONS_BASE_URL",
    ):
        assert key not in client_environment
        assert key not in client_build_args

assert environment["INTERNAL_SERVICE_CREDENTIAL"] == services["communications"][
    "environment"
]["INTERNAL_SERVICE_CREDENTIAL"]
PY

echo 'Moderation-report Compose contract assertions passed.'
