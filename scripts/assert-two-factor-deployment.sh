#!/usr/bin/env bash
set -Eeuo pipefail

usage='usage: assert-two-factor-deployment.sh ENV_FILE COMPOSE_FILE [USERS_CONTEXT GATEWAY_CONTEXT]'
env_file=$(realpath "${1:?$usage}")
compose_file=$(realpath "${2:?$usage}")
repository_root=$(realpath "$(dirname "${BASH_SOURCE[0]}")/..")
users_context=$(realpath "${3:-$repository_root/../discordia-users}")
gateway_context=$(realpath "${4:-$repository_root/../discordia-gateway}")
compose_override="$repository_root/scripts/support/compose.two-factor-deployment.yaml"
temporary_directory=$(mktemp -d /tmp/discordia-two-factor-deployment.XXXXXX)
compose_project="discordia-two-factor-deployment-$$"
service_logs="$temporary_directory/services.log"

for tool in curl docker git openssl python3; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "Missing required command: $tool" >&2
    exit 127
  fi
done
for context in "$users_context" "$gateway_context"; do
  git -C "$context" rev-parse --is-inside-work-tree >/dev/null
done

private_key_path="$temporary_directory/keys/private.pem"
public_key_path="$temporary_directory/keys/public.pem"
compose_env_file="$env_file"
compose_definition="$compose_file"
compose_overlay="$compose_override"
users_compose_context="$users_context"
gateway_compose_context="$gateway_context"
if [[ ! -S /var/run/docker.sock ]] && command -v wslpath >/dev/null 2>&1; then
  export USERS_AUTH_PRIVATE_KEY_PATH="$(wslpath -w "$private_key_path")"
  export USERS_AUTH_PUBLIC_KEY_PATH="$(wslpath -w "$public_key_path")"
  compose_env_file=$(wslpath -w "$env_file")
  compose_definition=$(wslpath -w "$compose_file")
  compose_overlay=$(wslpath -w "$compose_override")
  users_compose_context=$(wslpath -w "$users_context")
  gateway_compose_context=$(wslpath -w "$gateway_context")
else
  export USERS_AUTH_PRIVATE_KEY_PATH="$private_key_path"
  export USERS_AUTH_PUBLIC_KEY_PATH="$public_key_path"
fi

export COMPOSE_BAKE=false
export DIS332_USERS_CONTEXT="$users_compose_context"
export DIS332_GATEWAY_CONTEXT="$gateway_compose_context"
export USERS_DATABASE_PORT=0
export USERS_TEST_HOST_PORT=0
export GATEWAY_TEST_HOST_PORT=0
export TWO_FACTOR_ENABLED=true
export TOTP_ENVELOPE_KEY_ID=dis332-test-key-v1
export TOTP_ENVELOPE_KEY
TOTP_ENVELOPE_KEY=$(python3 - <<'PY'
import base64
import secrets

print(base64.urlsafe_b64encode(secrets.token_bytes(32)).decode().rstrip("="))
PY
)
stable_two_factor_key=$TOTP_ENVELOPE_KEY

compose=(
  docker compose --project-name "$compose_project"
  --env-file "$compose_env_file"
  -f "$compose_definition"
  -f "$compose_overlay"
)

cleanup() {
  local status=$?
  "${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true
  rm -rf -- "$temporary_directory"
  return "$status"
}
trap cleanup EXIT
trap 'echo "2FA deployment assertion failed at line $LINENO." >&2' ERR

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
    provisioning_uri = json.load(source)["provisioning_uri"]
secret = parse_qs(urlparse(provisioning_uri).query)["secret"][0]
key = base64.b32decode(secret + "=" * (-len(secret) % 8), casefold=True)
counter = int(time.time() // 30) + int(sys.argv[2])
digest = hmac.new(key, struct.pack(">Q", counter), hashlib.sha1).digest()
offset = digest[-1] & 0x0F
value = struct.unpack(">I", digest[offset:offset + 4])[0] & 0x7FFFFFFF
print(f"{value % 1_000_000:06d}")
PY
}

totp_secret_hex() {
  python3 - "$1" <<'PY'
import base64
import json
import sys
from urllib.parse import parse_qs, urlparse

with open(sys.argv[1], encoding="utf-8") as source:
    provisioning_uri = json.load(source)["provisioning_uri"]
secret = parse_qs(urlparse(provisioning_uri).query)["secret"][0]
print(base64.b32decode(secret + "=" * (-len(secret) % 8), casefold=True).hex())
PY
}

