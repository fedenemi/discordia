#!/usr/bin/env bash
set -Eeuo pipefail

env_file=${1:?usage: assert-compose-contract.sh ENV_FILE COMPOSE_FILE}
compose_file=${2:?usage: assert-compose-contract.sh ENV_FILE COMPOSE_FILE}

if ! command -v jq >/dev/null 2>&1; then
  echo 'jq is required by assert-compose-contract.sh; install jq before running this check.' >&2
  exit 127
fi

config=$(docker compose --env-file "$env_file" -f "$compose_file" config --format json)

value() {
  jq -er "$1" <<<"$config"
}

test "$(value '.services.users.environment.AUTH_PRIVATE_KEY_PATH')" = \
  '/run/discordia/users-auth-private-key.pem'
test "$(value '.services.users.environment.INTERNAL_SERVICE_AUTH_HEADER')" = \
  "$(value '.services.communications.environment.INTERNAL_SERVICE_AUTH_HEADER')"
test "$(value '.services.users.environment.INTERNAL_SERVICE_CREDENTIAL')" = \
  "$(value '.services.communications.environment.INTERNAL_SERVICE_CREDENTIAL')"
test "$(value '.services.communications.environment.USERS_BASE_URL')" = 'http://users:8000'
test "$(value '.services.users.environment.AUTH_KEY_ID')" = 'discordia-local-1'
test "$(value '.services.users.environment.AUTH_ISSUER')" = 'discordia-users'
test "$(value '.services.users.environment.AUTH_AUDIENCE')" = 'discordia-api'
test "$(value '.services.users.environment.AUTH_ACCESS_TOKEN_TTL_SECONDS')" = '900'
test "$(value '.services.users.environment.AUTH_SESSION_TTL_SECONDS')" = '604800'
test "$(value '.services.users.environment.AUTH_CLOCK_SKEW_SECONDS')" = '30'
test "$(value '.services.users.environment.AUTH_PASSWORD_VERIFY_CONCURRENCY')" = '2'
test "$(value '.services.users.environment.AUTH_REFRESH_COOKIE_NAME')" = 'discordia_refresh'
test "$(value '.services.users.environment.AUTH_REFRESH_COOKIE_SECURE')" = 'false'
test "$(value '.services.users.environment.AUTH_REFRESH_COOKIE_ALLOWED_ORIGINS')" = '["http://127.0.0.1:18008","http://localhost:18008"]'
test "$(value '.services.users.environment.RECOVERY_ENABLED')" = 'false'
test "$(value '.services.users.environment.RECOVERY_ENVELOPE_KEY_ID')" = 'recovery-key-v1'
test "$(value '.services.users.environment.RECOVERY_ENVELOPE_KEY')" = ''
test "$(value '.services.users.environment.RECOVERY_PUBLISHER_ENABLED')" = 'false'
test "$(value '.services.users.environment.RECOVERY_PUBLISHER_BATCH_SIZE')" = '10'
test "$(value '.services.users.environment.RECOVERY_PUBLISHER_POLL_INTERVAL_SECONDS')" = '30'
test "$(value '.services.users.environment.SESSION_REVOCATION_PUBLISHER_ENABLED')" = 'true'
test "$(value '.services.users.environment.RABBITMQ_HOST')" = 'rabbitmq'
test "$(value '.services.users.environment.RABBITMQ_PORT')" = '5672'
test "$(value '.services.users.environment.RABBITMQ_VIRTUAL_HOST')" = '/'
test "$(value '.services.users.environment.RABBITMQ_EVENTS_EXCHANGE')" = 'discordia.events'
test "$(value '.services.users.environment.RABBITMQ_CONNECTION_TIMEOUT_SECONDS')" = '2'
test "$(value '.services.users.environment.RABBITMQ_PUBLISH_TIMEOUT_SECONDS')" = '2'
test "$(value '.services.users.secrets[0].source')" = 'users_auth_private_key'
test "$(value '.services.users.user')" = 'root'
test "$(value '.services.users.entrypoint | join(" ")')" = \
  '/bin/sh /opt/discordia/run-users-with-private-key.sh'
