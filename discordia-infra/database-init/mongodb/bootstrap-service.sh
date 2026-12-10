#!/bin/bash
set -Eeuo pipefail

required_variables=(
  MONGODB_HOST
  MONGODB_PORT
  MONGO_INITDB_DATABASE
  MONGO_INITDB_ROOT_USERNAME
  MONGO_INITDB_ROOT_PASSWORD
  APP_MONGODB_ROLE
  APP_MONGODB_USER
  APP_MONGODB_PASSWORD
  MIGRATION_MONGODB_USER
  MIGRATION_MONGODB_PASSWORD
  MONGODB_REPLICA_SET_NAME
  MONGODB_REPLICA_SET_MEMBER_HOST
  MONGODB_BOOTSTRAP_TIMEOUT_SECONDS
)

for variable in "${required_variables[@]}"; do
  if [[ -z "${!variable:-}" ]]; then
    echo "Required MongoDB bootstrap variable is missing: ${variable}" >&2
    exit 1
  fi
done

admin_mongosh() {
  timeout "${MONGODB_BOOTSTRAP_TIMEOUT_SECONDS}s" mongosh \
    --quiet \
    --host "$MONGODB_HOST" \
    --port "$MONGODB_PORT" \
    --username "$MONGO_INITDB_ROOT_USERNAME" \
    --password "$MONGO_INITDB_ROOT_PASSWORD" \
    --authenticationDatabase admin \
    "$@"
}

authenticate_service_user() {
  local username="$1"
  local password="$2"

  timeout 10s mongosh \
    --quiet \
    --host "$MONGODB_HOST" \
    --port "$MONGODB_PORT" \
    --username "$username" \
    --password "$password" \
    --authenticationDatabase "$MONGO_INITDB_DATABASE" \
    --eval 'quit(db.adminCommand({ping: 1}).ok ? 0 : 1)' >/dev/null
}

authenticate_existing_user() {
  local username="$1"
  local password="$2"
  local inspection_status

  if CHECK_MONGODB_USER="$username" admin_mongosh \
    --eval 'quit(db.getSiblingDB(process.env.MONGO_INITDB_DATABASE).getUser(process.env.CHECK_MONGODB_USER) === null ? 10 : 0)' \
    >/dev/null; then
    authenticate_service_user "$username" "$password"
    return
  else
    inspection_status=$?
  fi

  if [[ "$inspection_status" -ne 10 ]]; then
    echo "Unable to inspect an existing MongoDB service user." >&2
    exit "$inspection_status"
  fi
}

admin_mongosh --file /opt/discordia-bootstrap/20-init-replica-set.js
authenticate_existing_user "$APP_MONGODB_USER" "$APP_MONGODB_PASSWORD"
authenticate_existing_user "$MIGRATION_MONGODB_USER" "$MIGRATION_MONGODB_PASSWORD"

export MONGODB_EXISTING_USERS_AUTHENTICATED=true
admin_mongosh --file /opt/discordia-bootstrap/10-create-service-users.js

authenticate_service_user "$APP_MONGODB_USER" "$APP_MONGODB_PASSWORD"
authenticate_service_user "$MIGRATION_MONGODB_USER" "$MIGRATION_MONGODB_PASSWORD"
echo "MongoDB replica-set identity and scoped service users are valid."
