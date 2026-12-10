#!/usr/bin/env bash
set -Eeuo pipefail

repository_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
infra_root="$(cd "${DISCORDIA_INFRA_ROOT:-$repository_root/../discordia-infra}" && pwd)"
temporary_directory="$(mktemp -d /tmp/discordia-browser-ws.XXXXXX)"
project="discordia-browser-ws-$$"

export USERS_AUTH_PRIVATE_KEY_PATH="$temporary_directory/keys/private.pem"
export USERS_AUTH_PUBLIC_KEY_PATH="$temporary_directory/keys/public.pem"
export COMMUNICATIONS_MONGODB_KEYFILE_PATH="$temporary_directory/communications.key"

cat > "$temporary_directory/gateway.override.yaml" <<EOF
services:
  gateway:
    image: discordia-gateway:browser-ws-test
    build:
      context: "$repository_root"
      dockerfile: Dockerfile
EOF

compose=(docker compose --project-name "$project" \
  --env-file "$infra_root/.env.test.example" \
  -f "$infra_root/compose.test.yaml" \
  -f "$temporary_directory/gateway.override.yaml")

cleanup() {
  local status=$?
  if (( status != 0 )); then
    "${compose[@]}" logs --no-color --tail 60 users gateway communications >&2 || true
  fi
  "${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true
  rm -rf -- "$temporary_directory"
  return "$status"
}
trap cleanup EXIT

bash "$infra_root/scripts/prepare-users-auth-keypair.sh" generate "$temporary_directory/keys"
bash "$infra_root/database-init/mongodb/prepare-keyfile.sh" \
  generate "$temporary_directory/communications.key"

"${compose[@]}" up --detach --build --wait \
  users communications communications-replica channel-access-test
"${compose[@]}" up --detach --build --wait gateway

"${compose[@]}" exec -T users python - <<'PY'
import base64
import http.client
import json
import os
import secrets
import time
import urllib.request
from uuid import uuid4

import jwt


def api(method, path, payload):
    request = urllib.request.Request(
        "http://gateway:8000" + path,
        data=json.dumps(payload).encode(),
        headers={"Content-Type": "application/json"},
        method=method,
    )
    with urllib.request.urlopen(request, timeout=5) as response:
        return response.status, json.load(response) if response.status != 204 else None


def handshake(headers):
    connection = http.client.HTTPConnection("gateway", 8000, timeout=5)
    request_headers = {
        "Connection": "Upgrade",
        "Upgrade": "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": base64.b64encode(os.urandom(16)).decode(),
    }
    request_headers.update(headers)
    connection.request("GET", "/ws", headers=request_headers)
    response = connection.getresponse()
    result = response.status, response.getheader("Sec-WebSocket-Protocol"), str(response.headers)
    connection.close()
    return result


status, registration = api("POST", "/api/v1/users", {
    "display_name": "Browser WebSocket test",
    "email": f"browser-ws-{uuid4().hex[:12]}@gmail.com",
    "password": "Aa1" + secrets.token_urlsafe(16),
    "refresh_token_delivery": "body",
})
assert status == 201
token = registration["access_token"]
refresh_token = registration["refresh_token"]
protocols = "discordia.auth.v1, discordia.jwt." + token

profile_request = urllib.request.Request(
    "http://gateway:8000/api/v1/users/me/profile",
    headers={"Authorization": "Bearer " + token},
)
with urllib.request.urlopen(profile_request, timeout=5) as response:
    assert response.status == 200

valid = handshake({
    "Sec-WebSocket-Protocol": protocols,
    "X-Discordia-User-Id": "00000000-0000-4000-8000-000000000099",
    "X-Discordia-Session-Id": "00000000-0000-4000-8000-000000000099",
    "X-Discordia-Is-Staff": "true",
    "X-Discordia-Gateway-Authorization": "forged",
})
assert valid[:2] == (101, "discordia.auth.v1"), valid[:2]
assert token not in valid[2]
assert handshake({"Authorization": "Bearer " + token})[0] == 101
assert handshake({"Authorization": "Bearer " + token,
                  "Sec-WebSocket-Protocol": protocols})[0] == 401
assert handshake({"Sec-WebSocket-Protocol": "discordia.jwt." + token})[0] == 401
assert handshake({})[0] == 401
parts = token.split(".")
parts[2] = ("A" if parts[2][0] != "A" else "B") + parts[2][1:]
assert handshake({"Sec-WebSocket-Protocol":
                  "discordia.auth.v1, discordia.jwt." + ".".join(parts)})[0] == 401
assert handshake({"Sec-WebSocket-Protocol":
                  "discordia.auth.v1, discordia.jwt." + "A" * 4200})[0] == 401

claims = jwt.decode(token, options={"verify_signature": False})
now = int(time.time())
claims.update(iat=now - 600, nbf=now - 600, exp=now - 60)
with open("/run/discordia/users-auth-private-key.pem", encoding="utf-8") as key_file:
    expired = jwt.encode(claims, key_file.read(), algorithm="RS256",
                         headers={"kid": "discordia-local-1"})
assert handshake({"Sec-WebSocket-Protocol":
                  "discordia.auth.v1, discordia.jwt." + expired})[0] == 401

assert api("DELETE", "/api/v1/users/sessions/current",
           {"refresh_token": refresh_token})[0] == 204
assert handshake({"Sec-WebSocket-Protocol": protocols})[0] == 401
print("Browser-compatible WebSocket contract assertions passed.")
PY
