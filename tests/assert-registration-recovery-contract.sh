#!/usr/bin/env bash
set -Eeuo pipefail

usage='usage: assert-registration-recovery-contract.sh ENV_FILE COMPOSE_FILE [GATEWAY_CONTEXT USERS_CONTEXT]'
env_file=$(realpath "${1:?$usage}")
compose_file=$(realpath "${2:?$usage}")
repository_root=$(realpath "$(dirname "${BASH_SOURCE[0]}")/..")
gateway_context=$(realpath "${3:-$repository_root}")
users_context=$(realpath "${4:-$repository_root/../discordia-users}")
infra_directory=$(dirname "$compose_file")
temporary_directory=$(mktemp -d /tmp/discordia-registration-recovery.XXXXXX)
compose_project="discordia-registration-recovery-$$"

for context in "$gateway_context" "$users_context"; do
  git -C "$context" rev-parse --is-inside-work-tree >/dev/null
done

python3 - "$gateway_context/config/kong.yaml" <<'PY'
import re
import sys
from pathlib import Path

configuration = Path(sys.argv[1]).read_text()
services = configuration.split("\nservices:\n", 1)[1]
matches = list(re.finditer(r"(?m)^  - name: ([^\n]+)$", services))
blocks = {}
for index, match in enumerate(matches):
    end = matches[index + 1].start() if index + 1 < len(matches) else len(services)
    blocks[match.group(1)] = services[match.start():end]

registration = blocks["users-registration"]
users = blocks["users"]
session_establishment = blocks["users-session-establishment"]
assert re.search(r"(?m)^    url: http://users:8000$", registration)
assert re.search(r"(?m)^    connect_timeout: 5000$", registration)
assert re.search(r"(?m)^    read_timeout: 15000$", registration)
assert re.search(r"(?m)^    write_timeout: 5000$", registration)
assert re.search(r"(?m)^    retries: 0$", registration)
assert "      - name: users-registration\n" in registration
assert "          - ~/api/v1/users$\n" in registration
assert "              minute: 10\n" in registration
assert "              limit_by: ip\n" in registration
assert "              policy: local\n" in registration
assert "        strip_path: false\n" in registration

assert re.search(r"(?m)^    read_timeout: 5000$", users)
assert re.search(r"(?m)^    retries: 2$", users)
assert "      - name: users-login\n" not in users
assert "      - name: users-registration\n" not in users

assert re.search(r"(?m)^    read_timeout: 5000$", session_establishment)
assert re.search(r"(?m)^    retries: 0$", session_establishment)
assert "      - name: users-login\n" in session_establishment
assert "          - ~/api/v1/users/sessions$\n" in session_establishment
PY

gateway_compose_context="$gateway_context"
users_compose_context="$users_context"
export USERS_DATABASE_PORT=0
export USERS_TEST_HOST_PORT=0
export GATEWAY_TEST_HOST_PORT=0
export USERS_RECOVERY_ENABLED=false
export USERS_RECOVERY_PUBLISHER_ENABLED=false

private_key_path="$temporary_directory/keys/private.pem"
public_key_path="$temporary_directory/keys/public.pem"
compose_env_file="$env_file"
compose_definition="$compose_file"
if [[ ! -S /var/run/docker.sock ]] && command -v wslpath >/dev/null 2>&1; then
  compose_env_file=$(wslpath -w "$env_file")
  compose_definition=$(wslpath -w "$compose_file")
  export USERS_AUTH_PRIVATE_KEY_PATH="$(wslpath -w "$private_key_path")"
  export USERS_AUTH_PUBLIC_KEY_PATH="$(wslpath -w "$public_key_path")"
else
  export USERS_AUTH_PRIVATE_KEY_PATH="$private_key_path"
  export USERS_AUTH_PUBLIC_KEY_PATH="$public_key_path"
fi

compose_override="$gateway_context/tests/support/compose.registration-recovery.yaml"
if [[ ! -S /var/run/docker.sock ]] && command -v wslpath >/dev/null 2>&1; then
  gateway_compose_context=$(wslpath -w "$gateway_context")
  users_compose_context=$(wslpath -w "$users_context")
  compose_override=$(wslpath -w "$compose_override")
fi
export DIS264_GATEWAY_CONTEXT="$gateway_compose_context"
export DIS264_USERS_CONTEXT="$users_compose_context"

compose=(
  docker compose --project-name "$compose_project"
  --env-file "$compose_env_file"
  -f "$compose_definition"
  -f "$compose_override"
)

cleanup() {
  local status=$?
  if (( status != 0 )); then
    "${compose[@]}" logs --no-color --tail 100 \
      users registration-timeout-proxy gateway >&2 || true
  fi
  "${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true
  rm -rf -- "$temporary_directory"
  return "$status"
}
trap cleanup EXIT

