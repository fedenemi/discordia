#!/usr/bin/env bash
set -Eeuo pipefail

# Prove that the public Infra settings become Users-only runtime configuration.
env_file=${1:?usage: assert-two-factor-compose-contract.sh ENV_FILE COMPOSE_FILE}
compose_file=${2:?usage: assert-two-factor-compose-contract.sh ENV_FILE COMPOSE_FILE}

test "$(grep --count '^TWO_FACTOR_ENABLED=false$' "$env_file")" = '1'
test "$(grep --count '^TOTP_ENVELOPE_KEY_ID=[A-Za-z0-9._-]\{1,64\}$' "$env_file")" = '1'
test "$(grep --count '^TOTP_ENVELOPE_KEY=$' "$env_file")" = '1'

key_id=$(sed -n 's/^TOTP_ENVELOPE_KEY_ID=//p' "$env_file")
test_key=$(python3 - <<'PY'
import base64
import secrets

print(base64.urlsafe_b64encode(secrets.token_bytes(32)).decode().rstrip("="))
PY
)

temporary_directory=$(mktemp -d /tmp/discordia-two-factor-compose.XXXXXX)
trap 'rm -rf -- "$temporary_directory"' EXIT

TWO_FACTOR_ENABLED=false \
TOTP_ENVELOPE_KEY_ID="$key_id" \
TOTP_ENVELOPE_KEY= \
  docker compose --env-file "$env_file" -f "$compose_file" config --format json \
    >"$temporary_directory/disabled.json"

TWO_FACTOR_ENABLED=true \
TOTP_ENVELOPE_KEY_ID="$key_id" \
TOTP_ENVELOPE_KEY="$test_key" \
  docker compose --env-file "$env_file" -f "$compose_file" config --format json \
    >"$temporary_directory/enabled.json"

python3 - "$temporary_directory/disabled.json" "$temporary_directory/enabled.json" "$key_id" <<'PY'
import base64
import json
import sys

with open(sys.argv[1], encoding="utf-8") as source:
    disabled = json.load(source)
with open(sys.argv[2], encoding="utf-8") as source:
    enabled = json.load(source)
key_id = sys.argv[3]

disabled_users = disabled["services"]["users"]["environment"]
assert disabled_users["TWO_FACTOR_ENABLED"] == "false"
assert disabled_users["TWO_FACTOR_ENCRYPTION_KEY_ID"] == key_id
assert disabled_users["TWO_FACTOR_ENCRYPTION_KEY"] == ""

services = enabled["services"]
users = services["users"]
users_environment = users["environment"]
assert users_environment["TWO_FACTOR_ENABLED"] == "true"
assert users_environment["TWO_FACTOR_ENCRYPTION_KEY_ID"] == key_id
encoded_key = users_environment["TWO_FACTOR_ENCRYPTION_KEY"]
assert len(base64.urlsafe_b64decode(encoded_key + "=" * (-len(encoded_key) % 4))) == 32
assert users["depends_on"]["users-migrations"]["condition"] == "service_completed_successfully"

runtime_names = {
    "TWO_FACTOR_ENABLED",
    "TWO_FACTOR_ENCRYPTION_KEY_ID",
    "TWO_FACTOR_ENCRYPTION_KEY",
}
infra_names = {"TOTP_ENVELOPE_KEY_ID", "TOTP_ENVELOPE_KEY"}
for service_name, service in services.items():
    environment = service.get("environment", {})
    assert not (infra_names & environment.keys())
    if service_name != "users":
        assert not (runtime_names & environment.keys())

assert users_environment["GATEWAY_SERVICE_CREDENTIAL"] == services["gateway"]["environment"][
    "DISCORDIA_BACKEND_SERVICE_CREDENTIAL"
]
PY

echo 'Two-factor Compose contract assertions passed.'
