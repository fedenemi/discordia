#!/usr/bin/env bash
set -Eeuo pipefail

env_file=$(realpath "${1:?usage: assert-password-recovery-contract.sh ENV_FILE COMPOSE_FILE}")
compose_file=$(realpath "${2:?usage: assert-password-recovery-contract.sh ENV_FILE COMPOSE_FILE}")
infra_directory=$(dirname "$compose_file")
temporary_directory=$(mktemp -d /tmp/discordia-gateway-recovery.XXXXXX)
compose_project="discordia-gateway-recovery-$$"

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

export RECOVERY_ENVELOPE_KEY_ID=recovery-gateway-test-v1
export RECOVERY_ENVELOPE_KEY
RECOVERY_ENVELOPE_KEY=$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')
export USERS_RECOVERY_ENABLED=false
export USERS_RECOVERY_PUBLISHER_ENABLED=false
export USERS_DATABASE_PORT=0
export USERS_TEST_HOST_PORT=0
export GATEWAY_TEST_HOST_PORT=0

compose=(docker compose --project-name "$compose_project" --env-file "$compose_env_file" -f "$compose_definition")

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

request_status() {
  curl --silent --show-error --output "$1" --write-out '%{http_code}' "${@:2}"
}

header_value() {
  local name=${1,,}
  local file=$2
  awk -v name="$name" '
    BEGIN { FS = ":" }
    tolower($1) == name {
      sub(/^[^:]*:[[:space:]]*/, "", $0)
      sub(/[[:space:]]+$/, "", $0)
      print
      exit
    }
  ' "$file"
}

assert_absent() {
  local value=$1
  local file=$2
  if grep --fixed-strings --quiet -- "$value" "$file"; then
    echo "Sensitive request value appeared in $file." >&2
    return 1
  fi
}

bash "$infra_directory/scripts/prepare-users-auth-keypair.sh" generate "$temporary_directory/keys"
"${compose[@]}" up --detach --build --wait users gateway identity-echo

gateway_url="http://$("${compose[@]}" port gateway 8000)"
recovery_url="$gateway_url/api/v1/users/password-recovery-requests"
reset_url="$gateway_url/api/v1/users/password-resets"

disabled_body="$temporary_directory/disabled.json"
disabled_headers="$temporary_directory/disabled.headers"
disabled_status=$(request_status "$disabled_body" --dump-header "$disabled_headers" \
  --request POST "$recovery_url" --header 'Content-Type: application/json' \
  --data '{"email":"disabled@example.com"}')
test "$disabled_status" = '503'
test "$(jq -er '.code' "$disabled_body")" = 'recovery_unavailable'
test "$(header_value cache-control "$disabled_headers")" = 'no-store'
test "$(header_value retry-after "$disabled_headers")" = '60'

export USERS_RECOVERY_ENABLED=true
"${compose[@]}" up --detach --no-build --force-recreate --wait users

password_hash=$("${compose[@]}" run --rm --no-deps --entrypoint python users -c \
  'from argon2 import PasswordHasher; print(PasswordHasher().hash("OriginalPassword1"))')
reset_token=$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')
reset_token_hash=$(python3 -c 'import base64, hashlib, sys; print(hashlib.sha256(base64.urlsafe_b64decode(sys.argv[1] + "=")).hexdigest())' "$reset_token")

"${compose[@]}" exec -T users-db-test \
  psql --username "${USERS_DATABASE_ADMIN_USER:-discordia_users_test_admin}" \
  --dbname "${USERS_DATABASE_NAME:-discordia_users_test}" \
  --set password_hash="$password_hash" --set token_hash="$reset_token_hash" <<'SQL' >/dev/null
INSERT INTO users (id, email, password_hash, status, is_staff, security_version)
VALUES
  ('00000000-0000-4000-8000-000000000201', 'known@example.com', :'password_hash', 'active', false, 1),
  ('00000000-0000-4000-8000-000000000202', 'reset@example.com', :'password_hash', 'active', false, 1);

INSERT INTO password_reset_tokens (id, user_id, token_hash, created_at, expires_at)
VALUES (
  '00000000-0000-4000-8000-000000000203',
  '00000000-0000-4000-8000-000000000202',
  decode(:'token_hash', 'hex'),
  now(),
  now() + interval '1 hour'
);
SQL

preflight_headers="$temporary_directory/preflight.headers"
preflight_status=$(request_status /dev/null --dump-header "$preflight_headers" \
  --request OPTIONS "$recovery_url" \
  --header 'Origin: http://127.0.0.1:18008' \
  --header 'Access-Control-Request-Method: POST' \
  --header 'Access-Control-Request-Headers: Content-Type')
test "$preflight_status" = '200'
test "$(header_value access-control-allow-origin "$preflight_headers")" = 'http://127.0.0.1:18008'
test "$(header_value access-control-allow-credentials "$preflight_headers")" = 'true'

known_body="$temporary_directory/known.json"
known_headers="$temporary_directory/known.headers"
known_status=$(request_status "$known_body" --dump-header "$known_headers" \
  --request POST "$recovery_url" \
  --header 'Origin: http://127.0.0.1:18008' \
  --header 'Content-Type: application/json' \
  --header 'Authorization: Bearer forged.payload.signature' \
  --header 'X-Discordia-User-Id: 00000000-0000-4000-8000-000000000999' \
  --header 'X-Discordia-Session-Id: 00000000-0000-4000-8000-000000000999' \
  --header 'X-Discordia-Security-Version: 999' \
  --header 'X-Discordia-Is-Staff: true' \
  --data '{"email":"known@example.com"}')
