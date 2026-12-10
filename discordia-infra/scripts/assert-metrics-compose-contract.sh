#!/usr/bin/env bash
# Render disposable sentinels privately to verify owner-only secret mappings.
set -Eeuo pipefail
env_file=${1:?usage: assert-metrics-compose-contract.sh ENV_FILE COMPOSE_FILE [development|test]}
compose_file=${2:?usage: assert-metrics-compose-contract.sh ENV_FILE COMPOSE_FILE [development|test]}
mode=${3:-development}
config=$(DATADOG_SITE=us3.datadoghq.com DATADOG_API_KEY=metrics-test-intake \
  DATADOG_EMBED_BASE_URL=https://p.us3.datadoghq.com/sb/secure-embed/test \
  DATADOG_EMBED_CREDENTIAL=metrics-test-embed \
  docker compose --env-file "$env_file" -f "$compose_file" config --format json)
jq -e --arg mode "$mode" '
  .services as $services |
  (["users", "servers", "communications", "communications-replica"] | all(. as $name |
    $services[$name].environment.DATADOG_API_KEY ==
      (if $mode == "test" then "" else "metrics-test-intake" end) and
    $services[$name].environment.DATADOG_SITE ==
      (if $mode == "test" then "datadoghq.com" else "us3.datadoghq.com" end))) and
  ($services.users.environment.DATADOG_EMBED_CREDENTIAL ==
    (if $mode == "test" then "" else "metrics-test-embed" end)) and
  ($services.users.environment.DATADOG_EMBED_BASE_URL ==
    (if $mode == "test" then "" else "https://p.us3.datadoghq.com/sb/secure-embed/test" end)) and
  ([$services | to_entries[] | select(.key != "users") |
    (.value.environment // {} | has("DATADOG_EMBED_CREDENTIAL") or has("DATADOG_EMBED_BASE_URL"))] | any | not) and
  ([$services | to_entries[] | select(.key != "users" and .key != "servers" and
    .key != "communications" and .key != "communications-replica") |
    (.value.environment // {} | has("DATADOG_API_KEY"))] | any | not)
' <<<"$config" >/dev/null
