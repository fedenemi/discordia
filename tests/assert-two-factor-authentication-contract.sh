#!/usr/bin/env bash
set -Eeuo pipefail

usage='usage: assert-two-factor-authentication-contract.sh ENV_FILE COMPOSE_FILE [GATEWAY_CONTEXT USERS_CONTEXT]'
env_file=$(realpath "${1:?$usage}")
compose_file=$(realpath "${2:?$usage}")
repository_root=$(realpath "$(dirname "${BASH_SOURCE[0]}")/..")
gateway_context=$(realpath "${3:-$repository_root}")
users_context=$(realpath "${4:-$repository_root/../discordia-users}")
infra_directory=$(dirname "$compose_file")
temporary_directory=$(mktemp -d /tmp/discordia-two-factor-authentication.XXXXXX)
compose_project="discordia-two-factor-authentication-$$"

for context in "$gateway_context" "$users_context"; do
  git -C "$context" rev-parse --is-inside-work-tree >/dev/null
done

python3 - "$gateway_context/config/kong.yaml" <<'PY'
import re
import sys
from pathlib import Path

configuration = Path(sys.argv[1]).read_text()
public_route = "        - method: POST\n          path: /api/v1/users/sessions/two-factor\n"
assert configuration.count(public_route) == 1
services = configuration.split("\nservices:\n", 1)[1]
matches = list(re.finditer(r"(?m)^  - name: ([^\n]+)$", services))
blocks = {}
for index, match in enumerate(matches):
    end = matches[index + 1].start() if index + 1 < len(matches) else len(services)
    blocks[match.group(1)] = services[match.start():end]

session_service = blocks["users-session-establishment"]
assert re.search(r"(?m)^    retries: 0$", session_service)
for path in (
    "          - ~/api/v1/users/sessions$\n",
    "          - ~/api/v1/users/sessions/two-factor$\n",
):
    assert path in session_service
assert session_service.count("              minute: 10\n") == 2
assert session_service.count("              limit_by: ip\n") == 2
assert session_service.count("              allowed_payload_size: 8\n") == 2
assert session_service.count("              size_unit: kilobytes\n") == 2
assert "          - ~/api/v1/users/sessions$\n" not in blocks["users"]
PY

gateway_compose_context="$gateway_context"
users_compose_context="$users_context"
private_key_path="$temporary_directory/keys/private.pem"
public_key_path="$temporary_directory/keys/public.pem"
compose_env_file="$env_file"
compose_definition="$compose_file"
compose_override="$gateway_context/tests/support/compose.two-factor-authentication.yaml"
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
export DIS330_GATEWAY_CONTEXT="$gateway_compose_context"
export DIS330_USERS_CONTEXT="$users_compose_context"
export DIS330_TWO_FACTOR_ENCRYPTION_KEY
DIS330_TWO_FACTOR_ENCRYPTION_KEY=$(python3 - <<'PY'
import base64
import secrets

print(base64.urlsafe_b64encode(secrets.token_bytes(32)).decode().rstrip("="))
PY
)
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
trap 'echo "2FA contract assertion failed at line $LINENO." >&2' ERR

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

first_recovery_code() {
  python3 - "$1" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as source:
    codes = json.load(source)["recovery_codes"]
assert isinstance(codes, list) and len(codes) == 10
assert all(isinstance(code, str) and code for code in codes)
print(codes[0])
PY
}

