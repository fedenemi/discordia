#!/usr/bin/env bash
set -euo pipefail

repository_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
gateway_image=${1:-discordia-gateway:local}
temporary_directory="$(mktemp -d /tmp/discordia-gateway-unit.XXXXXX)"
render_container=""
cleanup() {
  if [[ -n "$render_container" ]]; then
    docker rm --force "$render_container" >/dev/null 2>&1 || true
  fi
  rm -rf -- "$temporary_directory"
}
trap cleanup EXIT

openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 \
  -out "$temporary_directory/private.pem" >/dev/null 2>&1
openssl pkey -in "$temporary_directory/private.pem" -pubout \
  -out "$temporary_directory/public.pem" >/dev/null 2>&1
chmod 755 "$temporary_directory"
chmod 644 "$temporary_directory/private.pem" "$temporary_directory/public.pem"

docker run --rm \
  --entrypoint sh \
  "$gateway_image" \
  -c 'kong prepare -p /tmp/kong >/dev/null && grep -F "env DISCORDIA_BACKEND_SERVICE_CREDENTIAL;" /tmp/kong/nginx.conf >/dev/null'

tests_mount="$repository_root/tests"
keys_mount="$temporary_directory"
if [[ ! -S /var/run/docker.sock ]] && command -v wslpath >/dev/null 2>&1; then
  # Docker Desktop's Windows CLI needs UNC paths when WSL integration is offline.
  tests_mount=$(wslpath -w "$tests_mount")
  keys_mount=$(wslpath -w "$keys_mount")
fi

render_container=$(docker run --detach \
  --env DISCORDIA_ENVIRONMENT=production \
  --env DISCORDIA_USERS_BASE_URL=https://users.example.test \
  --env DISCORDIA_SERVERS_BASE_URL=https://servers.example.test \
  --env DISCORDIA_COMMUNICATIONS_BASE_URL=https://communications.example.test \
  --env DISCORDIA_NOTIFICATIONS_BASE_URL=https://notifications.example.test \
  --env DISCORDIA_AUTH_PUBLIC_KEY_PATH=/run/secrets/users_auth_public_key \
  --env DISCORDIA_AUTH_KEY_ID=render-test-key \
  --env DISCORDIA_CORS_ORIGINS=https://app.example.test \
  --env DISCORDIA_BACKEND_SERVICE_CREDENTIAL=render-test-credential \
  --volume "$keys_mount/public.pem:/run/secrets/users_auth_public_key:ro" \
  "$gateway_image")

for _ in {1..30}; do
  if docker exec "$render_container" test -s /tmp/discordia-kong.yaml; then
    break
  fi
  sleep 1
done

test "$(docker exec "$render_container" \
  grep -F -c 'https://users.example.test' /tmp/discordia-kong.yaml)" = '5'
if docker exec "$render_container" \
  grep -F 'http://users:8000' /tmp/discordia-kong.yaml >/dev/null; then
  echo "Render configuration retained a Compose-only Users URL" >&2
  exit 1
fi
test "$(docker exec "$render_container" \
  grep -F -c 'url: https://communications.example.test' /tmp/discordia-kong.yaml)" = '2'
docker exec "$render_container" \
  grep -F 'name: communications-attachments-api' /tmp/discordia-kong.yaml >/dev/null
if docker exec "$render_container" \
  grep -E 'communications(-replica)?:8000|http://communications-upstream' \
  /tmp/discordia-kong.yaml >/dev/null; then
  echo "Render configuration retained a Compose-only Communications upstream" >&2
  exit 1
fi
docker rm --force "$render_container" >/dev/null
render_container=""

docker run --rm \
  --volume "$tests_mount:/workspace/tests:ro" \
  --volume "$keys_mount:/workspace/keys:ro" \
  --entrypoint resty \
  "$gateway_image" \
  /workspace/tests/unit/jwt_spec.lua \
  /workspace/keys/private.pem \
  /workspace/keys/public.pem

docker run --rm \
  --volume "$tests_mount:/workspace/tests:ro" \
  --entrypoint resty \
  "$gateway_image" \
  /workspace/tests/unit/session_validator_spec.lua

docker run --rm \
  --volume "$tests_mount:/workspace/tests:ro" \
  --entrypoint resty \
  "$gateway_image" \
  /workspace/tests/unit/handler_spec.lua
