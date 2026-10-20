#!/usr/bin/env bash
set -Eeuo pipefail

env_file=$(realpath "${1:?usage: assert-gateway-session-contract.sh ENV_FILE COMPOSE_FILE}")
compose_file=$(realpath "${2:?usage: assert-gateway-session-contract.sh ENV_FILE COMPOSE_FILE}")

script_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
temporary_directory="$(mktemp -d /tmp/discordia-gateway-session.XXXXXX)"
compose_project="discordia-session-contract-$$"
# This fixture never contacts Google; verify the disabled provider boundary.
export USERS_GOOGLE_CLIENT_ID=""

private_key_path="$temporary_directory/keys/private.pem"
public_key_path="$temporary_directory/keys/public.pem"
compose_env_file="$env_file"
compose_definition="$compose_file"
if [[ ! -S /var/run/docker.sock ]] && command -v wslpath >/dev/null 2>&1; then
  # Docker Desktop's Windows CLI needs UNC paths when WSL integration is offline.
  compose_env_file=$(wslpath -w "$env_file")
  compose_definition=$(wslpath -w "$compose_file")
  export USERS_AUTH_PRIVATE_KEY_PATH="$(wslpath -w "$private_key_path")"
  export USERS_AUTH_PUBLIC_KEY_PATH="$(wslpath -w "$public_key_path")"
else
  export USERS_AUTH_PRIVATE_KEY_PATH="$private_key_path"
  export USERS_AUTH_PUBLIC_KEY_PATH="$public_key_path"
fi
compose=(docker compose --project-name "$compose_project" --env-file "$compose_env_file" -f "$compose_definition")

cleanup() {
  local status=$?
  if (( status != 0 )); then
    "${compose[@]}" logs --no-color --tail 80 users gateway >&2 || true
  fi
  "${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true
  rm -rf -- "$temporary_directory"
  return "$status"
}
trap cleanup EXIT

bash "$script_directory/prepare-users-auth-keypair.sh" generate "$temporary_directory/keys"

"${compose[@]}" up --detach --build --wait users gateway identity-echo

test "$("${compose[@]}" exec -T users awk '/^Uid:/{print $2}' /proc/1/status)" = '999'
test "$("${compose[@]}" exec -T users awk '/^Gid:/{print $2}' /proc/1/status)" = '999'
test "$("${compose[@]}" exec -T users stat -c '%a %u:%g' /run/discordia/users-auth-private-key.pem)" = \
  '400 999:999'

password_hash=$("${compose[@]}" run --rm --no-deps --entrypoint python users -c \
  'from argon2 import PasswordHasher; print(PasswordHasher().hash("correct horse battery staple"))')

"${compose[@]}" exec -T users-db-test \
  psql --username "${USERS_DATABASE_ADMIN_USER:-discordia_users_test_admin}" \
  --dbname "${USERS_DATABASE_NAME:-discordia_users_test}" \
  --set password_hash="$password_hash" <<'SQL' >/dev/null
INSERT INTO users (id, email, password_hash, status, is_staff, security_version)
VALUES (
  '00000000-0000-4000-8000-000000000001',
  'learner@example.test',
  :'password_hash',
  'active',
  false,
  3
), (
  '00000000-0000-4000-8000-000000000010',
  'staff@example.test',
  :'password_hash',
  'active',
  true,
  1
), (
  '00000000-0000-4000-8000-000000000011',
  'suspension-target@example.test',
  :'password_hash',
  'active',
  false,
  1
);
INSERT INTO profiles (user_id, display_name, bio)
VALUES
  ('00000000-0000-4000-8000-000000000001', 'Original name', 'Original bio'),
  ('00000000-0000-4000-8000-000000000011', 'Suspension target', 'Target bio');
SQL

gateway_url="http://127.0.0.1:${GATEWAY_TEST_HOST_PORT:-18016}"
login_response=$(curl --silent --show-error --fail-with-body \
  --request POST "$gateway_url/api/v1/users/sessions" \
  --header 'Content-Type: application/json' \
  --data '{"email":"learner@example.test","password":"correct horse battery staple","refresh_token_delivery":"body"}')
