#!/usr/bin/env bash
set -Eeuo pipefail

env_file=$(realpath "${1:?usage: assert-password-recovery-flow.sh ENV_FILE COMPOSE_FILE}")
compose_file=$(realpath "${2:?usage: assert-password-recovery-flow.sh ENV_FILE COMPOSE_FILE}")

script_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
temporary_directory="$(mktemp -d /tmp/discordia-recovery-flow.XXXXXX)"
compose_project="discordia-recovery-flow-$$"

private_key_path="$temporary_directory/keys/private.pem"
public_key_path="$temporary_directory/keys/public.pem"
compose_env_file="$env_file"
compose_definition="$compose_file"
if [[ ! -S /var/run/docker.sock ]] && command -v wslpath >/dev/null 2>&1; then
  # Docker Desktop's Windows CLI needs UNC paths when WSL integration is offline.
  compose_env_file=$(wslpath -w "$env_file")
  compose_definition=$(wslpath -w "$compose_file")
  export USERS_AUTH_PRIVATE_KEY_PATH="$(wslpath -w "$private_key_path")"
  export USERS_AUTH_PUBLIC_KEY_PATH="$(wslpath -w "$public_key_path")"
else
  export USERS_AUTH_PRIVATE_KEY_PATH="$private_key_path"
  export USERS_AUTH_PUBLIC_KEY_PATH="$public_key_path"
fi

# The isolated stack uses one ephemeral cross-service key. It is never printed or
# written to the repository, and it is deliberately unrelated to the RSA auth key.
export RECOVERY_ENVELOPE_KEY_ID=recovery-test-v1
export RECOVERY_ENVELOPE_KEY
RECOVERY_ENVELOPE_KEY=$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')
export USERS_RECOVERY_ENABLED=true
export USERS_RECOVERY_PUBLISHER_ENABLED=true
export NOTIFICATIONS_RECOVERY_EMAIL_ENABLED=true

# Ask Docker for ephemeral published ports so the assertion can coexist with the
# normal local stack and other repository integration dependencies.
export USERS_DATABASE_PORT=0
export NOTIFICATIONS_DATABASE_PORT=0
export RABBITMQ_PORT=0
export SMTP_PORT=0
export MAILPIT_UI_PORT=0
export MAILPIT_ENABLE_CHAOS=true
export MAILPIT_CHAOS_TRIGGERS=
export USERS_TEST_HOST_PORT=0
export NOTIFICATIONS_TEST_HOST_PORT=0

compose=(docker compose --project-name "$compose_project" --env-file "$compose_env_file" -f "$compose_definition")

cleanup() {
  local status=$?
  if (( status != 0 )); then
    "${compose[@]}" logs --no-color --tail 120 users notifications rabbitmq-test mailpit-test >&2 || true
  fi
  "${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true
  rm -rf -- "$temporary_directory"
  return "$status"
}
trap cleanup EXIT

users_sql() {
  "${compose[@]}" exec -T users-db-test \
    psql --username "${USERS_DATABASE_ADMIN_USER:-discordia_users_test_admin}" \
    --dbname "${USERS_DATABASE_NAME:-discordia_users_test}" \
    --tuples-only --no-align --command "$1"
}

notifications_sql() {
  "${compose[@]}" exec -T notifications-db-test \
    psql --username "${NOTIFICATIONS_DATABASE_ADMIN_USER:-discordia_notifications_test_admin}" \
    --dbname "${NOTIFICATIONS_DATABASE_NAME:-discordia_notifications_test}" \
    --tuples-only --no-align --command "$1"
}

wait_for_value() {
  local description=$1
  local expected=$2
  shift 2
  local value
  for _ in $(seq 1 120); do
    value=$("$@" 2>/dev/null || true)
    if [[ "$value" == "$expected" ]]; then
      return 0
    fi
    sleep 0.25
  done
  echo "Timed out waiting for $description; expected '$expected', observed '$value'." >&2
  return 1
}

