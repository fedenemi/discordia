#!/usr/bin/env bash
set -Eeuo pipefail

usage='usage: assert-pin-authentication-contract.sh ENV_FILE COMPOSE_FILE [GATEWAY_CONTEXT USERS_CONTEXT]'
env_file=$(realpath "${1:?$usage}")
compose_file=$(realpath "${2:?$usage}")
repository_root=$(realpath "$(dirname "${BASH_SOURCE[0]}")/..")
gateway_context=$(realpath "${3:-$repository_root}")
users_context=$(realpath "${4:-$repository_root/../discordia-users}")
infra_directory=$(dirname "$compose_file")
temporary_directory=$(mktemp -d /tmp/discordia-pin-authentication.XXXXXX)
compose_project="discordia-pin-authentication-$$"

for context in "$gateway_context" "$users_context"; do
  git -C "$context" rev-parse --is-inside-work-tree >/dev/null
done

python3 - "$gateway_context/config/kong.yaml" <<'PY'
import re
import sys
from pathlib import Path

configuration = Path(sys.argv[1]).read_text()
assert "        - method: POST\n          path: /api/v1/users/sessions/pin\n" in configuration
services = configuration.split("\nservices:\n", 1)[1]
matches = list(re.finditer(r"(?m)^  - name: ([^\n]+)$", services))
blocks = {}
for index, match in enumerate(matches):
    end = matches[index + 1].start() if index + 1 < len(matches) else len(services)
    blocks[match.group(1)] = services[match.start():end]

pin_session = blocks["users-pin-session"]
assert re.search(r"(?m)^    retries: 0$", pin_session)
assert "          - ~/api/v1/users/sessions/pin$\n" in pin_session
assert "          - POST\n" in pin_session
assert "              minute: 10\n" in pin_session
assert "              limit_by: ip\n" in pin_session
assert "              allowed_payload_size: 8\n" in pin_session
assert "              size_unit: kilobytes\n" in pin_session
PY

gateway_compose_context="$gateway_context"
users_compose_context="$users_context"
private_key_path="$temporary_directory/keys/private.pem"
public_key_path="$temporary_directory/keys/public.pem"
compose_env_file="$env_file"
compose_definition="$compose_file"
compose_override="$gateway_context/tests/support/compose.pin-authentication.yaml"
if [[ ! -S /var/run/docker.sock ]] && command -v wslpath >/dev/null 2>&1; then
  gateway_compose_context=$(wslpath -w "$gateway_context")
  users_compose_context=$(wslpath -w "$users_context")
  compose_env_file=$(wslpath -w "$env_file")
  compose_definition=$(wslpath -w "$compose_file")
  compose_override=$(wslpath -w "$compose_override")
  export USERS_AUTH_PRIVATE_KEY_PATH="$(wslpath -w "$private_key_path")"
  export USERS_AUTH_PUBLIC_KEY_PATH="$(wslpath -w "$public_key_path")"
else
  export USERS_AUTH_PRIVATE_KEY_PATH="$private_key_path"
  export USERS_AUTH_PUBLIC_KEY_PATH="$public_key_path"
fi
export DIS324_GATEWAY_CONTEXT="$gateway_compose_context"
export DIS324_USERS_CONTEXT="$users_compose_context"
export COMPOSE_BAKE=false
export USERS_DATABASE_PORT=0
export USERS_TEST_HOST_PORT=0
export GATEWAY_TEST_HOST_PORT=0
export USERS_RECOVERY_ENABLED=false
export USERS_RECOVERY_PUBLISHER_ENABLED=false

compose=(
  docker compose --project-name "$compose_project"
  --env-file "$compose_env_file"
  -f "$compose_definition"
  -f "$compose_override"
)

cleanup() {
  local status=$?
  if (( status != 0 )); then
    "${compose[@]}" logs --no-color --tail 100 users gateway >&2 || true
  fi
  "${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true
  rm -rf -- "$temporary_directory"
  return "$status"
}
trap cleanup EXIT
trap 'echo "PIN contract assertion failed at line $LINENO." >&2' ERR

request_status() {
  curl --silent --show-error --connect-timeout 3 --max-time 12 \
    --output "$1" --write-out '%{http_code}' "${@:2}"
}

assert_status() {
  local expected=$1
  local actual=$2
  local operation=$3
  if [[ "$actual" != "$expected" ]]; then
    echo "$operation returned HTTP $actual; expected $expected." >&2
    return 1
  fi
}

json_string() {
  python3 - "$1" "$2" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as source:
    value = json.load(source)[sys.argv[2]]
assert isinstance(value, str) and value
print(value)
PY
}

assert_absent() {
  local value=$1
  local file=$2
  if grep --fixed-strings --quiet -- "$value" "$file"; then
    echo "Sensitive request value appeared in $file." >&2
    return 1
  fi
}

session_count() {
  "${compose[@]}" exec -T users-db-test sh -c \
    'psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --tuples-only --no-align --command "SELECT count(*) FROM sessions"'
}

bash "$infra_directory/scripts/prepare-users-auth-keypair.sh" \
  generate "$temporary_directory/keys"
"${compose[@]}" up --detach --build --wait users gateway

gateway_url="http://$("${compose[@]}" port gateway 8000)"
registration_url="$gateway_url/api/v1/users"
enrollment_url="$gateway_url/api/v1/users/me/pin-credentials"
pin_session_url="$gateway_url/api/v1/users/sessions/pin"
email="$(python3 -c 'import uuid; print(f"{uuid.uuid4()}@example.com")')"
password='CorrectPassword1'
pin='573941'
forged_credential='client-supplied-backend-credential'

