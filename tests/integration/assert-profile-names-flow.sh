#!/usr/bin/env bash
# Verify minimal profile names through real Gateway and voice participants.
set -Eeuo pipefail
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
infra="$(cd "${DISCORDIA_INFRA_ROOT:-$repo/../discordia-infra}" && pwd)"
temporary="$(mktemp -d /tmp/discordia-profile-names.XXXXXX)"
project="discordia-profile-names-$$"
export USERS_AUTH_PRIVATE_KEY_PATH="$temporary/keys/private.pem"
export USERS_AUTH_PUBLIC_KEY_PATH="$temporary/keys/public.pem"
export COMMUNICATIONS_MONGODB_KEYFILE_PATH="$temporary/communications.key"
export COMMUNICATIONS_TEST_SERVERS_BASE_URL=http://servers:8000
# Both Users containers must build this checkout under a project-owned image tag.
# The shared test tag could otherwise be overwritten by a sibling checkout build.
# Override only this test's wiring: use real Servers, without starting unrelated
# Notifications or the old channel-access fixture. No runtime config is changed.
cat > "$temporary/voice.yaml" <<EOF
services:
  users-db-test:
    ports: !reset []
  servers-db-test:
    ports: !reset []
  communications-db-test:
    ports: !reset []
  rabbitmq-test:
    ports: !reset []
  users-migrations:
    image: "$project-users"
    build:
      context: "$repo"
  users:
    image: "$project-users"
    build:
      context: "$repo"
    ports: !reset []
  gateway:
    ports: !reset []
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
EOF
compose=(docker compose --project-name "$project" --env-file "$infra/.env.test.example"
  -f "$infra/compose.test.yaml" -f "$temporary/voice.yaml")
cleanup() {
  local result=$?
  if (( result != 0 )); then
    # The probe emits fixed assertion labels, never credentials or negotiation data.
    test ! -f "$temporary/probe.log" || tail -n 20 "$temporary/probe.log" >&2
    echo 'Profile names runtime assertion failed; check the reported stage.' >&2
  fi
  "${compose[@]}" down --remove-orphans >/dev/null 2>&1 || true
  rm -rf -- "$temporary"
  return "$result"
}
trap cleanup EXIT
bash "$infra/scripts/prepare-users-auth-keypair.sh" generate "$temporary/keys"
bash "$infra/database-init/mongodb/prepare-keyfile.sh" generate "$temporary/communications.key"
"${compose[@]}" up --detach --build --wait users servers communications communications-replica
"${compose[@]}" up --detach --build --wait gateway
"${compose[@]}" run --rm --no-deps -T --entrypoint python \
  --volume "$repo/tests/integration/profile_names_flow_probe.py:/profile-names-probe.py:ro" \
  communications /profile-names-probe.py > "$temporary/probe.log" 2>&1
cat "$temporary/probe.log"