wait_for_positive() {
  local description=$1
  shift
  local value
  for _ in $(seq 1 120); do
    value=$("$@" 2>/dev/null || true)
    if [[ "$value" =~ ^[0-9]+$ ]] && (( value > 0 )); then
      return 0
    fi
    sleep 0.25
  done
  echo "Timed out waiting for $description; observed '$value'." >&2
  return 1
}

request_recovery() {
  local email=$1
  local status
  status=$(curl --silent --show-error --output "$temporary_directory/recovery-response.json" \
    --write-out '%{http_code}' --request POST "$users_url/api/v1/users/password-recovery-requests" \
    --header 'Content-Type: application/json' --data "{\"email\":\"$email\"}")
  test "$status" = '202'
  test "$(jq -er '.message' "$temporary_directory/recovery-response.json")" = \
    'If an account exists for that email, a password recovery email will be sent.'
}

mail_total() {
  curl --silent --show-error --fail --connect-timeout 1 --max-time 2 \
    "$mailpit_url/api/v1/messages" | jq -er '.total'
}

refresh_mailpit_url() {
  mailpit_url="http://$("${compose[@]}" port mailpit-test 8025)"
}

duplicate_job_state() {
  notifications_sql \
    "SELECT status || ':' || attempt_count || ':' || (protected_payload IS NULL) FROM recovery_email_jobs WHERE user_id = '00000000-0000-4000-8000-000000000101';"
}

smtp_transient_attempts() {
  notifications_sql \
    "SELECT count(*) FROM email_delivery_attempts a JOIN recovery_email_jobs j ON j.source_event_id = a.job_id WHERE j.user_id = '00000000-0000-4000-8000-000000000102' AND a.status = 'transient_failure';"
}

smtp_recovered_state() {
  notifications_sql \
    "SELECT status || ':' || (attempt_count > 1) || ':' || (protected_payload IS NULL) FROM recovery_email_jobs WHERE user_id = '00000000-0000-4000-8000-000000000102';"
}

broker_failed_attempts() {
  users_sql \
    "SELECT count(*) FROM identity_outbox WHERE user_id = '00000000-0000-4000-8000-000000000103' AND event_type = 'users.password_recovery_requested.v1' AND published_at IS NULL AND failed_at IS NULL AND attempt_count > 0;"
}

broker_recovered_state() {
  notifications_sql \
    "SELECT status || ':' || (protected_payload IS NULL) FROM recovery_email_jobs WHERE user_id = '00000000-0000-4000-8000-000000000103';"
}

bash "$script_directory/prepare-users-auth-keypair.sh" generate "$temporary_directory/keys"
"${compose[@]}" up --detach --build --wait users notifications

users_url="http://$("${compose[@]}" port users 8000)"
refresh_mailpit_url
wait_for_value 'an empty Mailpit mailbox' '0' mail_total

password_hash=$("${compose[@]}" run --rm --no-deps --entrypoint python users -c \
  'from argon2 import PasswordHasher; print(PasswordHasher().hash("not used by recovery"))')

"${compose[@]}" exec -T users-db-test \
  psql --username "${USERS_DATABASE_ADMIN_USER:-discordia_users_test_admin}" \
  --dbname "${USERS_DATABASE_NAME:-discordia_users_test}" \
  --set password_hash="$password_hash" <<'SQL' >/dev/null
INSERT INTO users (id, email, password_hash, status, is_staff, security_version)
VALUES
  ('00000000-0000-4000-8000-000000000101', 'duplicate@example.com', :'password_hash', 'active', false, 1),
  ('00000000-0000-4000-8000-000000000102', 'smtp-retry@example.com', :'password_hash', 'active', false, 1),
  ('00000000-0000-4000-8000-000000000103', 'broker-retry@example.com', :'password_hash', 'active', false, 1);
SQL