request_status() {
  curl --silent --show-error --output "$1" --write-out '%{http_code}' "${@:2}"
}

assert_absent() {
  local value=$1
  local file=$2
  if grep --fixed-strings --quiet -- "$value" "$file"; then
    echo "Sensitive request value appeared in $file." >&2
    return 1
  fi
}

bash "$infra_directory/scripts/prepare-users-auth-keypair.sh" \
  generate "$temporary_directory/keys"
"${compose[@]}" up --detach --build --wait users registration-timeout-proxy gateway

gateway_url="http://$("${compose[@]}" port gateway 8000)"
registration_url="$gateway_url/api/v1/users"
login_url="$gateway_url/api/v1/users/sessions"
email="$(python3 -c 'import uuid; print(f"{uuid.uuid4()}@example.com")')"
immediate_email="$(python3 -c 'import uuid; print(f"{uuid.uuid4()}@example.com")')"
password='CorrectPassword1'

immediate_payload="$temporary_directory/immediate-registration.json"
jq --null-input --arg email "$immediate_email" --arg password "$password" '{
  display_name: "Immediate User",
  email: $email,
  password: $password,
  refresh_token_delivery: "body"
}' >"$immediate_payload"
immediate_body="$temporary_directory/immediate-registration-response.json"
test "$(request_status "$immediate_body" --request POST "$registration_url" \
  --header 'Content-Type: application/json' --data-binary "@$immediate_payload")" = '201'
jq -e '.identity.user_id and .identity.session_id' "$immediate_body" >/dev/null

registration_payload="$temporary_directory/registration.json"
jq --null-input --arg email "$email" --arg password "$password" '{
  display_name: "Recoverable User",
  email: $email,
  password: $password,
  refresh_token_delivery: "body"
}' >"$registration_payload"
registration_body="$temporary_directory/registration-response.json"
test "$(request_status "$registration_body" --request POST "$registration_url" \
  --header 'Content-Type: application/json' \
  --header 'X-Discordia-Test-Hold-Response: true' \
  --data-binary "@$registration_payload")" = '504'
assert_absent "$email" "$registration_body"
assert_absent "$password" "$registration_body"

login_payload="$temporary_directory/login.json"
jq --null-input --arg email "$email" --arg password "$password" '{
  email: $email,
  password: $password,
  refresh_token_delivery: "body"
}' >"$login_payload"
login_body="$temporary_directory/login-response.json"
test "$(request_status "$login_body" --request POST "$login_url" \
  --header 'Content-Type: application/json' --data-binary "@$login_payload")" = '201'
access_token=$(jq -er '.access_token | select(length > 0)' "$login_body")
refresh_token=$(jq -er '.refresh_token | select(length > 0)' "$login_body")
jq -e '.identity.user_id and .identity.session_id' "$login_body" >/dev/null

metrics=$("${compose[@]}" exec -T registration-timeout-proxy python -c \
  'import urllib.request; response = urllib.request.urlopen("http://127.0.0.1:8000/__test__/metrics"); print(response.read().decode())')
test "$(jq -r '.registrations' <<<"$metrics")" = '2'
test "$(jq -r '.logins' <<<"$metrics")" = '1'
test "$(jq -r '.held_registrations' <<<"$metrics")" = '1'

duplicate_body="$temporary_directory/duplicate-response.json"
test "$(request_status "$duplicate_body" --request POST "$registration_url" \
  --header 'Content-Type: application/json' --data-binary "@$registration_payload")" = '409'
test "$(jq -er '.code' "$duplicate_body")" = 'email_in_use'

counts=$("${compose[@]}" exec -T users-db-test sh -c \
  'psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --tuples-only --no-align --command "SELECT (SELECT count(*) FROM users), (SELECT count(*) FROM profiles), (SELECT count(*) FROM sessions);"')
test "$counts" = '2|2|3'

metrics=$("${compose[@]}" exec -T registration-timeout-proxy python -c \
  'import urllib.request; response = urllib.request.urlopen("http://127.0.0.1:8000/__test__/metrics"); print(response.read().decode())')
test "$(jq -r '.registrations' <<<"$metrics")" = '3'
test "$(jq -r '.logins' <<<"$metrics")" = '1'
test "$(jq -r '.held_registrations' <<<"$metrics")" = '1'

service_logs="$temporary_directory/services.log"
"${compose[@]}" logs --no-color users registration-timeout-proxy gateway >"$service_logs"
for sensitive_value in \
  "$email" "$immediate_email" "$password" "$access_token" "$refresh_token"; do
  assert_absent "$sensitive_value" "$service_logs"
done

echo 'Gateway registration-recovery contract assertions passed.'