access_token=$(jq -er '.access_token' <<<"$login_response")
refresh_token=$(jq -er '.refresh_token' <<<"$login_response")
session_id=$(jq -er '.identity.session_id' <<<"$login_response")

request_status() {
  curl --silent --output /dev/null --write-out '%{http_code}' "$@"
}

# Public bootstrap is exact: Users, rather than Gateway JWT policy, rejects the
# disabled provider or malformed proof. Neighbouring methods/paths stay protected.
google_path="$gateway_url/api/v1/users/sessions/federated/google"
test "$(request_status --request POST "$google_path/challenges" \
  --header 'Content-Type: application/json' --data '{}')" = '503'
test "$(request_status --request POST "$google_path" \
  --header 'Content-Type: application/json' --data '{}')" = '422'
for suffix in '' '/challenges'; do
  test "$(request_status --request GET "$google_path$suffix")" = '401'
  test "$(request_status --request POST "$google_path$suffix/extra" \
    --header 'Content-Type: application/json' --data '{}')" = '401'
done

# Exercise the actual Users profile route after Kong strips the raw bearer and
# replaces spoofed identity. No Cloudinary account is required for text edits.
profile_url="$gateway_url/api/v1/users/me/profile"
profile_response=$(curl --silent --show-error --fail-with-body \
  --request PATCH "$profile_url" \
  --header "Authorization: Bearer $access_token" \
  --header 'X-Discordia-User-Id: 00000000-0000-4000-8000-000000000099' \
  --form 'name=Gateway profile' --form 'description=')
test "$(jq -er '.name' <<<"$profile_response")" = 'Gateway profile'
test "$(jq -r '.description' <<<"$profile_response")" = ''
test "$(request_status --request PATCH "$profile_url" \
  --header "Authorization: Bearer $access_token" --form 'name=')" = '422'
test "$(request_status --request PATCH "$profile_url" --form 'name=Unauthorized')" = '401'
profile_response=$(curl --silent --show-error --fail-with-body "$profile_url" \
  --header "Authorization: Bearer $access_token")
test "$(jq -er '.name' <<<"$profile_response")" = 'Gateway profile'

identity_response=$(curl --silent --show-error --fail-with-body \
  "$gateway_url/api/v1/servers/test" \
  --header "Authorization: Bearer $access_token" \
  --header 'X-Discordia-User-Id: 00000000-0000-4000-8000-000000000099' \
  --header 'X-Discordia-Session-Id: 00000000-0000-4000-8000-000000000099' \
  --header 'X-Discordia-Security-Version: 999' \
  --header 'X-Discordia-Is-Staff: true')
test "$(jq -er '.user_id' <<<"$identity_response")" = '00000000-0000-4000-8000-000000000001'
test "$(jq -er '.session_id' <<<"$identity_response")" = "$session_id"
test "$(jq -er '.security_version' <<<"$identity_response")" = '3'
test "$(jq -er '.is_staff' <<<"$identity_response")" = 'false'
test "$(jq -er '.authorization_present' <<<"$identity_response")" = 'false'

test "$(request_status "$gateway_url/api/v1/servers/test")" = '401'
test "$(request_status "$gateway_url/api/v1/servers/test" \
  --header 'Authorization: Bearer malformed')" = '401'

valid_websocket_status=$(request_status --http1.1 "$gateway_url/ws" \
  --header "Authorization: Bearer $access_token" \
  --header 'Connection: Upgrade' \
  --header 'Upgrade: websocket' \
  --header 'Sec-WebSocket-Version: 13' \
  --header 'Sec-WebSocket-Key: ZGlzY29yZGlhLXRlc3Q=' || true)
case "$valid_websocket_status" in
  101) ;;
  *) exit 1 ;;
esac

