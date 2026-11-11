#!/usr/bin/env bash
# Disposable Users/PostgreSQL/Gateway fixture. Never touches the local development stack.
set -Eeuo pipefail
infra=$(realpath "$(dirname "${BASH_SOURCE[0]}")/..")
users=$(realpath "${1:-$infra/../discordia-users}")
gateway=$(realpath "${2:-$infra/../discordia-gateway}")
temporary=$(mktemp -d /tmp/discordia-platform-status.XXXXXX)
project="discordia-platform-status-$$"
chmod 700 "$temporary"
export USERS_AUTH_PRIVATE_KEY_PATH="$temporary/private.pem"
export USERS_AUTH_PUBLIC_KEY_PATH="$temporary/public.pem"
export USERS_DATABASE_PORT=0 USERS_TEST_HOST_PORT=0 GATEWAY_TEST_HOST_PORT=0
export COMPOSE_BAKE=false
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$USERS_AUTH_PRIVATE_KEY_PATH" 2>/dev/null
openssl pkey -in "$USERS_AUTH_PRIVATE_KEY_PATH" -pubout -out "$USERS_AUTH_PUBLIC_KEY_PATH" 2>/dev/null
cp "$infra/.env.test.example" "$temporary/fixture.env"
python3 - "$temporary/override.json" "$users" "$gateway" "$project" <<'PY'
import json,sys
path,users,gateway,project=sys.argv[1:]
services={
    "users-migrations":{"image":project+"-users","build":{"context":users}},
    "users":{"image":project+"-users","build":{"context":users},"environment":{
        "SESSION_REVOCATION_PUBLISHER_ENABLED":"false",
        "AUTH_REFRESH_COOKIE_ALLOWED_ORIGINS":'["http://localhost:5173","http://127.0.0.1:5191"]',
    }},
    "gateway":{"image":project+"-gateway","build":{"context":gateway},"environment":{
        "DISCORDIA_CORS_ORIGINS":"http://localhost:5173,http://127.0.0.1:5191",
    }},
}
with open(path,"w") as file: json.dump({"services":services},file)
PY
compose=(docker compose --project-name "$project" --env-file "$temporary/fixture.env" -f "$infra/compose.test.yaml" -f "$temporary/override.json")
cleanup() {
  local result=$?
  "${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true
  rm -rf -- "$temporary"
  return "$result"
}
trap cleanup EXIT
"${compose[@]}" build users users-migrations gateway
"${compose[@]}" up --detach --wait users gateway
database_port=$("${compose[@]}" port users-db-test 5432 | awk -F: '{print $NF}')
gateway_port=$("${compose[@]}" port gateway 8000 | awk -F: '{print $NF}')
users_port=$("${compose[@]}" port users 8000 | awk -F: '{print $NF}')
cp "$temporary/fixture.env" "$temporary/host.env"
cat >> "$temporary/host.env" <<EOF
USERS_DATABASE_HOST=127.0.0.1
USERS_DATABASE_PORT=$database_port
USERS_AUTH_PRIVATE_KEY_PATH=$USERS_AUTH_PRIVATE_KEY_PATH
EOF
(
  cd "$users"
  RUN_POSTGRES_INTEGRATION_TESTS=1 SKIP_POSTGRES_SCHEMA_RESET=1 \
    TEST_DATABASE_ENV_FILE="$temporary/host.env" \
    uv run pytest tests/integration/test_platform_status_postgres.py -q
)
python3 "$infra/scripts/support/platform-status-probe.py" \
  "http://127.0.0.1:$gateway_port" "$project" "$temporary/fixture.env" "$infra/compose.test.yaml" "$temporary/override.json"
if [[ "${PLATFORM_STATUS_REVIEW:-0}" == 1 ]]; then
  python3 - "$temporary/review.json" "$gateway_port" "$users_port" "$project" "$temporary" "$infra" <<'PY'
import json,sys
path,gateway_port,users_port,project,temporary,infra=sys.argv[1:]
with open(path,"w") as file: json.dump(dict(gateway_port=gateway_port,users_port=users_port,project=project,temporary=temporary,infra=infra),file)
PY
  echo "Review metadata: $temporary/review.json"
  echo "Gateway: http://127.0.0.1:$gateway_port"
  echo "Disposable accounts: staff@example.com and member@example.com; password: Platform test password 91"
  read -r -p 'Press Enter to remove this disposable fixture. '
fi
