#!/usr/bin/env bash
# Exercise the App observer against a disposable real-service stack.
set -Eeuo pipefail
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
infra="$repo/../discordia-infra"
temporary="$(mktemp -d /tmp/discordia-presence.XXXXXX)"
project="discordia-presence-$$"
export USERS_AUTH_PRIVATE_KEY_PATH="$temporary/keys/private.pem"
export USERS_AUTH_PUBLIC_KEY_PATH="$temporary/keys/public.pem"
export COMMUNICATIONS_MONGODB_KEYFILE_PATH="$temporary/communications.key"
export COMMUNICATIONS_TEST_SERVERS_BASE_URL=http://servers:8000

cat > "$temporary/presence.yaml" <<'YAML'
services:
  users-db-test:
    ports: !reset []
  servers-db-test:
    ports: !reset []
  communications-db-test:
    ports: !reset []
  rabbitmq-test:
    ports: !reset []
  users:
    ports: !reset []
  gateway:
    ports: !override
      - "127.0.0.1::8000"
  servers:
    environment:
      INVITATIONS_LANDING_URL: http://localhost:5173/invite
    depends_on: !override
      servers-migrations-test:
        condition: service_completed_successfully
      rabbitmq-test:
        condition: service_healthy
  communications:
    depends_on: !override
      communications-migrations-test:
        condition: service_completed_successfully
      servers:
        condition: service_healthy
      rabbitmq-test:
        condition: service_healthy
  communications-replica:
    depends_on: !override
      communications-migrations-test:
        condition: service_completed_successfully
      servers:
        condition: service_healthy
      rabbitmq-test:
        condition: service_healthy
YAML
compose=(docker compose --project-name "$project" --env-file "$infra/.env.test.example"
  -f "$infra/compose.test.yaml" -f "$temporary/presence.yaml")
cleanup() {
  local result=$?
  "${compose[@]}" down --remove-orphans >/dev/null 2>&1 || true
  rm -rf -- "$temporary"
  return "$result"
}
trap cleanup EXIT
bash "$infra/scripts/prepare-users-auth-keypair.sh" generate "$temporary/keys"
bash "$infra/database-init/mongodb/prepare-keyfile.sh" generate "$temporary/communications.key"
"${compose[@]}" up --detach --build --wait users servers communications communications-replica
"${compose[@]}" up --detach --build --wait gateway
address=$("${compose[@]}" port gateway 8000)
export DISCORDIA_VOICE_PRESENCE_TEST_URL="http://$address"
export DISCORDIA_VOICE_PRESENCE_STATE_DIR="$temporary"
export DISCORDIA_VOICE_PRESENCE_PROJECT="$project"
printf '%s' "$DISCORDIA_VOICE_PRESENCE_TEST_URL" > "$temporary/gateway-url"
cd "$repo"
node_modules/.bin/vitest run --config scripts/vitest.voice-presence.config.mts
