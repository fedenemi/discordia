#!/usr/bin/env bash
set -Eeuo pipefail

base_url=${1:?usage: assert-gateway-cors.sh BASE_URL}
allowed_origins=(
  http://localhost:8081
  http://127.0.0.1:8081
  http://localhost:5173
  http://127.0.0.1:5173
  http://localhost:18007
  http://127.0.0.1:18007
  http://localhost:18008
  http://127.0.0.1:18008
)
expected_methods='delete,get,options,patch,post,put'
expected_headers='accept,authorization,content-type,x-request-id'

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

normalize_set() {
  tr ',' '\n' |
    sed -E 's/^[[:space:]]+|[[:space:]]+$//g' |
    sed '/^$/d' |
    tr '[:upper:]' '[:lower:]' |
    sort |
    awk 'BEGIN { separator = "" } { printf "%s%s", separator, $0; separator = "," } END { print "" }'
}

preflight() {
  local output=$1
  local origin=$2
  local method=$3
  local request_headers=$4
  curl --silent --show-error --dump-header "$output" --output /dev/null \
    --write-out '%{http_code}' \
    --request OPTIONS "$base_url/api/v1/notifications" \
    --header "Origin: $origin" \
    --header "Access-Control-Request-Method: $method" \
    --header "Access-Control-Request-Headers: $request_headers"
}

assert_allowed_origin_preflight() {
  local origin=$1
  local headers=$2
  local status=$3
  test "$status" = "200"
  test "$(header_value access-control-allow-origin "$headers")" = "$origin"
  test "$(header_value access-control-allow-methods "$headers" | normalize_set)" = "$expected_methods"
  test "$(header_value access-control-allow-headers "$headers" | normalize_set)" = "$expected_headers"
  if grep --quiet --ignore-case '^access-control-allow-credentials:' "$headers"; then
    echo 'Kong unexpectedly emitted a CORS credentials header.' >&2
    exit 1
  fi
}

assert_rejected_origin_preflight() {
  local headers=$1
  if grep --quiet --ignore-case '^access-control-allow-origin:' "$headers"; then
    echo 'Kong approved a disallowed CORS request.' >&2
    exit 1
  fi
  if grep --quiet --ignore-case '^access-control-allow-credentials:' "$headers"; then
    echo 'Kong unexpectedly emitted CORS credentials for a rejected request.' >&2
    exit 1
  fi
}

headers=$(mktemp)
trap 'rm -f "$headers"' EXIT

for origin in "${allowed_origins[@]}"; do
  status=$(preflight "$headers" "$origin" POST Content-Type)
  assert_allowed_origin_preflight "$origin" "$headers" "$status"
done

status=$(preflight "$headers" https://untrusted.invalid POST Content-Type)
assert_rejected_origin_preflight "$headers"

status=$(preflight "$headers" http://localhost:18008 TRACE Content-Type)
assert_allowed_origin_preflight http://localhost:18008 "$headers" "$status"

status=$(preflight "$headers" http://localhost:18008 POST X-Unlisted-Header)
assert_allowed_origin_preflight http://localhost:18008 "$headers" "$status"

echo 'Gateway CORS allow/reject assertions passed.'