# Stop only the consumer after it has declared its durable topology. Users can
# then publish one real event that this assertion deliberately duplicates.
"${compose[@]}" stop notifications >/dev/null
request_recovery duplicate@example.com

queue_messages() {
  "${compose[@]}" exec -T rabbitmq-test rabbitmqctl -q list_queues name messages_ready |
    awk '$1 == "discordia.notifications.recovery-email.v1" {print $2}'
}
wait_for_value 'the protected recovery event in RabbitMQ' '1' queue_messages

"${compose[@]}" exec -T users python - <<'PY'
import asyncio
import os

import aio_pika


async def replace_one_message_with_two_exact_copies() -> None:
    connection = await aio_pika.connect_robust(
        host=os.environ["RABBITMQ_HOST"],
        port=int(os.environ["RABBITMQ_PORT"]),
        login=os.environ["RABBITMQ_USER"],
        password=os.environ["RABBITMQ_PASSWORD"],
        virtualhost=os.environ["RABBITMQ_VIRTUAL_HOST"],
    )
    async with connection:
        channel = await connection.channel(publisher_confirms=True, on_return_raises=True)
        queue = await channel.get_queue("discordia.notifications.recovery-email.v1", ensure=False)
        incoming = await queue.get(timeout=10, fail=True)
        exchange = await channel.get_exchange("discordia.events", ensure=False)
        for _ in range(2):
            duplicate = aio_pika.Message(
                body=incoming.body,
                content_type="application/json",
                delivery_mode=aio_pika.DeliveryMode.PERSISTENT,
            )
            await exchange.publish(
                duplicate,
                routing_key="users.password_recovery_requested.v1",
                mandatory=True,
                timeout=2,
            )
        await incoming.ack()


asyncio.run(replace_one_message_with_two_exact_copies())
PY

"${compose[@]}" up --detach --no-build --wait notifications
wait_for_value 'one email after duplicate broker delivery' '1' mail_total
wait_for_value 'one completed delivery attempt for duplicate work' 'sent:1:true' duplicate_job_state
curl --silent --show-error --fail "$mailpit_url/view/latest.txt" |
  grep --extended-regexp --quiet \
    'http://127\.0\.0\.1:18008/password-recovery#reset_id=[0-9a-f-]{36}&token=[A-Za-z0-9_-]{43}'

# PostgreSQL owns SMTP retry state. A structured transient SMTP rejection must
# retain protected work; removing the fault must let a later attempt complete
# and erase the protected token. Recreating Mailpit resets only its test mailbox.
export MAILPIT_CHAOS_TRIGGERS=Sender:451:100
"${compose[@]}" up --detach --no-build --force-recreate --wait mailpit-test >/dev/null
refresh_mailpit_url
wait_for_value 'an empty recreated Mailpit mailbox' '0' mail_total
request_recovery smtp-retry@example.com
wait_for_positive 'a persisted transient SMTP attempt' smtp_transient_attempts
export MAILPIT_CHAOS_TRIGGERS=
"${compose[@]}" up --detach --no-build --force-recreate --wait mailpit-test >/dev/null
refresh_mailpit_url
wait_for_value 'SMTP retry completion with terminal erasure' 'sent:true:true' smtp_recovered_state
wait_for_value 'the SMTP-retried email' '1' mail_total

# Broker loss is not request loss: Users returns the generic acceptance result,
# retains its outbox bytes, and publishes them when the same broker returns.
"${compose[@]}" stop rabbitmq-test >/dev/null
request_recovery broker-retry@example.com
wait_for_positive 'retained Users outbox work after broker failure' broker_failed_attempts
"${compose[@]}" up --detach --no-build --wait rabbitmq-test
wait_for_value 'delivery after RabbitMQ recovery' 'sent:true' broker_recovered_state
wait_for_value 'the broker-recovered email' '2' mail_total

echo 'Password recovery flow assertions passed.'
