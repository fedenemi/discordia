#!/usr/bin/env bash
# Build an isolated Users/Gateway/two-instance Communications stack for App clients.
set -Eeuo pipefail
umask 077
app_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
infra=$(cd "${DISCORDIA_INFRA_ROOT:-$app_root/../discordia-infra}" && pwd)
temporary=$(mktemp -d /tmp/discordia-app-presence.XXXXXX)
project="discordia-app-presence-${temporary##*.}"
project=${project,,}
export COMPOSE_PROJECT_NAME="$project" COMPOSE_BAKE=false
export USERS_AUTH_PRIVATE_KEY_PATH="$temporary/keys/private.pem"
export USERS_AUTH_PUBLIC_KEY_PATH="$temporary/keys/public.pem"
export COMMUNICATIONS_MONGODB_KEYFILE_PATH="$temporary/communications.key"
compose=(docker compose --project-name "$project" --env-file "$infra/.env.test.example"
  -f "$infra/compose.test.yaml" -f "$app_root/scripts/support/presence-stack.compose.yaml")
stage=prepare
cleanup() {
  local result=$?
  trap - EXIT
  if (( result != 0 )); then
    "${compose[@]}" logs --no-color >"$temporary/services.log" 2>&1 || true
    echo "App presence verification failed during $stage; private diagnostics: $temporary" >&2
  fi
  "${compose[@]}" down --volumes --remove-orphans >"$temporary/cleanup.log" 2>&1 || true
  if (( result == 0 )); then rm -rf -- "$temporary"; fi
  return "$result"
}
trap cleanup EXIT
bash "$infra/scripts/prepare-users-auth-keypair.sh" generate "$temporary/keys" >/dev/null
bash "$infra/database-init/mongodb/prepare-keyfile.sh" generate "$temporary/communications.key" >/dev/null
stage=build
for service in users communications gateway; do
  "${compose[@]}" build "$service" >>"$temporary/startup.log" 2>&1
done
stage=startup
"${compose[@]}" up --detach --no-build --wait users communications >>"$temporary/startup.log" 2>&1
"${compose[@]}" up --detach --no-build --wait communications-replica >>"$temporary/startup.log" 2>&1
"${compose[@]}" up --detach --no-build --wait gateway >>"$temporary/startup.log" 2>&1
gateway=$("${compose[@]}" port gateway 8000)
[[ "$gateway" == 127.0.0.1:* ]]
stage=compile
node "$app_root/node_modules/typescript/bin/tsc" "$app_root/scripts/support/presence-gateway-probe.ts" \
  --module commonjs --moduleResolution node10 --ignoreDeprecations 6.0 --target es2022 \
  --types node --skipLibCheck --esModuleInterop --outDir "$temporary/compiled" >"$temporary/compile.log" 2>&1
stage=probe
node "$temporary/compiled/scripts/support/presence-gateway-probe.js" "http://$gateway"