test "$(value '.services.users.command | join(" ")')" = \
  'uvicorn app.main:app --host 0.0.0.0 --port 8000'
test "$(value '.services.users.volumes[] | select(.target == "/opt/discordia/run-users-with-private-key.sh") | .read_only')" = 'true'

test "$(value '.services.gateway.healthcheck.test | join(" ")')" = 'CMD kong health'
test "$(value '.services.gateway.secrets[0].source')" = 'users_auth_public_key'

test "$(value '.services.servers.environment.INTERNAL_SERVICE_AUTH_HEADER')" = \
  'X-Service-Authorization'
test "$(value '.services.servers.environment.INTERNAL_SERVICE_CREDENTIAL')" = \
  'replace-with-a-runtime-only-internal-credential'
test "$(value '.services.servers.environment.RABBITMQ_HOST')" = 'rabbitmq'
test "$(value '.services.servers.environment.RABBITMQ_EVENTS_EXCHANGE')" = 'discordia.events'
test "$(value '.services.servers.depends_on.rabbitmq.condition')" = 'service_healthy'
test "$(value '.services.servers.depends_on.communications.condition')" = 'service_healthy'
test "$(value '.services.servers.depends_on.notifications.condition')" = 'service_healthy'

test "$(value '.services.communications.environment.SERVERS_BASE_URL')" = \
  'http://servers:8000'
test "$(value '.services.communications.environment.SERVERS_CHANNEL_ACCESS_PATH')" = \
  '/internal/v1/channel-access-decisions'
test "$(value '.services.communications.environment.SERVERS_SERVICE_AUTH_HEADER')" = \
  'X-Service-Authorization'
test "$(value '.services.communications.environment.SERVERS_SERVICE_CREDENTIAL')" = \
  'replace-with-a-runtime-only-internal-credential'
test "$(value '.services.communications.environment.INTERNAL_SERVICE_AUTH_HEADER')" = \
  'X-Service-Authorization'
test "$(value '.services.communications.environment.INTERNAL_SERVICE_CREDENTIAL')" = \
  'replace-with-a-runtime-only-internal-credential'
test "$(value '.services.communications.environment.SERVERS_TIMEOUT_SECONDS')" = '2'
test "$(value '.services.communications.environment.RABBITMQ_HOST')" = 'rabbitmq'
test "$(value '.services.communications.environment.RABBITMQ_EVENTS_EXCHANGE')" = \
  'discordia.events'
test "$(value '.services.communications.environment.RABBITMQ_FANOUT_EXCHANGE')" = \
  'discordia.realtime'
test "$(value '.services.communications.environment.RABBITMQ_FANOUT_PUBLISH_TIMEOUT_SECONDS')" = \
  '2'
test "$(value '.services.communications.environment.RABBITMQ_REVOCATION_QUEUE_NAME')" = \
  'discordia.communications.revocations.primary'
test "$(value '.services.communications.depends_on["communications-migrations"].condition')" = \
  'service_completed_successfully'
test "$(value '.services.communications.depends_on.rabbitmq.condition')" = 'service_healthy'
test "$(value '.services["communications-replica"].environment.RABBITMQ_FANOUT_EXCHANGE')" = \
  'discordia.realtime'
test "$(value '.services["communications-replica"].environment.INTERNAL_SERVICE_AUTH_HEADER')" = \
  'X-Service-Authorization'
test "$(value '.services["communications-replica"].environment.INTERNAL_SERVICE_CREDENTIAL')" = \
  'replace-with-a-runtime-only-internal-credential'
test "$(value '.services["communications-replica"].environment.RABBITMQ_REVOCATION_QUEUE_NAME')" = \
  'discordia.communications.revocations.replica'
test "$(value '.services.communications.environment.RABBITMQ_REVOCATION_QUEUE_NAME')" != \
  "$(value '.services["communications-replica"].environment.RABBITMQ_REVOCATION_QUEUE_NAME')"
