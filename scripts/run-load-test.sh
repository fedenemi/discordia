#!/usr/bin/env bash
# Run the k6 load scenario in tests/load against one disposable Compose project:
# real Kong, Users, Servers, Notifications and two Communications processes.
# k6 runs in its official container on the project network and reaches the
# system only through Gateway. Results are written to RESULTS_DIRECTORY; the
# project, its volumes and its temporary keys are removed on exit.
#
# Tuning is read from LOAD_* variables; docs/load-testing.md lists them.
set -Eeuo pipefail

usage='usage: run-load-test.sh ENV_FILE COMPOSE_FILE RESULTS_DIRECTORY'
env_file=$(realpath "${1:?$usage}")
compose_file=$(realpath "${2:?$usage}")
results_directory=$(realpath -m "${3:?$usage}")
script_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
infra_directory="$(dirname "$script_directory")"
temporary_directory="$(mktemp -d /tmp/discordia-load.XXXXXX)"
compose_project="discordia-load-$$"
k6_container="$compose_project-k6"
k6_image="${LOAD_K6_IMAGE:-grafana/k6:2.4.0}"
pairs="${LOAD_PAIRS:-4}"
source_ips="${LOAD_SOURCE_IPS:-250}"
sampler_pids=()
stage=setup

export LOAD_PAIRS="$pairs" LOAD_SOURCE_IPS="$source_ips"
export USERS_AUTH_PRIVATE_KEY_PATH="$temporary_directory/keys/private.pem"
export USERS_AUTH_PUBLIC_KEY_PATH="$temporary_directory/keys/public.pem"
export COMMUNICATIONS_MONGODB_KEYFILE_PATH="$temporary_directory/communications.key"
# Communications must ask the real Servers service, not the channel-access stub.
export COMMUNICATIONS_TEST_SERVERS_BASE_URL=http://servers:8000
# Nothing on the host needs these services, so Docker picks free host ports and
# the run cannot collide with another Compose project on the same machine.
export USERS_DATABASE_PORT=0 SERVERS_DATABASE_PORT=0 NOTIFICATIONS_DATABASE_PORT=0
export COMMUNICATIONS_MONGODB_PORT=0 RABBITMQ_PORT=0 SMTP_PORT=0 MAILPIT_UI_PORT=0
export USERS_TEST_HOST_PORT=0 NOTIFICATIONS_TEST_HOST_PORT=0 GATEWAY_TEST_HOST_PORT=0
compose=(docker compose --project-name "$compose_project" --env-file "$env_file"
  -f "$compose_file" -f "$infra_directory/tests/load/compose.load.yaml")

cleanup() {
  local status=$?
  for pid in "${sampler_pids[@]}"; do
    kill "$pid" 2>/dev/null || true
  done
  if (( status != 0 )); then
    echo "Load test failed during: $stage (exit $status)" >&2
    "${compose[@]}" logs --no-color --tail 40 \
      gateway users servers communications communications-replica >&2 || true
  fi
  docker rm --force "$k6_container" >/dev/null 2>&1 || true
  "${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true
  rm -rf -- "$temporary_directory"
  return "$status"
}
trap cleanup EXIT

# One address per virtual user, taken from the top of the project subnet, where
# Docker's own bottom-up allocation for this short-lived network does not reach.
write_source_addresses() {
  local subnet
  subnet=$(docker network inspect --format '{{(index .IPAM.Config 0).Subnet}}' \
    "${compose_project}_default")
  python3 - "$subnet" "$source_ips" "$temporary_directory/source-addresses" <<'PY'
import ipaddress
import sys

network = ipaddress.ip_network(sys.argv[1])
count = int(sys.argv[2])
if network.num_addresses - count < 512:
    raise SystemExit(f"{network} is too small for {count} virtual-user addresses")
last = int(network.broadcast_address) - 1
addresses = [ipaddress.ip_address(last - offset) for offset in range(count)][::-1]
with open(sys.argv[3], "w", encoding="ascii") as output:
    output.writelines(f"{address}/{network.prefixlen}\n" for address in addresses)
print(f"{addresses[0]}-{addresses[-1]}")
PY
}

write_run_information() {
  local revisions='{}' repository revision
  for repository in infra users servers communications notifications gateway; do
    revision=$(git -C "$infra_directory/../discordia-$repository" rev-parse HEAD 2>/dev/null || echo unknown)
    revisions=$(jq -c --arg name "$repository" --arg value "$revision" '. + {($name): $value}' <<<"$revisions")
  done
  jq -n \
    --arg started_at "$(date -u +%FT%TZ)" \
    --arg cpu "$(grep -m1 'model name' /proc/cpuinfo | cut -d: -f2- | xargs)" \
    --arg k6_image "$(docker image inspect --format '{{.Id}}' "$k6_image")" \
    --argjson docker "$(docker info --format '{{json .}}' |
      jq '{cpus: .NCPU, memory_bytes: .MemTotal, version: .ServerVersion, os: .OperatingSystem}')" \
    --argjson images "$("${compose[@]}" images --format json |
      jq '[.[] | {container: .ContainerName, image: (.Repository + ":" + .Tag), id: .ID}]')" \
    --argjson revisions "$revisions" \
    --argjson settings "$(jq -n 'env | with_entries(select((.key | startswith("LOAD_")) and (.key | contains("PASSWORD") | not)))')" \
    '{started_at: $started_at, host_cpu: $cpu, docker: $docker, k6_image: $k6_image,
      images: $images, source_revisions: $revisions, settings: $settings}' \
    > "$results_directory/run-info.json"
}

