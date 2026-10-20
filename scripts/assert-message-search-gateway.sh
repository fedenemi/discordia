#!/usr/bin/env bash
# Validate the actual Shared reader against a disposable two-instance provider.
set -Eeuo pipefail
umask 077
app="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
infra="$(cd "$app/../discordia-infra" && pwd)"
communications="$(cd "$app/../discordia-communications" && pwd)"
temporary="$(mktemp -d /tmp/discordia-app-search.XXXXXX)"
project="discordia-app-search-$$"
export COMPOSE_BAKE=false
export COMMUNICATIONS_MONGODB_KEYFILE_PATH="$temporary/mongodb.key"
export USERS_AUTH_PRIVATE_KEY_PATH="$temporary/keys/private.pem"
export USERS_AUTH_PUBLIC_KEY_PATH="$temporary/keys/public.pem"
cat > "$temporary/client.compose.yaml" <<'YAML'
services:
  gateway:
    ports: !override
      - "127.0.0.1::8000"
YAML
compose=(docker compose --project-name "$project" --env-file "$infra/.env.test.example"
  -f "$infra/compose.test.yaml" -f "$communications/tests/integration/voice-stack.compose.yaml"
  -f "$communications/tests/integration/search-stack.compose.yaml" -f "$temporary/client.compose.yaml")
cleanup() {
  local result=$?
  "${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true
  rm -rf -- "$temporary"
  return "$result"
}
trap cleanup EXIT
bash "$infra/database-init/mongodb/prepare-keyfile.sh" generate "$temporary/mongodb.key"
bash "$infra/scripts/prepare-users-auth-keypair.sh" generate "$temporary/keys"
"${compose[@]}" up --detach --build --wait rabbitmq-test users servers communications communications-replica
"${compose[@]}" up --detach --build --wait --no-deps gateway
"${compose[@]}" run --rm --no-deps -T --entrypoint python \
  --volume "$communications/tests/integration:/search-support:ro" \
  --volume "$app/scripts/message-search-fixtures.py:/client-fixtures.py:ro" \
  communications /client-fixtures.py > "$temporary/fixtures.json"
export DISCORDIA_SEARCH_FIXTURE="$temporary/fixtures.json"
export DISCORDIA_SEARCH_GATEWAY="http://$("${compose[@]}" port gateway 8000)"
cd "$app/packages/shared"
../../node_modules/.bin/vitest run --config vitest.search-gateway.config.ts
if [[ ${DISCORDIA_SEARCH_KEEP_RUNTIME:-0} == 1 ]]; then
  echo "Disposable search runtime ready. Fixture path: $DISCORDIA_SEARCH_FIXTURE"
  echo "Gateway: $DISCORDIA_SEARCH_GATEWAY"
  echo 'Stop this process to remove only its disposable project.'
  while true; do sleep 30; done
fi
