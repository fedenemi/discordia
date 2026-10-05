#!/usr/bin/env bash
# Inspect rendered configuration without printing credentials. This check complements
# the development-specific assert-compose-contract.sh; it does not launch a stack.
set -Eeuo pipefail

env_file=${1:?usage: assert-live-unread-compose-contract.sh ENV_FILE COMPOSE_FILE}
compose_file=${2:?usage: assert-live-unread-compose-contract.sh ENV_FILE COMPOSE_FILE}
command -v jq >/dev/null || exit 127

for gate in false true; do
  config=$(NOTIFICATIONS_UNREAD_LIVE_ENABLED="$gate" docker compose \
    --env-file "$env_file" -f "$compose_file" config --format json)
  jq -e --arg gate "$gate" '
    .services as $s |
    ($s.notifications.environment.UNREAD_LIVE_ENABLED == $gate) and
    ([$s | to_entries[] | select(.key != "notifications") |
       (.value.environment // {} | has("UNREAD_LIVE_ENABLED"))] | any | not) and
    ([$s | to_entries[] | select(.key | test("^rabbitmq(-test)?$"))] | length == 1) and
    ($s.communications.environment.RABBITMQ_REVOCATION_QUEUE_NAME !=
      $s["communications-replica"].environment.RABBITMQ_REVOCATION_QUEUE_NAME) and
    ($s.communications.environment.RABBITMQ_REVOCATION_QUEUE_NAME | length > 0) and
    ($s["communications-replica"].environment.RABBITMQ_REVOCATION_QUEUE_NAME | length > 0) and
    ([$s | to_entries[] | select(.key | test("migrations")) |
       (.value.environment // {} | keys[] | select(
         . == "UNREAD_LIVE_ENABLED" or . == "CHANNEL_READ_ENABLED" or
         . == "CHANNEL_UNREAD_ENABLED"))] | length == 0) and
    ([$s.communications, $s["communications-replica"]] | all(
       (.depends_on // {} | has("servers") | not))) and
    ($s.notifications.environment.CHANNEL_READ_ENABLED == "false") and
    ($s.notifications.environment.CHANNEL_UNREAD_ENABLED == "false") and
    ($s.notifications.environment.CHANNEL_UNREAD_DEADLINE_SECONDS == "4") and
    ($s.notifications.environment.SERVERS_BASE_URL == "http://servers:8000") and
    ($s.notifications.environment.COMMUNICATIONS_BASE_URL == "http://communications:8000") and
    ($s.notifications.environment.SERVERS_CHANNEL_ACCESS_PATH ==
      "/internal/v1/channel-access-decisions") and
    ($s.notifications.environment.COMMUNICATIONS_COMMITTED_SEQUENCE_PATH ==
      "/internal/v1/channel-sequence-validations") and
    ($s.notifications.environment.CHANNEL_READ_CONNECT_TIMEOUT_SECONDS == "2") and
    ($s.notifications.environment.CHANNEL_READ_RESPONSE_TIMEOUT_SECONDS == "2") and
    ($s.notifications.environment.CHANNEL_READ_MAX_RESPONSE_BYTES == "16384") and
    ($s.notifications.environment.CHANNEL_READ_SERVICE_AUTH_HEADER ==
      $s.servers.environment.INTERNAL_SERVICE_AUTH_HEADER) and
    ($s.notifications.environment.CHANNEL_READ_SERVICE_CREDENTIAL ==
      $s.servers.environment.INTERNAL_SERVICE_CREDENTIAL) and
    ($s.notifications.environment.CHANNEL_READ_SERVICE_CREDENTIAL ==
      $s.communications.environment.INTERNAL_SERVICE_CREDENTIAL) and
    ($s.notifications.environment.CHANNEL_READ_SERVICE_CREDENTIAL | length > 0)
  ' <<<"$config" >/dev/null || {
    printf 'live-unread-compose: gate=%s code=mapping_contract\n' "$gate" >&2
    exit 1
  }
done

# With the host setting absent, both examples must preserve the opt-in default.
config=$(env -u NOTIFICATIONS_UNREAD_LIVE_ENABLED docker compose \
  --env-file "$env_file" -f "$compose_file" config --format json)
jq -e '.services.notifications.environment.UNREAD_LIVE_ENABLED == "false"' \
  <<<"$config" >/dev/null

# Rendering explicit host overrides proves the mappings, not only their defaults.
# These values are disposable configuration sentinels, never runtime credentials.
config=$(NOTIFICATIONS_CHANNEL_READ_ENABLED=true NOTIFICATIONS_CHANNEL_UNREAD_ENABLED=true \
  NOTIFICATIONS_CHANNEL_UNREAD_DEADLINE_SECONDS=3 \
  NOTIFICATIONS_SERVERS_BASE_URL=http://servers:8000 \
  NOTIFICATIONS_COMMUNICATIONS_BASE_URL=http://communications:8000 \
  NOTIFICATIONS_CHANNEL_READ_CONNECT_TIMEOUT_SECONDS=1 \
  NOTIFICATIONS_CHANNEL_READ_RESPONSE_TIMEOUT_SECONDS=1 \
  NOTIFICATIONS_CHANNEL_READ_MAX_RESPONSE_BYTES=8192 \
  INTERNAL_SERVICE_AUTH_HEADER=X-Assertion-Service-Authorization \
  INTERNAL_SERVICE_CREDENTIAL=disposable-config-sentinel \
  docker compose --env-file "$env_file" -f "$compose_file" config --format json)
jq -e '
  .services as $s | $s.notifications.environment as $n |
  $n.CHANNEL_READ_ENABLED == "true" and $n.CHANNEL_UNREAD_ENABLED == "true" and
  $n.CHANNEL_UNREAD_DEADLINE_SECONDS == "3" and
  $n.SERVERS_BASE_URL == "http://servers:8000" and
  $n.COMMUNICATIONS_BASE_URL == "http://communications:8000" and
  $n.CHANNEL_READ_CONNECT_TIMEOUT_SECONDS == "1" and
  $n.CHANNEL_READ_RESPONSE_TIMEOUT_SECONDS == "1" and
  $n.CHANNEL_READ_MAX_RESPONSE_BYTES == "8192" and
  $n.CHANNEL_READ_SERVICE_AUTH_HEADER == "X-Assertion-Service-Authorization" and
  $n.CHANNEL_READ_SERVICE_CREDENTIAL == "disposable-config-sentinel" and
  $n.CHANNEL_READ_SERVICE_CREDENTIAL == $s.servers.environment.INTERNAL_SERVICE_CREDENTIAL and
  $n.CHANNEL_READ_SERVICE_CREDENTIAL == $s.communications.environment.INTERNAL_SERVICE_CREDENTIAL
' <<<"$config" >/dev/null
printf '%s\n' 'live-unread-compose: status=passed'