sample_container_stats() {
  local containers
  mapfile -t containers < <("${compose[@]}" ps --quiet)
  while :; do
    docker stats --no-stream --format '{{json .}}' "${containers[@]}" |
      jq -c --arg at "$(date -u +%FT%TZ)" '{at: $at, name: .Name, cpu: .CPUPerc, memory: .MemUsage}' \
      >> "$results_directory/container-stats.jsonl" || true
    sleep "${LOAD_STATS_INTERVAL_SECONDS:-5}"
  done
}

# A channel routing key with two bindings has subscribers on both Communications
# processes; with one binding both sockets of that pair share a process.
read_topology() {
  "${compose[@]}" exec -T rabbitmq-test rabbitmqctl -q list_bindings source_name routing_key |
    awk '$1 == "discordia.realtime.test" && $2 ~ /^channel\./ { bindings[$2]++ }
      END {
        for (key in bindings) { if (bindings[key] == 2) cross++; else same++ }
        printf "{\"cross_instance_pairs\": %d, \"same_instance_pairs\": %d}\n", cross, same
      }'
}

# Stop sampling once every pair is subscribed, so rabbitmqctl does not run
# beside the measured stages.
watch_topology() {
  local snapshot
  while :; do
    snapshot=$(read_topology || echo '{}')
    if jq -e --argjson pairs "$pairs" \
      '(.cross_instance_pairs // 0) + (.same_instance_pairs // 0) >= $pairs' <<<"$snapshot" >/dev/null; then
      sleep 2
      read_topology > "$results_directory/topology.json"
      return
    fi
    sleep 3
  done
}

summarize_container_stats() {
  jq -n --arg prefix "$compose_project-" '
    def mib: capture("^(?<n>[0-9.]+)(?<u>[A-Za-z]+)") |
      (.n | tonumber) * ({"B": (1 / 1048576), "KiB": (1 / 1024), "MiB": 1, "GiB": 1024}[.u]);
    [inputs] | group_by(.name) | map({
      container: (.[0].name | ltrimstr($prefix)),
      samples: length,
      cpu_percent_avg: (map(.cpu | rtrimstr("%") | tonumber) | add / length * 10 | round / 10),
      cpu_percent_max: (map(.cpu | rtrimstr("%") | tonumber) | max),
      memory_mib_max: (map(.memory | split(" / ")[0] | mib) | max | round)
    }) | sort_by(-.cpu_percent_max)' \
    "$results_directory/container-stats.jsonl" > "$results_directory/container-stats-summary.json"
}

run_k6() {
  local address_range=$1 name environment=()
  while IFS= read -r name; do
    environment+=(--env "$name")
  done < <(compgen -e | grep '^LOAD_')
  # Adding the per-user addresses needs root and NET_ADMIN inside this container only.
  docker run --rm --name "$k6_container" --network "${compose_project}_default" \
    --user root --cap-add NET_ADMIN --entrypoint sh \
    --env GATEWAY_HTTP_URL=http://gateway:8000 "${environment[@]}" \
    --volume "$infra_directory/tests/load:/load:ro" \
    --volume "$temporary_directory/source-addresses:/run/source-addresses:ro" \
    --volume "$results_directory:/results" \
    "$k6_image" -c '
      while read -r address; do ip addr add "$address" dev eth0; done < /run/source-addresses
      exec k6 run --local-ips "$1" --summary-export /results/summary.json /load/chat-load.js
    ' k6 "$address_range" 2>&1 | tee "$results_directory/k6-output.txt"
}

mkdir -p "$results_directory"
rm -f "$results_directory"/{summary.json,k6-output.txt,topology.json,run-info.json,service-logs.txt} \
  "$results_directory"/container-stats{.jsonl,-summary.json}

stage=host-ports
"${compose[@]}" config --format json |
  jq -e '[.services[].ports[]? | (.published // "0") | tostring] | all(. == "0" or . == "")' >/dev/null

stage=keys
bash "$script_directory/prepare-users-auth-keypair.sh" generate "$temporary_directory/keys"
bash "$script_directory/../database-init/mongodb/prepare-keyfile.sh" \
  generate "$temporary_directory/communications.key"

stage=stack
"${compose[@]}" up --detach --build --wait users communications communications-replica servers
# Start Kong only after both Communications target names resolve.
"${compose[@]}" up --detach --build --wait gateway

stage=source-addresses
address_range=$(write_source_addresses)
write_run_information

stage=k6
sample_container_stats &
sampler_pids+=($!)
watch_topology &
sampler_pids+=($!)
k6_status=0
run_k6 "$address_range" || k6_status=$?

stage=results
kill "${sampler_pids[@]}" 2>/dev/null || true
summarize_container_stats
# Service logs are the evidence for a bottleneck; they hold synthetic accounts only.
"${compose[@]}" logs --no-color --timestamps > "$results_directory/service-logs.txt" 2>&1 || true
test -s "$results_directory/summary.json"

stage=cross-instance-placement
test -s "$results_directory/topology.json"
jq -e --argjson pairs "$pairs" \
  '.cross_instance_pairs == $pairs and .same_instance_pairs == 0' \
  "$results_directory/topology.json" >/dev/null

stage="k6 thresholds or run (k6 exit $k6_status)"
(( k6_status == 0 )) || exit "$k6_status"
echo "Load test passed. Results: $results_directory"