database_scalar() {
  "${compose[@]}" exec -T users-db-test sh -c \
    'psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --tuples-only --no-align --command "$1"' \
    _ "$1"
}

session_count() {
  database_scalar 'SELECT count(*) FROM sessions'
}

capture_logs() {
  "${compose[@]}" logs --no-color users gateway >>"$service_logs" 2>&1 || true
}

assert_absent() {
  local sensitive_value=$1
  if grep --fixed-strings --quiet -- "$sensitive_value" "$service_logs"; then
    echo 'A sensitive 2FA or session value appeared in service logs.' >&2
    return 1
  fi
}

bash "$repository_root/scripts/prepare-users-auth-keypair.sh" \
  generate "$temporary_directory/keys"
"${compose[@]}" up --detach --build --wait users gateway

test -n "$(database_scalar 'SELECT version_num FROM alembic_version')"
test "$(database_scalar "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('two_factor_configurations', 'two_factor_recovery_codes', 'two_factor_challenges')")" = '3'
migration_container=$("${compose[@]}" ps --all --quiet users-migrations)
test -n "$migration_container"
test "$(docker inspect --format '{{.State.ExitCode}}' "$migration_container")" = '0'

gateway_url="http://$("${compose[@]}" port gateway 8000)"
registration_url="$gateway_url/api/v1/users"
password_session_url="$gateway_url/api/v1/users/sessions"
two_factor_session_url="$gateway_url/api/v1/users/sessions/two-factor"
two_factor_state_url="$gateway_url/api/v1/users/me/two-factor"
two_factor_start_url="$gateway_url/api/v1/users/me/two-factor/totp"
two_factor_confirmation_url="$gateway_url/api/v1/users/me/two-factor/totp/confirmation"
email="$(python3 -c 'import uuid; print(f"{uuid.uuid4()}@example.com")')"
password='CorrectPassword1'

registration_payload="$temporary_directory/registration.json"
python3 - "$registration_payload" "$email" "$password" <<'PY'
import json
import sys

with open(sys.argv[1], "w", encoding="utf-8") as destination:
    json.dump(
        {
            "display_name": "2FA Deployment User",
            "email": sys.argv[2],
            "password": sys.argv[3],
            "refresh_token_delivery": "body",
        },
        destination,
    )
PY
registration_body="$temporary_directory/registration-response.json"
registration_status=$(request_status "$registration_body" --request POST "$registration_url" \
  --header 'Content-Type: application/json' --data-binary "@$registration_payload")
assert_status 201 "$registration_status" registration
access_token=$(json_string "$registration_body" access_token)
registration_refresh_token=$(json_string "$registration_body" refresh_token)

enrollment_body="$temporary_directory/enrollment.json"
enrollment_status=$(request_status "$enrollment_body" --request POST "$two_factor_start_url" \
  --header "Authorization: Bearer $access_token")
assert_status 201 "$enrollment_status" enrollment
provisioning_uri=$(json_string "$enrollment_body" provisioning_uri)
confirmation_code=$(totp_from_enrollment "$enrollment_body" -1)

confirmation_payload="$temporary_directory/confirmation.json"
python3 - "$confirmation_payload" "$confirmation_code" <<'PY'
import json
import sys

with open(sys.argv[1], "w", encoding="utf-8") as destination:
    json.dump({"code": sys.argv[2]}, destination)
PY
confirmation_body="$temporary_directory/confirmation-response.json"
confirmation_status=$(request_status "$confirmation_body" \
  --request POST "$two_factor_confirmation_url" \
  --header 'Content-Type: application/json' \
  --header "Authorization: Bearer $access_token" \
  --data-binary "@$confirmation_payload")
assert_status 200 "$confirmation_status" confirmation
recovery_code=$(first_recovery_code "$confirmation_body")
recovery_code_hex=$(python3 -c 'import sys; print(sys.argv[1].encode().hex())' "$recovery_code")

plain_secret_hex=$(totp_secret_hex "$enrollment_body")
stored_secret_hex=$(database_scalar \
  "SELECT encode(totp_secret_ciphertext, 'hex') FROM two_factor_configurations")