registration_payload="$temporary_directory/registration.json"
python3 - "$registration_payload" "$email" "$password" <<'PY'
import json
import sys

with open(sys.argv[1], "w", encoding="utf-8") as destination:
    json.dump({
        "display_name": "PIN Gateway User",
        "email": sys.argv[2],
        "password": sys.argv[3],
        "refresh_token_delivery": "body",
    }, destination)
PY
registration_body="$temporary_directory/registration-response.json"
registration_status=$(request_status "$registration_body" --request POST "$registration_url" \
  --header 'Content-Type: application/json' \
  --header "X-Discordia-Gateway-Authorization: $forged_credential" \
  --data-binary "@$registration_payload")
assert_status 201 "$registration_status" registration
access_token=$(json_string "$registration_body" access_token)
registration_refresh_token=$(json_string "$registration_body" refresh_token)

test "$(request_status /dev/null --request POST "$enrollment_url" \
  --header 'Content-Type: application/json' --data "{\"pin\":\"$pin\"}")" = '401'

enrollment_body="$temporary_directory/enrollment-response.json"
test "$(request_status "$enrollment_body" --request POST "$enrollment_url" \
  --header 'Content-Type: application/json' \
  --header "Authorization: Bearer $access_token" \
  --header 'X-Discordia-User-Id: 00000000-0000-4000-8000-000000000999' \
  --header 'X-Discordia-Session-Id: 00000000-0000-4000-8000-000000000999' \
  --header 'X-Discordia-Security-Version: 999' \
  --header 'X-Discordia-Is-Staff: true' \
  --header "X-Discordia-Gateway-Authorization: $forged_credential" \
  --data "{\"pin\":\"$pin\"}")" = '201'
device_credential=$(json_string "$enrollment_body" device_credential)
test "${#device_credential}" = '43'
test "$("${compose[@]}" exec -T users-db-test sh -c \
  'psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --tuples-only --no-align --command "SELECT count(*) FROM device_pin_credentials"')" = '1'

test "$(request_status /dev/null --request GET "$pin_session_url")" = '401'
test "$(request_status /dev/null --request PUT "$pin_session_url")" = '401'
test "$(request_status /dev/null --request POST "$pin_session_url/extra" \
  --header 'Content-Type: application/json' --data '{}')" = '401'

wrong_body="$temporary_directory/wrong-pin.json"
test "$(request_status "$wrong_body" --request POST "$pin_session_url" \
  --header 'Content-Type: application/json' \
  --data "{\"device_credential\":\"$device_credential\",\"pin\":\"000000\"}")" = '401'
test "$(json_string "$wrong_body" code)" = 'invalid_pin_credentials'

test "$(session_count)" = '1'
pin_payload="$temporary_directory/pin-session.json"
python3 - "$pin_payload" "$device_credential" "$pin" <<'PY'
import json
import sys

with open(sys.argv[1], "w", encoding="utf-8") as destination:
    json.dump({"device_credential": sys.argv[2], "pin": sys.argv[3]}, destination)
PY
pin_body="$temporary_directory/pin-session-response.json"
pin_headers="$temporary_directory/pin-session.headers"
test "$(request_status "$pin_body" --dump-header "$pin_headers" \
  --request POST "$pin_session_url" \
  --header 'Content-Type: application/json' \
  --header 'Authorization: Bearer forged.payload.signature' \
  --header 'X-Discordia-User-Id: 00000000-0000-4000-8000-000000000999' \
  --header "X-Discordia-Gateway-Authorization: $forged_credential" \
  --data-binary "@$pin_payload")" = '201'
pin_access_token=$(json_string "$pin_body" access_token)
pin_refresh_token=$(json_string "$pin_body" refresh_token)
test "$(session_count)" = '2'
grep --ignore-case --quiet '^cache-control: no-store' "$pin_headers"
test "$(grep --ignore-case --count '^set-cookie:' "$pin_headers" || true)" = '0'

"${compose[@]}" stop users >/dev/null
unavailable_status=$(request_status /dev/null --request POST "$pin_session_url" \
  --header 'Content-Type: application/json' --data-binary "@$pin_payload")
case "$unavailable_status" in
  502|503|504) ;;
  *) echo "Expected a safe upstream failure, received $unavailable_status." >&2; exit 1 ;;
esac
test "$(session_count)" = '2'
"${compose[@]}" up --detach --no-build --wait users >/dev/null

oversized_payload="$temporary_directory/oversized-pin.json"
printf '{"pin":"' >"$oversized_payload"
head -c 9000 /dev/zero | tr '\0' 1 >>"$oversized_payload"
printf '"}' >>"$oversized_payload"
test "$(request_status /dev/null --request POST "$pin_session_url" \
  --header 'Content-Type: application/json' --data-binary "@$oversized_payload")" = '413'

rate_limited=false
for _ in $(seq 1 12); do
  limited_body="$temporary_directory/rate-limit.json"
  status=$(request_status "$limited_body" --request POST "$pin_session_url" \
    --header 'Content-Type: application/json' --data '{}')
  if [[ "$status" == '429' ]]; then
    test "$(json_string "$limited_body" message)" = \
      'Too many PIN authentication attempts. Try again later.'
    rate_limited=true
    break
  fi
  test "$status" = '422'
done
test "$rate_limited" = 'true'

service_logs="$temporary_directory/services.log"
"${compose[@]}" logs --no-color users gateway >"$service_logs"
for sensitive_value in "$pin" "$device_credential" "$password" "$access_token" \
  "$registration_refresh_token" "$pin_access_token" "$pin_refresh_token" \
  "$forged_credential"; do
  assert_absent "$sensitive_value" "$service_logs"
done

echo 'Gateway PIN-authentication contract assertions passed.'