variant_tokens=$("${compose[@]}" run --rm --no-deps -T \
  --env TEST_SESSION_ID="$session_id" \
  --entrypoint python users - <<'PY'
import json
import os
import time

import jwt
from cryptography.hazmat.primitives.asymmetric import rsa

with open("/run/secrets/users_auth_private_key", encoding="utf-8") as key_file:
    private_key = key_file.read()

now = int(time.time())
base = {
    "iss": "discordia-users",
    "aud": "discordia-api",
    "sub": "00000000-0000-4000-8000-000000000001",
    "sid": os.environ["TEST_SESSION_ID"],
    "sv": 3,
    "iat": now - 60,
    "nbf": now - 60,
    "exp": now + 600,
}

def signed(**changes):
    claims = base | changes
    return jwt.encode(claims, private_key, algorithm="RS256", headers={"kid": "discordia-local-1"})

wrong_private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
print(json.dumps({
    "wrong_issuer": signed(iss="another-issuer"),
    "wrong_audience": signed(aud="another-api"),
    "expired": signed(iat=now - 600, nbf=now - 600, exp=now - 31),
    "stale_version": signed(sv=4),
    "wrong_key": jwt.encode(
        base,
        wrong_private_key,
        algorithm="RS256",
        headers={"kid": "discordia-local-1"},
    ),
}))
PY
)

for variant in wrong_issuer wrong_audience expired stale_version wrong_key; do
  token=$(jq -er --arg variant "$variant" '.[$variant]' <<<"$variant_tokens")
  test "$(request_status "$gateway_url/api/v1/servers/test" \
    --header "Authorization: Bearer $token")" = '401'
done

staff_login_response=$(curl --silent --show-error --fail-with-body \
  --request POST "$gateway_url/api/v1/users/sessions" \
  --header 'Content-Type: application/json' \
  --data '{"email":"staff@example.test","password":"correct horse battery staple","refresh_token_delivery":"body"}')
staff_access_token=$(jq -er '.access_token' <<<"$staff_login_response")
suspension_target_login=$(curl --silent --show-error --fail-with-body \
  --request POST "$gateway_url/api/v1/users/sessions" \
  --header 'Content-Type: application/json' \
  --data '{"email":"suspension-target@example.test","password":"correct horse battery staple","refresh_token_delivery":"body"}')
suspension_target_access_token=$(jq -er '.access_token' <<<"$suspension_target_login")
suspension_target_refresh_token=$(jq -er '.refresh_token' <<<"$suspension_target_login")
suspension_url="$gateway_url/api/v1/users/admin/00000000-0000-4000-8000-000000000011/suspensions"

# Kong must replace a client-supplied staff flag with the target's validated false value.
test "$(request_status --request POST "$suspension_url" \
  --header "Authorization: Bearer $suspension_target_access_token" \
  --header 'X-Discordia-Is-Staff: true')" = '403'
test "$(request_status --request POST "$suspension_url" \
  --header "Authorization: Bearer $staff_access_token")" = '204'
test "$(request_status --request POST "$suspension_url" \
  --header "Authorization: Bearer $staff_access_token")" = '204'

test "$(request_status --request POST "$gateway_url/api/v1/users/sessions" \
  --header 'Content-Type: application/json' \
  --data '{"email":"suspension-target@example.test","password":"correct horse battery staple","refresh_token_delivery":"body"}')" = '401'
test "$(request_status "$gateway_url/api/v1/servers/test" \
  --header "Authorization: Bearer $suspension_target_access_token")" = '401'
test "$(request_status --request POST "$gateway_url/api/v1/users/sessions/refresh" \
  --header 'Content-Type: application/json' \
  --data "{\"refresh_token\":\"$suspension_target_refresh_token\"}")" = '401'
test "$(request_status "$gateway_url/api/v1/users/me/profile" \
  --header "Authorization: Bearer $suspension_target_access_token")" = '401'
test "$(request_status --request PATCH "$gateway_url/api/v1/users/me/profile" \
  --header "Authorization: Bearer $suspension_target_access_token" \
  --form 'name=Must not change')" = '401'