test -n "$stored_secret_hex"
test "$stored_secret_hex" != "$plain_secret_hex"
if grep --fixed-strings --quiet -- "$plain_secret_hex" <<<"$stored_secret_hex"; then
  echo 'The TOTP seed appeared inside the stored ciphertext.' >&2
  exit 1
fi
test "$(database_scalar 'SELECT encryption_key_id FROM two_factor_configurations')" = \
  "$TOTP_ENVELOPE_KEY_ID"
test "$(database_scalar 'SELECT count(*) FROM two_factor_recovery_codes')" = '10'
test "$(database_scalar \
  "SELECT count(*) FROM two_factor_recovery_codes WHERE encode(code_hash, 'hex') = '$recovery_code_hex'")" = '0'
test "$(session_count)" = '1'

# Stop the API before restarting PostgreSQL. The project-scoped volume must keep
# the encrypted seed, recovery hashes, account and original session intact.
capture_logs
"${compose[@]}" stop users >/dev/null
"${compose[@]}" restart users-db-test >/dev/null
"${compose[@]}" up --detach --wait users-db-test >/dev/null
"${compose[@]}" up --detach --no-build --wait users >/dev/null
state_body="$temporary_directory/state-after-restart.json"
state_status=$(request_status "$state_body" --request GET "$two_factor_state_url" \
  --header "Authorization: Bearer $access_token")
assert_status 200 "$state_status" state-after-restart
python3 - "$state_body" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as source:
    state = json.load(source)
assert state["enabled"] is True
assert isinstance(state["confirmed_at"], str) and state["confirmed_at"]
PY

password_payload="$temporary_directory/password-session.json"
python3 - "$password_payload" "$email" "$password" <<'PY'
import json
import sys

with open(sys.argv[1], "w", encoding="utf-8") as destination:
    json.dump(
        {
            "email": sys.argv[2],
            "password": sys.argv[3],
            "refresh_token_delivery": "body",
        },
        destination,
    )
PY

# Enabled with missing key material must fail before the Users API becomes ready.
capture_logs
export TOTP_ENVELOPE_KEY=
if "${compose[@]}" up --detach --no-deps --no-build --force-recreate \
  --wait --wait-timeout 10 users >/dev/null 2>&1; then
  echo 'Users became ready with enabled 2FA and no encryption key.' >&2
  exit 1
fi
test -z "$("${compose[@]}" ps --status running -q users)"
capture_logs

# A disabled runtime starts without key material, retains encrypted rows, and
# refuses to downgrade an active account to password-only login.
export TWO_FACTOR_ENABLED=false
"${compose[@]}" up --detach --no-deps --no-build --force-recreate --wait users >/dev/null
disabled_state_body="$temporary_directory/disabled-state.json"
disabled_state_status=$(request_status "$disabled_state_body" \
  --request GET "$two_factor_state_url" --header "Authorization: Bearer $access_token")
assert_status 503 "$disabled_state_status" disabled-management
disabled_login_body="$temporary_directory/disabled-login.json"
disabled_login_status=$(request_status "$disabled_login_body" \
  --request POST "$password_session_url" --header 'Content-Type: application/json' \
  --data-binary "@$password_payload")
assert_status 202 "$disabled_login_status" disabled-active-account-login
disabled_challenge=$(json_string "$disabled_login_body" challenge)
disabled_factor_payload="$temporary_directory/disabled-factor.json"
python3 - "$disabled_factor_payload" "$disabled_challenge" <<'PY'
import json
import sys

with open(sys.argv[1], "w", encoding="utf-8") as destination:
    json.dump({"challenge": sys.argv[2], "totp_code": "000000"}, destination)
PY
disabled_factor_status=$(request_status "$temporary_directory/disabled-factor-response.json" \
  --request POST "$two_factor_session_url" --header 'Content-Type: application/json' \
  --data-binary "@$disabled_factor_payload")
assert_status 503 "$disabled_factor_status" disabled-challenge-completion
test "$(database_scalar 'SELECT count(*) FROM two_factor_configurations')" = '1'
test "$(database_scalar 'SELECT count(*) FROM two_factor_recovery_codes')" = '10'
test "$(session_count)" = '1'

capture_logs
export TWO_FACTOR_ENABLED=true
export TOTP_ENVELOPE_KEY=$stable_two_factor_key
"${compose[@]}" up --detach --no-deps --no-build --force-recreate --wait users >/dev/null

