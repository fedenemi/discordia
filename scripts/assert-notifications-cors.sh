#!/usr/bin/env bash
set -Eeuo pipefail

env_file=${1:?usage: assert-notifications-cors.sh ENV_FILE COMPOSE_FILE GATEWAY_URL DIRECT_URL}
compose_file=${2:?usage: assert-notifications-cors.sh ENV_FILE COMPOSE_FILE GATEWAY_URL DIRECT_URL}
gateway_url=${3:?usage: assert-notifications-cors.sh ENV_FILE COMPOSE_FILE GATEWAY_URL DIRECT_URL}
direct_url=${4:?usage: assert-notifications-cors.sh ENV_FILE COMPOSE_FILE GATEWAY_URL DIRECT_URL}
override_file=$(mktemp)
temporary_directory=$(mktemp -d)
temporary_key_directory="${temporary_directory}/users-auth"
compose=(
  docker compose
  --project-name notifications-cors
  --env-file "$env_file"
  -f "$compose_file"
  -f "$override_file"
)
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
direct_preflight_headers=$(mktemp)
direct_response_headers=$(mktemp)

cleanup() {
  "${compose[@]}" down --remove-orphans --volumes >/dev/null 2>&1 || true
  rm -f "$override_file" "$direct_preflight_headers" "$direct_response_headers"
  rm -rf -- "$temporary_directory"
}
trap cleanup EXIT

bash "$script_dir/prepare-users-auth-keypair.sh" generate "$temporary_key_directory"

cat >"$override_file" <<YAML
volumes:
  users_postgres_data:
    name: discordia-cors-users
    external: false
  servers_postgres_data:
    name: discordia-cors-servers
    external: false
  notifications_postgres_data:
    name: discordia-cors-notifications
    external: false
  rabbitmq_data:
    name: discordia-cors-rabbitmq
    external: false
  communications_mongodb_data:
    name: discordia-cors-communications
    external: false
  cdn_data:
    name: discordia-cors-cdn
    external: false
secrets:
  users_auth_public_key:
    file: ${temporary_key_directory}/public.pem
YAML

"${compose[@]}" build gateway notifications
"${compose[@]}" up --detach --wait notifications
# Gateway CORS is owned by Kong, so this assertion does not need its backend services.
"${compose[@]}" up --detach --wait --no-deps gateway
bash "$script_dir/assert-gateway-cors.sh" "$gateway_url"

curl --silent --show-error --dump-header "$direct_preflight_headers" --output /dev/null --request OPTIONS "$direct_url/api/v1/notifications" --header 'Origin: http://localhost:18008' --header 'Access-Control-Request-Method: POST' --header 'Access-Control-Request-Headers: Content-Type'

curl --fail --silent --show-error --dump-header "$direct_response_headers" --output /dev/null --header 'Origin: http://localhost:18008' "$direct_url/readyz"

for headers in "$direct_preflight_headers" "$direct_response_headers"; do
  if grep --quiet --ignore-case '^access-control-allow-origin:' "$headers"; then
    echo 'Direct Notifications service unexpectedly approved CORS.' >&2
    exit 1
  fi
  if grep --quiet --ignore-case '^access-control-allow-credentials:' "$headers"; then
    echo 'Direct Notifications service unexpectedly emitted CORS credentials.' >&2
    exit 1
  fi
done

echo 'Gateway and direct Notifications CORS assertions passed.'