suspension_state=$("${compose[@]}" exec -T users-db-test \
  psql --username "${USERS_DATABASE_ADMIN_USER:-discordia_users_test_admin}" \
  --dbname "${USERS_DATABASE_NAME:-discordia_users_test}" \
  --tuples-only --no-align --field-separator='|' <<'SQL'
SELECT
  status,
  security_version,
  (SELECT count(*) FROM account_actions
   WHERE user_id = '00000000-0000-4000-8000-000000000011'
     AND actor_user_id = '00000000-0000-4000-8000-000000000010'
     AND action = 'suspended' AND origin = 'staff'),
  (SELECT count(*) FROM sessions
   WHERE user_id = '00000000-0000-4000-8000-000000000011'
     AND revocation_reason = 'suspension'),
  (SELECT count(*) FROM identity_outbox
   WHERE user_id = '00000000-0000-4000-8000-000000000011'
     AND event_type = 'users.session_revoked.v1')
FROM users
WHERE id = '00000000-0000-4000-8000-000000000011';
SQL
)
test "$suspension_state" = 'suspended|2|1|1|1'

test "$(request_status --request DELETE "$gateway_url/api/v1/users/sessions/current" \
  --header 'Content-Type: application/json' \
  --data "{\"refresh_token\":\"$refresh_token\"}")" = '204'
test "$(request_status "$gateway_url/api/v1/servers/test" \
  --header "Authorization: Bearer $access_token")" = '401'

cookie_jar="$temporary_directory/cookies.txt"
cookie_login=$(curl --silent --show-error --fail-with-body \
  --cookie-jar "$cookie_jar" \
  --request POST "$gateway_url/api/v1/users/sessions" \
  --header 'Content-Type: application/json' \
  --data '{"email":"learner@example.test","password":"correct horse battery staple","refresh_token_delivery":"cookie"}')
cookie_access_token=$(jq -er '.access_token' <<<"$cookie_login")
refresh_headers="$temporary_directory/refresh-headers.txt"
test "$(request_status --dump-header "$refresh_headers" \
  --cookie "$cookie_jar" --cookie-jar "$cookie_jar" \
  --request POST "$gateway_url/api/v1/users/sessions/refresh" \
  --header 'Origin: http://127.0.0.1:18008')" = '200'
grep --quiet --ignore-case '^access-control-allow-origin: http://127.0.0.1:18008' "$refresh_headers"
grep --quiet --ignore-case '^access-control-allow-credentials: true' "$refresh_headers"
test "$(request_status --cookie "$cookie_jar" \
  --request DELETE "$gateway_url/api/v1/users/sessions/current" \
  --header 'Origin: http://127.0.0.1:18008')" = '204'
test "$(request_status "$gateway_url/api/v1/servers/test" \
  --header "Authorization: Bearer $cookie_access_token")" = '401'

websocket_status=$(request_status --http1.1 "$gateway_url/ws" \
  --header "Authorization: Bearer $(jq -er '.wrong_issuer' <<<"$variant_tokens")" \
  --header 'Connection: Upgrade' \
  --header 'Upgrade: websocket' \
  --header 'Sec-WebSocket-Version: 13' \
  --header 'Sec-WebSocket-Key: ZGlzY29yZGlhLXRlc3Q=' || true)
test "$websocket_status" = '401'

# Use a rapid malformed-input burst so a fixed minute boundary cannot make earlier
# login counts part of the assertion or spend Argon2 work merely to test Gateway.
login_was_throttled=false
for _ in $(seq 1 11); do
  login_status=$(request_status --request POST "$gateway_url/api/v1/users/sessions" \
    --header 'Content-Type: application/json' --data '{}')
  if [[ "$login_status" == '429' ]]; then
    login_was_throttled=true
    break
  fi
  test "$login_status" = '422'
done
test "$login_was_throttled" = 'true'

"${compose[@]}" stop users >/dev/null
test "$(request_status "$gateway_url/api/v1/servers/test" \
  --header "Authorization: Bearer $(jq -er '.wrong_issuer' <<<"$variant_tokens")")" = '401'
test "$(request_status "$gateway_url/api/v1/servers/test" \
  --header "Authorization: Bearer $cookie_access_token")" = '503'
test "$(request_status "$gateway_url/readyz")" = '200'

echo 'Gateway session contract assertions passed.'
