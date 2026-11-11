#!/usr/bin/env bash
# Validate Shared filter reads, writes and messaging against disposable providers.
set -Eeuo pipefail
umask 077
app="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
infra="$(cd "$app/../discordia-infra" && pwd)"
communications="$(cd "$app/../discordia-communications" && pwd)"
temporary="$(mktemp -d /tmp/discordia-app-filter.XXXXXX)"
project="discordia-app-filter-$$"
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
probe_pid=
cleanup() {
  local result=$?
  if [[ -n "$probe_pid" ]] && kill -0 "$probe_pid" 2>/dev/null; then
    kill "$probe_pid" 2>/dev/null || true
    wait "$probe_pid" 2>/dev/null || true
  fi
  "${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true
  rm -rf -- "$temporary"
  return "$result"
}
trap cleanup EXIT
bash "$infra/database-init/mongodb/prepare-keyfile.sh" generate "$temporary/mongodb.key"
bash "$infra/scripts/prepare-users-auth-keypair.sh" generate "$temporary/keys"
"${compose[@]}" up --detach --build --wait rabbitmq-test users servers communications communications-replica
"${compose[@]}" up --detach --build --wait --no-deps gateway
export DISCORDIA_FILTER_GATEWAY="http://$("${compose[@]}" port gateway 8000)"
export DISCORDIA_FILTER_STATE="$temporary/state"
mkdir "$DISCORDIA_FILTER_STATE"
cd "$app/packages/shared"
../../node_modules/.bin/vitest run --config vitest.forbidden-words-gateway.config.ts &
probe_pid=$!
for marker in stop-servers restart-servers; do
  for (( attempt=0; attempt<1200; attempt++ )); do
    test ! -f "$temporary/state/$marker" || break
    kill -0 "$probe_pid" 2>/dev/null || { wait "$probe_pid"; exit 1; }
    sleep 0.1
  done
  test -f "$temporary/state/$marker"
  if [[ "$marker" == stop-servers ]]; then
    "${compose[@]}" stop servers
  else
    "${compose[@]}" up --detach --no-build --no-deps --wait servers
  fi
  touch "$temporary/state/$marker-continue"
done
wait "$probe_pid"