test "$(value '.services["communications-replica"].ports == null')" = 'true'

test "$(value '.services.notifications.environment.SERVER_ADDRESS')" = '0.0.0.0'
test "$(value '.services.notifications.environment.SERVER_PORT')" = '8080'
test "$(value '.services.notifications.environment.DATABASE_HOST')" = 'notifications-db'
test "$(value '.services.notifications.environment.DATABASE_PORT')" = '5432'
test "$(value '.services.notifications.environment.DATABASE_NAME')" = 'discordia_notifications'
test "$(value '.services.notifications.environment.DATABASE_USER')" = 'discordia_notifications_app'
test "$(value '.services.notifications.environment.RABBITMQ_HOST')" = 'rabbitmq'
test "$(value '.services.notifications.environment.RABBITMQ_PORT')" = '5672'
test "$(value '.services.notifications.environment.SMTP_HOST')" = 'mailpit'
test "$(value '.services.notifications.environment.SMTP_PORT')" = '1025'
test "$(value '.services.notifications.environment.DATABASE_CONNECT_TIMEOUT_SECONDS')" = '2'
test "$(value '.services.notifications.environment.DATABASE_SOCKET_TIMEOUT_SECONDS')" = '2'
test "$(value '.services.notifications.environment.DATABASE_POOL_CONNECTION_TIMEOUT_MS')" = '2000'
test "$(value '.services.notifications.environment.DATABASE_POOL_VALIDATION_TIMEOUT_MS')" = '1000'
test "$(value '.services.notifications.environment.DATABASE_POOL_MAX_SIZE')" = '10'
test "$(value '.services.notifications.environment.RABBITMQ_CONNECTION_TIMEOUT_SECONDS')" = '2'
test "$(value '.services.notifications.environment.RABBITMQ_HANDSHAKE_TIMEOUT_SECONDS')" = '2'
test "$(value '.services.notifications.environment.SMTP_CONNECTION_TIMEOUT_MS')" = '2000'
test "$(value '.services.notifications.environment.SMTP_READ_TIMEOUT_MS')" = '2000'
test "$(value '.services.notifications.environment.SMTP_WRITE_TIMEOUT_MS')" = '2000'
test "$(value '.services.notifications.environment.RECOVERY_EMAIL_ENABLED')" = 'false'
test "$(value '.services.notifications.environment.RECOVERY_EMAIL_FROM')" = 'no-reply@discordia.local'
test "$(value '.services.notifications.environment.RECOVERY_EMAIL_LINK_BASE_URL')" = \
  'http://127.0.0.1:18008/password-recovery'
test "$(value '.services.notifications.environment.RECOVERY_ENVELOPE_KEY_ID')" = 'recovery-key-v1'
test "$(value '.services.notifications.environment.RECOVERY_ENVELOPE_KEY')" = ''
test "$(value '.services.notifications.environment.RECOVERY_EMAIL_LEASE_SECONDS')" = '30'
test "$(value '.services.notifications.environment.HEALTH_READINESS_TIMEOUT_SECONDS')" = '2'
test "$(value '.services.notifications.environment.SERVERS_BASE_URL')" = 'http://servers:8000'
test "$(value '.services.notifications.environment.SERVERS_CHANNEL_ACCESS_PATH')" = \
  '/internal/v1/channel-access-decisions'
test "$(value '.services.notifications.environment.CHANNEL_READ_SERVICE_AUTH_HEADER')" = \
  'X-Service-Authorization'
test "$(value '.services.notifications.environment.CHANNEL_READ_SERVICE_CREDENTIAL')" = \
  'replace-with-a-runtime-only-internal-credential'
test "$(value '.services.notifications.environment.CHANNEL_READ_ENABLED')" = 'false'
test "$(value '.services.notifications.environment.CHANNEL_UNREAD_ENABLED')" = 'false'

