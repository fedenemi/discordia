#!/usr/bin/env bash
set -euo pipefail

repository_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
gateway_image=${1:-discordia-gateway:local}
temporary_directory="$(mktemp -d /tmp/discordia-gateway-unit.XXXXXX)"
trap 'rm -rf -- "$temporary_directory"' EXIT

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
