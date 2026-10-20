#!/usr/bin/env bash
# Exercise real authenticated search in a disposable project; never use development data.
set -Eeuo pipefail
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
infra="$(cd "$repo/../discordia-infra" && pwd)"
temporary="$(mktemp -d /tmp/discordia-search.XXXXXX)"
project="discordia-search-$$"
export COMPOSE_BAKE=false
export COMMUNICATIONS_MONGODB_KEYFILE_PATH="$temporary/communications.key"
export USERS_AUTH_PRIVATE_KEY_PATH="$temporary/keys/private.pem"
export USERS_AUTH_PUBLIC_KEY_PATH="$temporary/keys/public.pem"
compose=(docker compose --project-name "$project" --env-file "$infra/.env.test.example"
  -f "$infra/compose.test.yaml" -f "$repo/tests/integration/voice-stack.compose.yaml"
  -f "$repo/tests/integration/search-stack.compose.yaml")
cleanup() {
  local result=$?
  if (( result != 0 )); then
    # The probe logs stage/status labels, never response bodies, tokens, or credentials.
    test ! -f "$temporary/probe.log" || tail -n 20 "$temporary/probe.log" >&2
    echo 'Search runtime assertion failed; inspect the fixed stage above.' >&2
  fi
  "${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true
  rm -rf -- "$temporary"
  return "$result"
}
trap cleanup EXIT
bash "$infra/database-init/mongodb/prepare-keyfile.sh" generate "$temporary/communications.key"
bash "$infra/scripts/prepare-users-auth-keypair.sh" generate "$temporary/keys"
"${compose[@]}" up --detach --build --wait rabbitmq-test users servers communications communications-replica
"${compose[@]}" up --detach --build --wait --no-deps gateway
"${compose[@]}" run --rm --no-deps -T --entrypoint python \
  --volume "$repo/tests/integration:/search-support:ro" communications \
  /search-support/search_flow_probe.py > "$temporary/probe.log" 2>&1
cat "$temporary/probe.log"
echo 'Real Gateway, Users, Servers, MongoDB and both Communications processes: passed.'