test "$(value '.services["notifications-migrations"].environment.DATABASE_HOST')" = 'notifications-db'
test "$(value '.services["notifications-migrations"].environment.DATABASE_PORT')" = '5432'
test "$(value '.services["notifications-migrations"].environment.DATABASE_NAME')" = 'discordia_notifications'
test "$(value '.services["notifications-migrations"].environment.DATABASE_MIGRATION_USER')" = 'discordia_notifications_migration'
test "$(value '.services["notifications-migrations"].environment.DATABASE_RUNTIME_ROLE')" = 'discordia_notifications_app'
test "$(value '.services["notifications-migrations"].environment.DATABASE_CONNECT_TIMEOUT_SECONDS')" = '2'
test "$(value '.services["notifications-migrations"].environment.DATABASE_SOCKET_TIMEOUT_SECONDS')" = '2'
test "$(value '.services["notifications-migrations"].environment.DATABASE_POOL_CONNECTION_TIMEOUT_MS')" = '2000'
test "$(value '.services["notifications-migrations"].environment.DATABASE_POOL_VALIDATION_TIMEOUT_MS')" = '1000'
test "$(value '.services["notifications-migrations"].environment.DATABASE_POOL_MAX_SIZE')" = '10'
test "$(value '.services["notifications-migrations"].command[0]')" = '--spring.profiles.active=migration'

test "$(value '.services["notifications-db-bootstrap"].environment.POSTGRES_CONNECT_TIMEOUT_SECONDS')" = '5'
test "$(value '.services["notifications-db-bootstrap"].environment.POSTGRES_STATEMENT_TIMEOUT_MS')" = '5000'
test "$(value '.services["notifications-db-bootstrap"].environment.POSTGRES_LOCK_TIMEOUT_MS')" = '2000'

test "$(value '.services.notifications.depends_on["notifications-migrations"].condition')" = 'service_completed_successfully'
test "$(value '.services.notifications.depends_on.rabbitmq.condition')" = 'service_healthy'
test "$(value '.services.notifications.depends_on.mailpit.condition')" = 'service_healthy'
test "$(value '.services["notifications-migrations"].depends_on["notifications-db-bootstrap"].condition')" = 'service_completed_successfully'
test "$(value '.services["notifications-db-bootstrap"].depends_on["notifications-db"].condition')" = 'service_healthy'
test "$(value '.services.notifications.ports[0].host_ip')" = '127.0.0.1'
test "$(value '.services.notifications.ports[0].published')" = '18005'
test "$(value '.services.notifications.ports[0].target')" = '8080'

# Each owning runtime receives its credentials; migration jobs and other services do not.
attachment_config=$(COMMUNICATIONS_CLOUDINARY_CLOUD_NAME=attachment-test-cloud \
  COMMUNICATIONS_CLOUDINARY_API_KEY=attachment-test-key \
  COMMUNICATIONS_CLOUDINARY_API_SECRET=attachment-test-secret \
  docker compose --env-file "$env_file" -f "$compose_file" config --format json)
for variable in CLOUDINARY_CLOUD_NAME CLOUDINARY_API_KEY CLOUDINARY_API_SECRET; do
  test "$(jq -r --arg variable "$variable" '.services.users.environment[$variable]' <<<"$config")" = ''
  test "$(jq -r --arg variable "$variable" '.services.servers.environment[$variable]' <<<"$config")" = ''
  case "$variable" in
    CLOUDINARY_CLOUD_NAME) expected=attachment-test-cloud ;;
    CLOUDINARY_API_KEY) expected=attachment-test-key ;;
    CLOUDINARY_API_SECRET) expected=attachment-test-secret ;;
  esac
  for service in communications communications-replica; do
    test "$(jq -r --arg service "$service" --arg variable "$variable" \
      '.services[$service].environment[$variable]' <<<"$attachment_config")" = "$expected"
  done
  jq -e --arg variable "$variable" \
    '[.services | to_entries[] | select(.key != "users" and .key != "servers" and .key != "communications" and .key != "communications-replica") | .value.environment // {} | has($variable)] | any | not' \
    <<<"$attachment_config" >/dev/null
done

echo 'Compose contract assertions passed.'
