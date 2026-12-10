#!/usr/bin/env bash
# Prove which address Kong uses as "the client" for per-IP rate limits.
#
# Behind Render the TCP peer is always a Render proxy, so the entrypoint trusts
# Render's hops and resolves the client from X-Forwarded-For. This script checks
# that two clients get separate buckets there, that a value a client writes into
# the header cannot move it to another bucket, and that a gateway with no proxy in
# front (local Compose) ignores the header completely.
#
# No backend is started: rate limiting runs before Kong proxies, and every response
# carries the caller's remaining allowance, including the upstream failure returned
# here. Users points at a closed loopback port so that failure is an immediate
# refusal instead of a DNS lookup whose duration depends on the host.
set -Eeuo pipefail

repository_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
gateway_image=${1:-discordia-gateway:local}
temporary_directory="$(mktemp -d /tmp/discordia-gateway-client-ip.XXXXXX)"
# Fixed names, not captured ids: cleanup must find a gateway that failed to start.
render_gateway="discordia-gateway-client-ip-$$-render"
local_gateway="discordia-gateway-client-ip-$$-local"
closed_upstream=http://127.0.0.1:9
cleanup() {
  docker rm --force "$render_gateway" "$local_gateway" >/dev/null 2>&1 || true
  rm -rf -- "$temporary_directory"
}
trap cleanup EXIT

openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 \
  -out "$temporary_directory/private.pem" >/dev/null 2>&1
openssl pkey -in "$temporary_directory/private.pem" -pubout \
  -out "$temporary_directory/public.pem" >/dev/null 2>&1
chmod 755 "$temporary_directory"
chmod 644 "$temporary_directory/public.pem"

keys_mount="$temporary_directory"
if [[ ! -S /var/run/docker.sock ]] && command -v wslpath >/dev/null 2>&1; then
  # Docker Desktop's Windows CLI needs UNC paths when WSL integration is offline.
  keys_mount=$(wslpath -w "$keys_mount")
fi

start_gateway() {
  local container=$1
  shift
  docker run --detach --name "$container" "$@" "$gateway_image" >/dev/null
  for _ in {1..60}; do
    if docker exec "$container" kong health >/dev/null 2>&1; then
      docker exec --interactive "$container" sh -c 'cat > /tmp/client_ip_probe.lua' \
        < "$repository_root/tests/client_ip_probe.lua"
      return 0
    fi
    sleep 1
  done
  docker logs --tail 40 "$container" >&2 || true
  echo "Gateway did not become healthy" >&2
  return 1
}

# The limit counts per wall-clock minute. Starting early in a minute keeps one
# group of probes inside a single window.
wait_for_fresh_minute() {
  local second
  second=$((10#$(date +%S)))
  if (( second > 40 )); then
    sleep $((61 - second))
  fi
}

remaining() {
  local output
  output=$(docker exec "$1" resty /tmp/client_ip_probe.lua "$2")
  printf '%s' "${output#* }"
}

expect() {
  if [[ "$2" != "$3" ]]; then
    echo "$1: expected $3 remaining requests, got $2" >&2
    exit 1
  fi
}

start_gateway "$render_gateway" \
  --env RENDER=true \
  --env DISCORDIA_USERS_BASE_URL="$closed_upstream" \
  --env DISCORDIA_SERVERS_BASE_URL=https://servers.example.test \
  --env DISCORDIA_COMMUNICATIONS_BASE_URL=https://communications.example.test \
  --env DISCORDIA_NOTIFICATIONS_BASE_URL=https://notifications.example.test \
  --env DISCORDIA_AUTH_PUBLIC_KEY_PATH=/run/secrets/users_auth_public_key \
  --env DISCORDIA_AUTH_KEY_ID=render-test-key \
  --env DISCORDIA_CORS_ORIGINS=https://app.example.test \
  --env DISCORDIA_BACKEND_SERVICE_CREDENTIAL=render-test-credential \
  --volume "$keys_mount/public.pem:/run/secrets/users_auth_public_key:ro"

# Render's private proxy (10.x) is the last entry; the client is the one before it.
first_client="198.51.100.7, 10.0.0.9"
second_client="198.51.100.8, 10.0.0.9"
wait_for_fresh_minute
expect "first client, first request" "$(remaining "$render_gateway" "$first_client")" 9
expect "first client, second request" "$(remaining "$render_gateway" "$first_client")" 8
expect "second client has its own bucket" "$(remaining "$render_gateway" "$second_client")" 9
expect "a forged leading entry stays in the first client's bucket" \
  "$(remaining "$render_gateway" "203.0.113.99, $first_client")" 7

start_gateway "$local_gateway" --env DISCORDIA_USERS_BASE_URL="$closed_upstream"
wait_for_fresh_minute
expect "local gateway, first request" "$(remaining "$local_gateway" "198.51.100.7")" 9
expect "local gateway ignores the header" "$(remaining "$local_gateway" "198.51.100.8")" 8

echo "Client IP contract assertions passed."