totp_from_enrollment() {
  python3 - "$1" "$2" <<'PY'
import base64
import hashlib
import hmac
import json
import struct
import sys
import time
from urllib.parse import parse_qs, urlparse

with open(sys.argv[1], encoding="utf-8") as source:
    uri = json.load(source)["provisioning_uri"]
secret = parse_qs(urlparse(uri).query)["secret"][0]
padding = "=" * (-len(secret) % 8)
key = base64.b32decode(secret + padding, casefold=True)
counter = int(time.time() // 30) + int(sys.argv[2])
digest = hmac.new(key, struct.pack(">Q", counter), hashlib.sha1).digest()
offset = digest[-1] & 0x0F
value = struct.unpack(">I", digest[offset:offset + 4])[0] & 0x7FFFFFFF
print(f"{value % 1_000_000:06d}")
PY
}

assert_json_fields_absent() {
  python3 - "$1" "${@:2}" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as source:
    body = json.load(source)
for field in sys.argv[2:]:
    assert field not in body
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
password_session_url="$gateway_url/api/v1/users/sessions"
two_factor_session_url="$gateway_url/api/v1/users/sessions/two-factor"
two_factor_state_url="$gateway_url/api/v1/users/me/two-factor"
two_factor_start_url="$gateway_url/api/v1/users/me/two-factor/totp"
two_factor_confirmation_url="$gateway_url/api/v1/users/me/two-factor/totp/confirmation"
email="$(python3 -c 'import uuid; print(f"{uuid.uuid4()}@example.com")')"
password='CorrectPassword1'
forged_credential='client-supplied-backend-credential'

registration_payload="$temporary_directory/registration.json"
python3 - "$registration_payload" "$email" "$password" <<'PY'
import json
import sys

with open(sys.argv[1], "w", encoding="utf-8") as destination:
    json.dump({
        "display_name": "2FA Gateway User",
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

test "$(request_status /dev/null --request GET "$two_factor_state_url")" = '401'
test "$(request_status /dev/null --request POST "$two_factor_start_url")" = '401'
test "$(request_status /dev/null --request DELETE "$two_factor_state_url" \
  --header 'Content-Type: application/json' --data '{}')" = '401'
test "$(request_status /dev/null --request GET "$two_factor_session_url")" = '401'
test "$(request_status /dev/null --request PUT "$two_factor_session_url")" = '401'
test "$(request_status /dev/null --request POST "$two_factor_session_url/extra" \
  --header 'Content-Type: application/json' --data '{}')" = '401'

state_body="$temporary_directory/state.json"
test "$(request_status "$state_body" --request GET "$two_factor_state_url" \
  --header "Authorization: Bearer $access_token" \
  --header 'X-Discordia-User-Id: 00000000-0000-4000-8000-000000000999' \
  --header 'X-Discordia-Session-Id: 00000000-0000-4000-8000-000000000999' \
  --header 'X-Discordia-Security-Version: 999' \
  --header 'X-Discordia-Is-Staff: true' \
  --header "X-Discordia-Gateway-Authorization: $forged_credential")" = '200'
python3 - "$state_body" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as source:
    body = json.load(source)
assert body == {"enabled": False, "confirmed_at": None}
PY

enrollment_body="$temporary_directory/enrollment.json"
test "$(request_status "$enrollment_body" --request POST "$two_factor_start_url" \
  --header "Authorization: Bearer $access_token" \
  --header 'X-Discordia-User-Id: 00000000-0000-4000-8000-000000000999' \
  --header "X-Discordia-Gateway-Authorization: $forged_credential")" = '201'
provisioning_uri=$(json_string "$enrollment_body" provisioning_uri)
confirmation_code=$(totp_from_enrollment "$enrollment_body" -1)
test "$(request_status /dev/null --request POST "$two_factor_confirmation_url" \
  --header 'Content-Type: application/json' \
  --data "{\"code\":\"$confirmation_code\"}")" = '401'

confirmation_payload="$temporary_directory/confirmation.json"
python3 - "$confirmation_payload" "$confirmation_code" <<'PY'
import json
import sys

with open(sys.argv[1], "w", encoding="utf-8") as destination:
    json.dump({"code": sys.argv[2]}, destination)
PY
confirmation_body="$temporary_directory/confirmation-response.json"
test "$(request_status "$confirmation_body" --request POST "$two_factor_confirmation_url" \
  --header 'Content-Type: application/json' \
  --header "Authorization: Bearer $access_token" \
  --header 'X-Discordia-User-Id: 00000000-0000-4000-8000-000000000999' \
  --header "X-Discordia-Gateway-Authorization: $forged_credential" \
  --data-binary "@$confirmation_payload")" = '200'
recovery_code=$(first_recovery_code "$confirmation_body")
test "$(session_count)" = '1'

password_payload="$temporary_directory/password-session.json"
python3 - "$password_payload" "$email" "$password" <<'PY'
import json
import sys

with open(sys.argv[1], "w", encoding="utf-8") as destination:
    json.dump({
        "email": sys.argv[2],
        "password": sys.argv[3],
        "refresh_token_delivery": "body",
    }, destination)
PY
challenge_body="$temporary_directory/challenge-response.json"
challenge_headers="$temporary_directory/challenge.headers"
test "$(request_status "$challenge_body" --dump-header "$challenge_headers" \
  --request POST "$password_session_url" \
  --header 'Content-Type: application/json' \
  --header 'X-Discordia-User-Id: 00000000-0000-4000-8000-000000000999' \
  --header "X-Discordia-Gateway-Authorization: $forged_credential" \
  --data-binary "@$password_payload")" = '202'
challenge=$(json_string "$challenge_body" challenge)
assert_json_fields_absent "$challenge_body" access_token refresh_token
grep --ignore-case --quiet '^cache-control: no-store' "$challenge_headers"
test "$(grep --ignore-case --count '^set-cookie:' "$challenge_headers" || true)" = '0'
test "$(session_count)" = '1'

totp_code=$(totp_from_enrollment "$enrollment_body" 0)
wrong_totp_code=$(python3 - "$totp_code" <<'PY'
import sys

print(f"{(int(sys.argv[1]) + 1) % 1_000_000:06d}")
PY
)
wrong_factor_payload="$temporary_directory/wrong-factor.json"
python3 - "$wrong_factor_payload" "$challenge" "$wrong_totp_code" <<'PY'
import json
import sys

with open(sys.argv[1], "w", encoding="utf-8") as destination:
    json.dump({"challenge": sys.argv[2], "totp_code": sys.argv[3]}, destination)
PY
wrong_factor_body="$temporary_directory/wrong-factor-response.json"
test "$(request_status "$wrong_factor_body" --request POST "$two_factor_session_url" \
  --header 'Content-Type: application/json' --data-binary "@$wrong_factor_payload")" = '401'
test "$(json_string "$wrong_factor_body" code)" = 'invalid_two_factor_code'
test "$(session_count)" = '1'

totp_payload="$temporary_directory/totp-session.json"
python3 - "$totp_payload" "$challenge" "$totp_code" <<'PY'
import json
import sys

with open(sys.argv[1], "w", encoding="utf-8") as destination:
    json.dump({"challenge": sys.argv[2], "totp_code": sys.argv[3]}, destination)
PY
totp_body="$temporary_directory/totp-session-response.json"
totp_headers="$temporary_directory/totp-session.headers"
test "$(request_status "$totp_body" --dump-header "$totp_headers" \
  --request POST "$two_factor_session_url" \
  --header 'Content-Type: application/json' \
  --header 'Authorization: Bearer forged.payload.signature' \
  --header 'X-Discordia-User-Id: 00000000-0000-4000-8000-000000000999' \
  --header "X-Discordia-Gateway-Authorization: $forged_credential" \
  --data-binary "@$totp_payload")" = '201'
totp_access_token=$(json_string "$totp_body" access_token)
totp_refresh_token=$(json_string "$totp_body" refresh_token)
grep --ignore-case --quiet '^cache-control: no-store' "$totp_headers"
test "$(grep --ignore-case --count '^set-cookie:' "$totp_headers" || true)" = '0'
test "$(session_count)" = '2'
test "$(request_status "$temporary_directory/replayed-totp.json" \
  --request POST "$two_factor_session_url" \
  --header 'Content-Type: application/json' --data-binary "@$totp_payload")" = '401'
test "$(session_count)" = '2'

recovery_challenge_body="$temporary_directory/recovery-challenge.json"
test "$(request_status "$recovery_challenge_body" --request POST "$password_session_url" \
  --header 'Content-Type: application/json' --data-binary "@$password_payload")" = '202'
recovery_challenge=$(json_string "$recovery_challenge_body" challenge)
recovery_payload="$temporary_directory/recovery-session.json"
python3 - "$recovery_payload" "$recovery_challenge" "$recovery_code" <<'PY'
import json
import sys

with open(sys.argv[1], "w", encoding="utf-8") as destination:
    json.dump({"challenge": sys.argv[2], "recovery_code": sys.argv[3]}, destination)
PY
recovery_body="$temporary_directory/recovery-session-response.json"
test "$(request_status "$recovery_body" --request POST "$two_factor_session_url" \
  --header 'Content-Type: application/json' --data-binary "@$recovery_payload")" = '201'
recovery_access_token=$(json_string "$recovery_body" access_token)
recovery_refresh_token=$(json_string "$recovery_body" refresh_token)
test "$(session_count)" = '3'
test "$(request_status "$temporary_directory/replayed-recovery.json" \
  --request POST "$two_factor_session_url" \
  --header 'Content-Type: application/json' --data-binary "@$recovery_payload")" = '401'
test "$(session_count)" = '3'

unavailable_challenge_body="$temporary_directory/unavailable-challenge.json"
test "$(request_status "$unavailable_challenge_body" --request POST "$password_session_url" \
  --header 'Content-Type: application/json' --data-binary "@$password_payload")" = '202'
unavailable_challenge=$(json_string "$unavailable_challenge_body" challenge)
unavailable_payload="$temporary_directory/unavailable-session.json"
python3 - "$unavailable_payload" "$unavailable_challenge" "$recovery_code" <<'PY'
import json
import sys

with open(sys.argv[1], "w", encoding="utf-8") as destination:
    json.dump({"challenge": sys.argv[2], "recovery_code": sys.argv[3]}, destination)
PY
"${compose[@]}" stop users >/dev/null
unavailable_status=$(request_status /dev/null --request POST "$two_factor_session_url" \
  --header 'Content-Type: application/json' --data-binary "@$unavailable_payload")
case "$unavailable_status" in
  502|503|504) ;;
  *) echo "Expected a safe upstream failure, received $unavailable_status." >&2; exit 1 ;;
esac
test "$(session_count)" = '3'
"${compose[@]}" up --detach --no-build --wait users >/dev/null

oversized_payload="$temporary_directory/oversized-factor.json"
printf '{"challenge":"' >"$oversized_payload"
head -c 9000 /dev/zero | tr '\0' 1 >>"$oversized_payload"
printf '","totp_code":"000000"}' >>"$oversized_payload"
test "$(request_status /dev/null --request POST "$two_factor_session_url" \
  --header 'Content-Type: application/json' --data-binary "@$oversized_payload")" = '413'
test "$(request_status /dev/null --request POST "$password_session_url" \
  --header 'Content-Type: application/json' --data-binary "@$oversized_payload")" = '413'

rate_limited=false
for _ in $(seq 1 12); do
  limited_body="$temporary_directory/rate-limit.json"
  status=$(request_status "$limited_body" --request POST "$two_factor_session_url" \
    --header 'Content-Type: application/json' --data '{}')
  if [[ "$status" == '429' ]]; then
    test "$(json_string "$limited_body" message)" = \
      'Too many two-factor authentication attempts. Try again later.'
    rate_limited=true
    break
  fi
  test "$status" = '422'
done
test "$rate_limited" = 'true'

service_logs="$temporary_directory/services.log"
"${compose[@]}" logs --no-color users gateway >"$service_logs"
for sensitive_value in "$password" "$confirmation_code" "$totp_code" "$wrong_totp_code" \
  "$recovery_code" "$provisioning_uri" "$challenge" "$recovery_challenge" \
  "$unavailable_challenge" "$access_token" "$registration_refresh_token" \
  "$totp_access_token" "$totp_refresh_token" "$recovery_access_token" \
  "$recovery_refresh_token" "$forged_credential"; do
  assert_absent "$sensitive_value" "$service_logs"
done

echo 'Gateway two-factor authentication contract assertions passed.'