challenge_body="$temporary_directory/totp-challenge.json"
challenge_status=$(request_status "$challenge_body" --request POST "$password_session_url" \
  --header 'Content-Type: application/json' --data-binary "@$password_payload")
assert_status 202 "$challenge_status" password-challenge
challenge=$(json_string "$challenge_body" challenge)
totp_code=$(totp_from_enrollment "$enrollment_body" 0)
totp_payload="$temporary_directory/totp-session.json"
python3 - "$totp_payload" "$challenge" "$totp_code" <<'PY'
import json
import sys

with open(sys.argv[1], "w", encoding="utf-8") as destination:
    json.dump({"challenge": sys.argv[2], "totp_code": sys.argv[3]}, destination)
PY
totp_body="$temporary_directory/totp-session-response.json"
totp_status=$(request_status "$totp_body" --request POST "$two_factor_session_url" \
  --header 'Content-Type: application/json' --data-binary "@$totp_payload")
assert_status 201 "$totp_status" totp-login-after-restart
totp_access_token=$(json_string "$totp_body" access_token)
totp_refresh_token=$(json_string "$totp_body" refresh_token)
test "$(session_count)" = '2'

recovery_challenge_body="$temporary_directory/recovery-challenge.json"
recovery_challenge_status=$(request_status "$recovery_challenge_body" \
  --request POST "$password_session_url" --header 'Content-Type: application/json' \
  --data-binary "@$password_payload")
assert_status 202 "$recovery_challenge_status" recovery-password-challenge
recovery_challenge=$(json_string "$recovery_challenge_body" challenge)
recovery_payload="$temporary_directory/recovery-session.json"
python3 - "$recovery_payload" "$recovery_challenge" "$recovery_code" <<'PY'
import json
import sys

with open(sys.argv[1], "w", encoding="utf-8") as destination:
    json.dump({"challenge": sys.argv[2], "recovery_code": sys.argv[3]}, destination)
PY
recovery_body="$temporary_directory/recovery-session-response.json"
recovery_status=$(request_status "$recovery_body" --request POST "$two_factor_session_url" \
  --header 'Content-Type: application/json' --data-binary "@$recovery_payload")
assert_status 201 "$recovery_status" recovery-login-after-restart
recovery_access_token=$(json_string "$recovery_body" access_token)
recovery_refresh_token=$(json_string "$recovery_body" refresh_token)
test "$(session_count)" = '3'
test "$(request_status "$temporary_directory/replayed-recovery.json" \
  --request POST "$two_factor_session_url" --header 'Content-Type: application/json' \
  --data-binary "@$recovery_payload")" = '401'

disable_payload="$temporary_directory/disable.json"
python3 - "$disable_payload" "$password" <<'PY'
import json
import sys

with open(sys.argv[1], "w", encoding="utf-8") as destination:
    json.dump({"password": sys.argv[2]}, destination)
PY
disable_status=$(request_status /dev/null --request DELETE "$two_factor_state_url" \
  --header 'Content-Type: application/json' \
  --header "Authorization: Bearer $access_token" \
  --data-binary "@$disable_payload")
assert_status 204 "$disable_status" deactivation
test "$(database_scalar 'SELECT count(*) FROM two_factor_configurations')" = '0'
test "$(database_scalar 'SELECT count(*) FROM two_factor_recovery_codes')" = '0'

ordinary_login_body="$temporary_directory/ordinary-login.json"
ordinary_login_status=$(request_status "$ordinary_login_body" \
  --request POST "$password_session_url" --header 'Content-Type: application/json' \
  --data-binary "@$password_payload")
assert_status 201 "$ordinary_login_status" password-login-after-deactivation
ordinary_access_token=$(json_string "$ordinary_login_body" access_token)
ordinary_refresh_token=$(json_string "$ordinary_login_body" refresh_token)

capture_logs
for sensitive_value in "$stable_two_factor_key" "$password" "$confirmation_code" \
  "$totp_code" "$recovery_code" "$provisioning_uri" "$challenge" \
  "$recovery_challenge" "$disabled_challenge" "$access_token" "$registration_refresh_token" \
  "$totp_access_token" "$totp_refresh_token" "$recovery_access_token" \
  "$recovery_refresh_token" "$ordinary_access_token" "$ordinary_refresh_token"; do
  assert_absent "$sensitive_value"
done

echo 'Two-factor deployment assertions passed.'