test "$known_status" = '202'
test "$(header_value cache-control "$known_headers")" = 'no-store'
test "$(header_value access-control-allow-origin "$known_headers")" = 'http://127.0.0.1:18008'

unknown_body="$temporary_directory/unknown.json"
unknown_headers="$temporary_directory/unknown.headers"
unknown_status=$(request_status "$unknown_body" --dump-header "$unknown_headers" \
  --request POST "$recovery_url" --header 'Content-Type: application/json' \
  --data '{"email":"unknown@example.com"}')
test "$unknown_status" = '202'
test "$(header_value cache-control "$unknown_headers")" = 'no-store'
cmp --silent "$known_body" "$unknown_body"

invalid_email='invalid-email-value-that-must-not-be-reflected'
invalid_body="$temporary_directory/invalid.json"
invalid_status=$(request_status "$invalid_body" --request POST "$recovery_url" \
  --header 'Content-Type: application/json' --data "{\"email\":\"$invalid_email\"}")
test "$invalid_status" = '422'
test "$(jq -er '.code' "$invalid_body")" = 'invalid_email'
assert_absent "$invalid_email" "$invalid_body"

oversized_request="$temporary_directory/oversized-request.json"
printf '{"email":"' >"$oversized_request"
head -c 9000 /dev/zero | tr '\0' x >>"$oversized_request"
printf '"}' >>"$oversized_request"
oversized_body="$temporary_directory/oversized-response.json"
oversized_status=$(request_status "$oversized_body" --request POST "$recovery_url" \
  --header 'Content-Type: application/json' --data-binary "@$oversized_request")
test "$oversized_status" = '413'
assert_absent "$(head -c 64 "$oversized_request")" "$oversized_body"

rate_limited=false
for _ in $(seq 1 6); do
  limited_body="$temporary_directory/rate-limit.json"
  status=$(request_status "$limited_body" --request POST "$recovery_url" \
    --header 'Content-Type: application/json' --data '{"email":"unknown@example.com"}')
  if [[ "$status" == '429' ]]; then
    test "$(jq -er '.message' "$limited_body")" = \
      'Too many password recovery requests. Try again later.'
    rate_limited=true
    break
  fi
  test "$status" = '202'
done
test "$rate_limited" = 'true'

reset_payload="$temporary_directory/reset.json"
jq --null-input --arg token "$reset_token" '{
  reset_id: "00000000-0000-4000-8000-000000000203",
  token: $token,
  new_password: "ReplacementPassword1",
  new_password_confirmation: "ReplacementPassword1"
}' >"$reset_payload"
reset_headers="$temporary_directory/reset.headers"
reset_body="$temporary_directory/reset-response.txt"
reset_status=$(request_status "$reset_body" --dump-header "$reset_headers" \
  --request POST "$reset_url" --header 'Content-Type: application/json' \
  --data-binary "@$reset_payload")
test "$reset_status" = '204'
test ! -s "$reset_body"
test "$(header_value cache-control "$reset_headers")" = 'no-store'

used_body="$temporary_directory/used.json"
used_status=$(request_status "$used_body" --request POST "$reset_url" \
  --header 'Content-Type: application/json' --data-binary "@$reset_payload")
test "$used_status" = '400'
test "$(jq -er '.code' "$used_body")" = 'invalid_recovery_link'
assert_absent "$reset_token" "$used_body"

mismatch_payload="$temporary_directory/mismatch.json"
jq --null-input --arg token "$reset_token" '{
  reset_id: "00000000-0000-4000-8000-000000000203",
  token: $token,
  new_password: "SensitivePassword1",
  new_password_confirmation: "DifferentPassword1"
}' >"$mismatch_payload"
mismatch_body="$temporary_directory/mismatch-response.json"
mismatch_status=$(request_status "$mismatch_body" --request POST "$reset_url" \
  --header 'Content-Type: application/json' --data-binary "@$mismatch_payload")
test "$mismatch_status" = '422'
test "$(jq -er '.code' "$mismatch_body")" = 'password_confirmation_mismatch'
assert_absent 'SensitivePassword1' "$mismatch_body"
assert_absent 'DifferentPassword1' "$mismatch_body"

oversized_reset="$temporary_directory/oversized-reset.json"
printf '{"token":"' >"$oversized_reset"
head -c 9000 /dev/zero | tr '\0' z >>"$oversized_reset"
printf '"}' >>"$oversized_reset"
test "$(request_status /dev/null --request POST "$reset_url" \
  --header 'Content-Type: application/json' --data-binary "@$oversized_reset")" = '413'

test "$(request_status /dev/null "$gateway_url/api/v1/users/protected-check")" = '401'

gateway_logs="$temporary_directory/gateway.log"
"${compose[@]}" logs --no-color gateway >"$gateway_logs"
assert_absent "$reset_token" "$gateway_logs"
assert_absent 'ReplacementPassword1' "$gateway_logs"
assert_absent "$invalid_email" "$gateway_logs"

echo 'Gateway password-recovery contract assertions passed.'
