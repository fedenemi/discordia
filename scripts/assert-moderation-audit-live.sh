#!/usr/bin/env bash
# Reuse the isolated real-service harness for the DIS-70 audit event boundary.
set -Eeuo pipefail
scripts=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

required_credentials=(
  USERS_DATABASE_ADMIN_PASSWORD
  USERS_DATABASE_MIGRATION_PASSWORD
  USERS_DATABASE_PASSWORD
  SERVERS_DATABASE_ADMIN_PASSWORD
  SERVERS_DATABASE_MIGRATION_PASSWORD
  SERVERS_DATABASE_PASSWORD
  NOTIFICATIONS_DATABASE_ADMIN_PASSWORD
  NOTIFICATIONS_DATABASE_MIGRATION_PASSWORD
  NOTIFICATIONS_DATABASE_PASSWORD
  COMMUNICATIONS_MONGODB_ADMIN_PASSWORD
  COMMUNICATIONS_MONGODB_MIGRATION_PASSWORD
  COMMUNICATIONS_MONGODB_PASSWORD
  RABBITMQ_PASSWORD
  INTERNAL_SERVICE_CREDENTIAL
)
for credential_name in "${required_credentials[@]}"; do
  export "$credential_name=moderation-audit-${credential_name,,}-test-only"
done
export SETTINGS_LIVE_READY_ATTEMPTS=360

bash "$scripts/assert-settings-live.sh" \
  "${1:?usage: assert-moderation-audit-live.sh INFRA_DIRECTORY SERVERS_DIRECTORY}" \
  "${2:?usage: assert-moderation-audit-live.sh INFRA_DIRECTORY SERVERS_DIRECTORY}" \
  "$scripts/support/moderation-audit-live-probe.py"
