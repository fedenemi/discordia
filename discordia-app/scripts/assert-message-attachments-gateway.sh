#!/usr/bin/env bash
# Test App adapters against current local contracts with disposable backend data.
set -Eeuo pipefail
umask 077
app="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
infra="$app/../discordia-infra"
communications="$app/../discordia-communications"
temporary="$(mktemp -d /tmp/discordia-app-attachments.XXXXXX)"
export COMPOSE_PROJECT_NAME="discordia-app-attachments-${temporary##*.}"
COMPOSE_PROJECT_NAME=${COMPOSE_PROJECT_NAME,,}
export COMPOSE_BAKE=false
export COMMUNICATIONS_MONGODB_KEYFILE_PATH="$temporary/communications.key"
export USERS_AUTH_PRIVATE_KEY_PATH="$temporary/keys/private.pem"
export USERS_AUTH_PUBLIC_KEY_PATH="$temporary/keys/public.pem"
compose=(docker compose --project-name "$COMPOSE_PROJECT_NAME" --env-file "$infra/.env.test.example"
  -f "$infra/compose.test.yaml" -f "$communications/tests/integration/voice-stack.compose.yaml"
  -f "$communications/tests/integration/search-stack.compose.yaml"
  -f "$communications/tests/integration/attachments-stack.compose.yaml"
  -f "$app/scripts/attachment-stack.compose.yaml")
cleanup() {
  local result=$?
  if (( result != 0 )); then
    "${compose[@]}" logs --no-color >"$temporary/services.log" 2>&1 || true
    echo "App attachment acceptance failed; private logs: $temporary" >&2
  fi
  "${compose[@]}" down --volumes --remove-orphans >"$temporary/cleanup.log" 2>&1 || true
  if (( result == 0 )); then rm -rf -- "$temporary"; fi
  return "$result"
}
trap cleanup EXIT
bash "$infra/database-init/mongodb/prepare-keyfile.sh" generate "$temporary/communications.key" >/dev/null
bash "$infra/scripts/prepare-users-auth-keypair.sh" generate "$temporary/keys" >/dev/null
for service in users servers communications gateway cdn; do
  "${compose[@]}" build "$service" >>"$temporary/startup.log" 2>&1
done
"${compose[@]}" up --detach --no-build --wait users servers communications communications-replica >>"$temporary/startup.log" 2>&1
"${compose[@]}" up --detach --no-build --no-deps --wait gateway >>"$temporary/startup.log" 2>&1
export ATTACHMENTS_GATEWAY_BASE_URL="http://$("${compose[@]}" port gateway 8000)"
cd "$app/packages/shared"
../../node_modules/.bin/vitest run --config vitest.attachments-gateway.config.ts
