#!/usr/bin/env bash
# Run the real unread path in one disposable Compose project. All credentials,
# keyfiles, controller state, SQL locks, and containers belong to this invocation;
# stdout contains only allowlisted assertion metadata and source/image identities.
set -Eeuo pipefail
umask 077

if (( $# < 2 || $# > 3 )); then
  printf '%s\n' 'live-unread: status=failed stage=arguments code=usage exit=2' >&2
  exit 2
fi

caller_directory=$PWD
resolve_argument() {
  case "$1" in
    /*) printf '%s\n' "$1" ;;
    *) printf '%s/%s\n' "$caller_directory" "$1" ;;
  esac
}

env_file=$(resolve_argument "$1")
compose_file=$(resolve_argument "$2")
manifest_file=''
if (( $# == 3 )); then manifest_file=$(resolve_argument "$3"); fi
infra_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
cd "$infra_root"

for tool in docker git jq python3 openssl; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    printf 'live-unread: status=failed stage=preflight code=missing_%s exit=127\n' "$tool" >&2
    exit 127
  fi
done
compose_version=''
if compose_version=$(docker compose version --short 2>/dev/null); then :; else
  status=$?
  printf 'live-unread: status=failed stage=preflight code=compose_version_unavailable exit=%s\n' "$status" >&2
  exit "$status"
fi
if python3 - "$compose_version" <<'PY' >/dev/null 2>&1
import re
import sys

match = re.search(r"v?(\d+)\.(\d+)\.(\d+)", sys.argv[1])
raise SystemExit(0 if match and tuple(map(int, match.groups())) >= (2, 24, 4) else 1)
PY
then :; else
  printf '%s\n' 'live-unread: status=failed stage=preflight code=compose_2_24_4_required exit=2' >&2
  exit 2
fi
if [[ ! -f "$env_file" || ! -f "$compose_file" ]]; then
  printf '%s\n' 'live-unread: status=failed stage=preflight code=missing_input exit=2' >&2
  exit 2
fi
if [[ -n "$manifest_file" && ! -f "$manifest_file" ]]; then
  printf '%s\n' 'live-unread: status=failed stage=preflight code=missing_manifest exit=2' >&2
  exit 2
fi

temp_directory=''
runtime_env=''
overlay_file=''
project=''
probe_container=''
probe_id=''
sampler_pid=''
sampler_channel=''
lock_exec_pid=''
stack_started=0
fault_partial=0
fault_partial_scope=0
fault_permission=0
fault_permission_scope=0
fault_snapshot_lock=0
fault_partial_lock=0
fault_partial_lock_scope=0
declare -A fixture_database_containers=()
current_stage=preflight
cleanup_done=0
cleanup_mode=0
failure_reported=0
command_log=''

fail() {
  local stage=$1 code=$2 status=$3
  failure_reported=1
  printf 'live-unread: status=failed stage=%s code=%s exit=%s\n' "$stage" "$code" "$status" >&2
  exit "$status"
}

valid_uuid() {
  [[ "$1" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]]
}

quiet_command() {
  local stage=$1 code=$2
  shift 2
  local status
  if "$@" >"$command_log" 2>&1; then return 0; else status=$?; fi
  fail "$stage" "$code" "$status"
}

capture_command() {
  local destination=$1 stage=$2 code=$3
  shift 3
  local value status
  if value=$("$@" 2>"$command_log"); then
    printf -v "$destination" '%s' "$value"
    return 0
  else
    status=$?
  fi
  fail "$stage" "$code" "$status"
}

compose() {
  docker compose --project-name "$project" --env-file "$env_file" \
    --env-file "$runtime_env" -f "$compose_file" -f "$overlay_file" "$@"
}

compose_quiet() {
  local stage=$1 code=$2
  shift 2
  quiet_command "$stage" "$code" compose "$@"
}

compose_capture() {
  local destination=$1 stage=$2 code=$3
  shift 3
  capture_command "$destination" "$stage" "$code" compose "$@"
}

on_exit() {
  local status=$?
  trap - EXIT
  if (( cleanup_done == 0 )); then
    cleanup_done=1
    cleanup_resources >/dev/null 2>&1 || true
  fi
  if (( status != 0 && failure_reported == 0 )); then
    printf 'live-unread: status=failed stage=%s code=command_failed exit=%s\n' \
      "$current_stage" "$status" >&2
  fi
  exit "$status"
}
trap on_exit EXIT

cleanup_resources() {
  [[ -n "$temp_directory" ]] || return 0
  cleanup_mode=1
  # Undo database mutations and release only locks created by this run. The full
  # project is disposable too, so a failed restoration cannot touch shared data.
  if [[ -n "$project" && -f "$overlay_file" && -f "$runtime_env" ]]; then
    if [[ -n "$sampler_pid" ]]; then
      compose exec -T -e "SAMPLER_CHANNEL=$sampler_channel" -e "SAMPLER_PID=$sampler_pid" \
        notifications-db-test bash -c \
        'bash /test-support/live-unread-sampler.sh stop "$SAMPLER_CHANNEL" "$SAMPLER_PID"' \
        >/dev/null 2>&1 || true
    fi
    if [[ -n "$lock_exec_pid" ]]; then kill "$lock_exec_pid" >/dev/null 2>&1 || true; fi
    if (( fault_snapshot_lock )); then
      fixture_sql notifications-db-test snapshot_release 0 >/dev/null 2>&1 || true
    fi
    if (( fault_partial_lock )); then
      fixture_sql notifications-db-test partial_release "$fault_partial_lock_scope" >/dev/null 2>&1 || true
    fi
    if (( fault_partial )); then
      fixture_sql notifications-db-test partial_off "$fault_partial_scope" >/dev/null 2>&1 || true
    fi
    if (( fault_permission )); then
      fixture_sql servers-db-test permission_on "$fault_permission_scope" >/dev/null 2>&1 || true
    fi
    if [[ -n "$probe_container" ]]; then
      docker rm -f "$probe_container" >/dev/null 2>&1 || true
    fi
    if (( stack_started )); then
      compose down --volumes --remove-orphans >/dev/null 2>&1 || true
    fi
  fi
  if [[ "$temp_directory" == /tmp/discordia-live-unread.* && -d "$temp_directory" ]]; then
    rm -rf -- "$temp_directory"
  fi
}

current_stage=inputs
temp_directory=$(mktemp -d /tmp/discordia-live-unread.XXXXXX)
state_directory="$temp_directory/state"
mkdir -m 0700 "$state_directory"
chmod 0700 "$temp_directory" "$state_directory"
command_log="$temp_directory/command.log"
runtime_env="$temp_directory/runtime.env"
overlay_file="$temp_directory/overlay.yaml"
source_file="$temp_directory/sources.json"
result_file="$state_directory/result.json"
project="dis273-live-$(python3 -c 'import secrets; print(secrets.token_hex(6))')"

# A manifest pins every read-only runtime source used by verification. Without
# one, resolve the normal sibling checkout layout and still reject a checkout
# that lacks the contract's feature symbols before building any image.
current_stage=runtime_contexts
if [[ -n "$manifest_file" ]]; then
  if python3 "$infra_root/scripts/support/live-unread-contexts.py" \
      "$infra_root" "$manifest_file" >"$source_file" 2>"$command_log"; then
    :
  else
    status=$?
    fail runtime_contexts source_contract_or_revision_mismatch "$status"
  fi
else
  if python3 "$infra_root/scripts/support/live-unread-contexts.py" \
      "$infra_root" >"$source_file" 2>"$command_log"; then
    :
  else
    status=$?
    fail runtime_contexts source_contract_or_revision_mismatch "$status"
  fi
fi

# The overlay fixes absolute contexts before Compose sees the project. It also
# removes fixture startup dependencies only for this assertion, keeps the real
# migration and broker prerequisites, mounts private state, and maps the gate to
# Notifications alone. Existing test fixtures remain untouched in the base file.
current_stage=overlay
if python3 - "$source_file" "$infra_root" "$state_directory" "$temp_directory" >"$overlay_file" 2>"$command_log" <<'PY'
import json
import sys
from pathlib import Path

source_path, infra_path, state_path, temp_path = map(Path, sys.argv[1:])
rows = json.loads(source_path.read_text(encoding="utf-8"))["repositories"]
contexts = {row["repository"]: row["context"] for row in rows}
quote = lambda value: json.dumps(str(value))
live_gate = "${NOTIFICATIONS_UNREAD_LIVE_ENABLED:-true}"
lines = ["services:"]
builds = (
    ("users", "discordia-users"), ("users-migrations", "discordia-users"),
    ("servers", "discordia-servers"), ("servers-migrations-test", "discordia-servers"),
    ("notifications", "discordia-notifications"), ("notifications-migrations", "discordia-notifications"),
    ("communications", "discordia-communications"), ("communications-replica", "discordia-communications"),
    ("communications-migrations-test", "discordia-communications"), ("gateway", "discordia-gateway"),
)

for service, repository in builds:
    lines.extend((f"  {service}:", "    build:",
                  f"      context: {quote(contexts[repository])}",
                  f"      dockerfile: {quote('Dockerfile')}"))
    if service in ("communications", "communications-replica"):
        lines.extend(("    environment:",
                      f"      SERVERS_BASE_URL: {quote('http://servers:8000')}",
                      f"      TEST_GATEWAY_HTTP_URL: {quote('http://gateway:8000')}",
                      f"      TEST_GATEWAY_WEBSOCKET_URL: {quote('ws://gateway:8000/ws')}",
                      "    depends_on: !override",
                      "      communications-migrations-test:",
                      "        condition: service_completed_successfully",
                      "      rabbitmq-test:",
                      "        condition: service_healthy"))
        if service == "communications":
            lines.extend(("    volumes:", "      - type: bind",
                          f"        source: {quote(state_path.resolve())}",
                          f"        target: {quote('/test-state')}",
                          "        read_only: false"))
    elif service == "servers":
        lines.extend(("    environment:",
                      f"      INVITATIONS_LANDING_URL: {quote('http://127.0.0.1:18008/invite')}"))
    elif service == "notifications":
        lines.extend(("    environment:",
                      f"      CHANNEL_READ_ENABLED: {quote('true')}",
                      f"      CHANNEL_UNREAD_ENABLED: {quote('true')}",
                      f"      UNREAD_LIVE_ENABLED: {quote(live_gate)}",
                      f"      SERVERS_BASE_URL: {quote('http://servers:8000')}",
                      f"      COMMUNICATIONS_BASE_URL: {quote('http://communications:8000')}",
                      f"      SERVERS_CHANNEL_ACCESS_PATH: {quote('/internal/v1/channel-access-decisions')}",
                      f"      COMMUNICATIONS_COMMITTED_SEQUENCE_PATH: {quote('/internal/v1/channel-sequence-validations')}"))

fixture = str((infra_path / "scripts/support/live-unread-fixtures.sql").resolve())
sampler = str((temp_path / "live-unread-sampler.sh").resolve())
for service in ("notifications-db-test", "servers-db-test"):
    lines.extend((f"  {service}:", "    volumes:",
                  "      - type: bind", f"        source: {quote(fixture)}",
                  f"        target: {quote('/test-support/live-unread-fixtures.sql')}",
                  "        read_only: true"))
    if service == "notifications-db-test":
        lines.extend(("      - type: bind", f"        source: {quote(sampler)}",
                      f"        target: {quote('/test-support/live-unread-sampler.sh')}",
                      "        read_only: true"))
print("\n".join(lines) + "\n")
PY
then :; else status=$?; fail overlay generation_failed "$status"; fi

# Generate unique credentials and key paths without altering the supplied env
# file. Holding all ephemeral socket reservations while choosing ports prevents
# duplicates; ports are released before Compose binds them on loopback.
current_stage=credentials
if python3 - "$runtime_env" "$temp_directory" >"$command_log" 2>&1 <<'PY'
import secrets
import socket
import sys
from pathlib import Path

target, root = Path(sys.argv[1]), Path(sys.argv[2])
names = (
    "USERS_DATABASE_PORT", "USERS_TEST_HOST_PORT", "GATEWAY_TEST_HOST_PORT",
    "SERVERS_DATABASE_PORT", "NOTIFICATIONS_DATABASE_PORT", "NOTIFICATIONS_TEST_HOST_PORT",
    "RABBITMQ_PORT", "SMTP_PORT", "MAILPIT_UI_PORT", "COMMUNICATIONS_MONGODB_PORT",
)
sockets = []
ports = {}
try:
    for name in names:
        sock = socket.socket()
        sock.bind(("127.0.0.1", 0))
        sockets.append(sock)
        ports[name] = sock.getsockname()[1]
finally:
    for sock in sockets:
        sock.close()

values = {
    **{name: str(secrets.token_hex(24)) for name in (
        "USERS_DATABASE_ADMIN_PASSWORD", "USERS_DATABASE_MIGRATION_PASSWORD",
        "USERS_DATABASE_PASSWORD", "SERVERS_DATABASE_ADMIN_PASSWORD",
        "SERVERS_DATABASE_MIGRATION_PASSWORD", "SERVERS_DATABASE_PASSWORD",
        "NOTIFICATIONS_DATABASE_ADMIN_PASSWORD", "NOTIFICATIONS_DATABASE_MIGRATION_PASSWORD",
        "NOTIFICATIONS_DATABASE_PASSWORD", "COMMUNICATIONS_MONGODB_ADMIN_PASSWORD",
        "COMMUNICATIONS_MONGODB_MIGRATION_PASSWORD", "COMMUNICATIONS_MONGODB_PASSWORD",
        "RABBITMQ_PASSWORD", "INTERNAL_SERVICE_CREDENTIAL",
    )},
    "USERS_AUTH_PRIVATE_KEY_PATH": str(root / "keys/users/private.pem"),
    "USERS_AUTH_PUBLIC_KEY_PATH": str(root / "keys/users/public.pem"),
    "COMMUNICATIONS_MONGODB_KEYFILE_PATH": str(root / "keys/communications.key"),
    "RABBITMQ_USER": "dis273_" + secrets.token_hex(8),
    "USERS_CLOUDINARY_CLOUD_NAME": "",
    "USERS_CLOUDINARY_API_KEY": "",
    "USERS_CLOUDINARY_API_SECRET": "",
    "RECOVERY_ENVELOPE_KEY_ID": "dis273-unused",
    "RECOVERY_ENVELOPE_KEY": "",
    "USERS_RECOVERY_ENABLED": "false",
    "USERS_RECOVERY_PUBLISHER_ENABLED": "false",
    "NOTIFICATIONS_RECOVERY_EMAIL_ENABLED": "false",
    "TEST_DATA_BIND_ADDRESS": "127.0.0.1",
    "TEST_API_BIND_ADDRESS": "127.0.0.1",
    "NOTIFICATIONS_UNREAD_LIVE_ENABLED": "true",
    **{name: str(port) for name, port in ports.items()},
}
target.write_text("".join(f"{name}={value}\n" for name, value in values.items()), encoding="utf-8")
target.chmod(0o600)
PY
then :; else status=$?; fail credentials generation_failed "$status"; fi
set -a
# Generated values contain no whitespace, shell metacharacters, or credential logs.
. "$runtime_env"
set +a
mkdir -m 0700 -p "$temp_directory/keys"
quiet_command keyfiles users_key_generation_failed bash scripts/prepare-users-auth-keypair.sh generate \
  "$temp_directory/keys/users"
quiet_command keyfiles communications_keyfile_generation_failed \
  bash database-init/mongodb/prepare-keyfile.sh generate "$COMMUNICATIONS_MONGODB_KEYFILE_PATH"
# Preserve the helper's 0644 public key for Gateway; private material stays 0600.
chmod 0600 "$temp_directory/keys/users/private.pem" "$COMMUNICATIONS_MONGODB_KEYFILE_PATH"

# PostgreSQL observations run beside the owning database. /proc/uptime uses the
# Docker kernel CLOCK_BOOTTIME, shared with the probe container, so commit bounds
# do not mix unrelated WSL and container clocks. Polling brackets the first new
# high-water and is stopped explicitly after its result is consumed.
cat >"$temp_directory/live-unread-sampler.sh" <<'SAMPLER'
#!/usr/bin/env bash
set -Eeuo pipefail
mode=${1:?}
channel=${2:?}
server=${3:-}
file="/tmp/dis273-unread-${channel}"
query_sequence() {
  psql -XqAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c \
    "SELECT COALESCE(max(latest_message_sequence), 0)::bigint FROM channel_activity WHERE channel_id='${channel}'::uuid AND server_id='${server}'::uuid AND NOT is_deleted"
}
uptime_ns() { awk '{printf "%.0f", $1 * 1000000000}' /proc/uptime; }
case "$mode" in
  start)
    baseline_before=$(uptime_ns)
    baseline=$(query_sequence)
    baseline_after=$(uptime_ns)
    rm -f "${file}.json" "${file}.pid"
    nohup bash "$0" sample "$channel" "$server" "$baseline" \
      "$baseline_before" "$baseline_after" \
      </dev/null >/dev/null 2>&1 &
    printf '%s\n' "$!" >"${file}.pid"
    printf '%s\n' "$!"
    ;;
  sample)
    baseline=$4
    previous_start=$5
    previous_end=$6
    (( previous_end >= previous_start )) || exit 2
    while :; do
      before=$(uptime_ns)
      sequence=$(query_sequence)
      after=$(uptime_ns)
      if (( sequence > baseline )); then
        uncertainty_ms=$(((after - previous_start + 999999) / 1000000))
        temporary="${file}.json.$$"
        printf '{"lower_ns":%s,"upper_ns":%s,"sequence":%s,"sampling_ms":%s}\n' \
          "$previous_start" "$after" "$sequence" "$uncertainty_ms" >"$temporary"
        chmod 0600 "$temporary"
        mv -f "$temporary" "${file}.json"
        exit 0
      fi
      previous_start=$before
      previous_end=$after
      sleep 0.05
    done
    ;;
  read) cat "${file}.json" ;;
  stop)
    pid=${3:?}
    kill "$pid" 2>/dev/null || true
    rm -f "${file}.pid"
    ;;
  *) exit 2 ;;
esac
SAMPLER
chmod 0500 "$temp_directory/live-unread-sampler.sh"

# Validate that the temporary overlay resolves before launching anything. Compose
# config --quiet avoids writing expanded credentials to terminal or evidence.
current_stage=compose_config
quiet_command compose_config compose_configuration_invalid compose config --quiet

current_stage=build
quiet_command build image_build_failed compose build \
  users-migrations users servers-migrations-test servers notifications-migrations notifications \
  communications-migrations-test communications communications-replica gateway

current_stage=stack
stack_started=1
quiet_command dependencies dependencies_start_failed compose up -d --wait --wait-timeout 60 \
  users-db-test servers-db-test notifications-db-test communications-db-test rabbitmq-test mailpit-test
for service in users-db-bootstrap-test servers-db-bootstrap-test \
               notifications-db-bootstrap-test communications-db-bootstrap-test; do
  quiet_command bootstrap "${service//-/_}_failed" compose run --rm -T --no-deps "$service"
done
for service in users-migrations servers-migrations-test notifications-migrations \
               communications-migrations-test; do
  quiet_command migrations "${service//-/_}_failed" compose run --rm -T --no-deps "$service"
done
quiet_command users_start users_start_failed compose up -d --no-deps --wait --wait-timeout 60 users
quiet_command notifications_start notifications_start_failed compose up -d --no-deps --wait --wait-timeout 60 notifications
quiet_command communications_start communications_start_failed compose up -d --no-deps --wait --wait-timeout 60 \
  communications communications-replica
quiet_command servers_start servers_start_failed compose up -d --no-deps --wait --wait-timeout 60 servers
quiet_command gateway_start gateway_start_failed compose up -d --no-deps --wait --wait-timeout 60 gateway

# `prepare` owns real Users and Servers setup; `run` keeps one authorized observer
# alive while this controller applies only its allowlisted barriers and faults.
current_stage=probe_prepare
probe_uid=$(id -u)
probe_gid=$(id -g)
prepare_output=''
prepared_file="$state_directory/prepared.json"
compose_capture prepare_output probe_prepare probe_prepare_failed run --rm -T --no-deps \
  --user "$probe_uid:$probe_gid" --entrypoint python communications \
  /test-support/live-unread-probe.py prepare
if [[ ! -f "$prepared_file" || -L "$prepared_file" || "$(stat -c '%a' "$prepared_file" 2>/dev/null)" != 600 ]] || \
   ! jq -e 'type == "object" and .version == 1 and .status == "ready"' \
     "$prepared_file" >/dev/null 2>&1 || \
   ! jq -e 'type == "object" and keys == ["case", "status"] and
     .status == "ready" and .case == "prepare"' <<<"$prepare_output" >/dev/null 2>&1; then
  fail probe_prepare ready_signal_missing 1
fi

current_stage=probe_run
probe_container="${project}-probe"
compose_capture probe_id probe_run probe_start_failed run -T --no-deps -d --name "$probe_container" \
  --user "$probe_uid:$probe_gid" --entrypoint python communications \
  /test-support/live-unread-probe.py run
if [[ ! "$probe_id" =~ ^[0-9a-f]{12,64}$ ]]; then
  fail probe_run container_id_missing 1
fi

fixture_field() {
  local scope=$1 field=$2
  jq -er --argjson scope "$scope" --arg field "$field" \
    '.scopes[$scope][$field] // .[$field]' "$state_directory/fixtures.json"
}

scope_channel_allowed() {
  local scope=$1 requested=$2 primary secondary
  primary=$(fixture_field "$scope" channel_id) || return 1
  secondary=$(fixture_field "$scope" second_channel_id) || return 1
  [[ "$requested" == "$primary" || "$requested" == "$secondary" ]]
}

# Resolve once: admin barriers use these existing disposable containers directly,
# keeping Compose model parsing outside the three-second lock window.
database_exec() {
  local database=$1
  shift
  local environment=()
  while [[ "${1:-}" == -e ]]; do
    environment+=("$1" "$2")
    shift 2
  done
  docker exec -i "${environment[@]}" "${fixture_database_containers[$database]}" "$@"
}

fixture_sql() {
  local database=$1 mode=$2 scope=$3
  local membership server channel role fault user sequence extra_channel
  membership=$(fixture_field "$scope" membership_id)
  server=$(fixture_field "$scope" server_id)
  channel=$(fixture_field "$scope" channel_id)
  extra_channel=$(fixture_field "$scope" second_channel_id)
  role=$(fixture_field "$scope" role_id)
  fault=$(fixture_field -1 fault_membership_id)
  user=$(fixture_field -1 user_id)
  sequence=${4:-0}
  if [[ -n "${5:-}" ]]; then channel=$5; fi
  local output status
  if output=$(database_exec "$database" \
      -e "FIXTURE_MODE=$mode" -e "FIXTURE_MEMBERSHIP=$membership" \
      -e "FIXTURE_SERVER=$server" -e "FIXTURE_CHANNEL=$channel" \
      -e "FIXTURE_SECOND_CHANNEL=$extra_channel" -e "FIXTURE_ROLE=$role" \
      -e "FIXTURE_FAULT_MEMBERSHIP=$fault" -e "FIXTURE_USER=$user" \
      -e "FIXTURE_SEQUENCE=$sequence" bash -c \
      'psql -XqAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
       -v mode="$FIXTURE_MODE" -v membership_id="$FIXTURE_MEMBERSHIP" \
       -v server_id="$FIXTURE_SERVER" -v channel_id="$FIXTURE_CHANNEL" \
       -v second_channel_id="$FIXTURE_SECOND_CHANNEL" -v role_id="$FIXTURE_ROLE" \
       -v fault_membership_id="$FIXTURE_FAULT_MEMBERSHIP" -v user_id="$FIXTURE_USER" \
       -v sequence="$FIXTURE_SEQUENCE" -f /test-support/live-unread-fixtures.sql' \
      2>"$command_log"); then
    printf '%s' "$output"
    return 0
  else
    status=$?
  fi
  if (( cleanup_mode )); then return "$status"; fi
  fail controller fixture_sql_failed "$status"
}

fixture_sql_background() {
  local database=$1 mode=$2 scope=$3 sequence=${4:-0}
  local membership server channel role fault user extra_channel
  membership=$(fixture_field "$scope" membership_id)
  server=$(fixture_field "$scope" server_id)
  channel=$(fixture_field "$scope" channel_id)
  extra_channel=$(fixture_field "$scope" second_channel_id)
  role=$(fixture_field "$scope" role_id)
  fault=$(fixture_field -1 fault_membership_id)
  user=$(fixture_field -1 user_id)
  database_exec "$database" \
    -e "FIXTURE_MODE=$mode" -e "FIXTURE_MEMBERSHIP=$membership" \
    -e "FIXTURE_SERVER=$server" -e "FIXTURE_CHANNEL=$channel" \
    -e "FIXTURE_SECOND_CHANNEL=$extra_channel" -e "FIXTURE_ROLE=$role" \
    -e "FIXTURE_FAULT_MEMBERSHIP=$fault" -e "FIXTURE_USER=$user" \
    -e "FIXTURE_SEQUENCE=$sequence" bash -c \
    'psql -XqAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
     -v mode="$FIXTURE_MODE" -v membership_id="$FIXTURE_MEMBERSHIP" \
     -v server_id="$FIXTURE_SERVER" -v channel_id="$FIXTURE_CHANNEL" \
     -v second_channel_id="$FIXTURE_SECOND_CHANNEL" -v role_id="$FIXTURE_ROLE" \
     -v fault_membership_id="$FIXTURE_FAULT_MEMBERSHIP" -v user_id="$FIXTURE_USER" \
     -v sequence="$FIXTURE_SEQUENCE" -f /test-support/live-unread-fixtures.sql' \
    </dev/null >/dev/null 2>&1 &
  lock_exec_pid=$!
}

sql_scalar() {
  local database=$1 query=$2 output status
  if output=$(database_exec "$database" -e "SAFE_QUERY=$query" bash -c \
      'psql -XqAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "$SAFE_QUERY"' \
      2>"$command_log"); then
    printf '%s' "$output"
    return 0
  else
    status=$?
  fi
  fail controller database_read_failed "$status"
}

write_resume() {
  local number=$1 status=$2 proof=$3
  local status_code
  if RESUME_PROOF_JSON="$proof" python3 - "$state_directory" "$number" "$status" \
      >"$command_log" 2>&1 <<'PY'
import json
import os
import sys
from pathlib import Path

root, number, status = Path(sys.argv[1]), int(sys.argv[2]), sys.argv[3]
try:
    proof = json.loads(os.environ["RESUME_PROOF_JSON"])
except (KeyError, json.JSONDecodeError):
    raise SystemExit(2)
target = root / f"resume-{number:04d}.json"
temporary = root / f".{target.name}.{os.getpid()}"
temporary.write_text(json.dumps({"id": number, "status": status, "proof": proof}), encoding="utf-8")
temporary.chmod(0o600)
os.replace(temporary, target)
PY
  then :; else status_code=$?; fail controller resume_write_failed "$status_code"; fi
}

topology_proof() {
  local -a broker_ids=() queue_names=()
  local comm_id replica_id comm_ip replica_ip exchanges bindings connections
  local queue_rows='' name durable auto_delete arguments owner queue_count=0 bounded_count=0
  local two_queues=false exclusive=false bounded=false exact=false distinct=false one_broker=false
  mapfile -t broker_ids < <(compose ps -q rabbitmq-test)
  if (( ${#broker_ids[@]} == 1 )) && [[ -n "${broker_ids[0]}" ]]; then one_broker=true; fi
  # The pinned RabbitMQ CLI emits the parser's tab-separated rows by default.
  compose_capture exchanges topology broker_inspection_failed exec -T rabbitmq-test \
    rabbitmqctl --quiet list_exchanges -p / --no-table-headers \
    name type durable auto_delete
  compose_capture queue_rows topology broker_inspection_failed exec -T rabbitmq-test \
    rabbitmqctl --quiet list_queues -p / --no-table-headers \
    name durable auto_delete arguments owner_pid
  compose_capture bindings topology broker_inspection_failed exec -T rabbitmq-test \
    rabbitmqctl --quiet list_bindings -p / --no-table-headers \
    source_name destination_name destination_kind routing_key

  local exchange_ok=false
  while IFS=$'\t' read -r name kind durable auto_delete; do
    if [[ "$name" == discordia.notifications.unread && "$kind" == topic &&
          "$durable" == true && "$auto_delete" == false ]]; then exchange_ok=true; fi
  done <<<"$exchanges"
  local valid_queue_count=0
  while IFS=$'\t' read -r name durable auto_delete arguments owner; do
    [[ "$name" =~ ^discordia\.communications\.unread\.v1\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] || continue
    queue_names+=("$name")
    ((valid_queue_count += 1))
    if [[ "$durable" == false && "$auto_delete" == true && -n "$owner" ]]; then
      ((queue_count += 1))
      if [[ "$arguments" == *x-max-length*4096* && "$arguments" == *x-overflow*reject-publish* ]]; then
        ((bounded_count += 1))
      fi
      if [[ -n "$owner" ]]; then exclusive=true; fi
    fi
  done <<<"$queue_rows"
  if (( valid_queue_count == 2 && queue_count == 2 )); then two_queues=true; fi
  if (( bounded_count == 2 )); then bounded=true; fi
  if [[ "$two_queues" == true && "$exclusive" == true ]]; then
    # `exclusive` is evidenced by the non-empty owner_pid column; auto-delete is
    # checked above for each process-specific queue.
    exclusive=true
  else
    exclusive=false
  fi
  local binding_count=0 binding_bad=false source destination destination_kind routing expected
  while IFS=$'\t' read -r source destination destination_kind routing; do
    [[ "$source" == discordia.notifications.unread ]] || continue
    for queue in "${queue_names[@]:-}"; do
      [[ "$destination" == "$queue" ]] || continue
      ((binding_count += 1))
      if [[ "$destination_kind" != queue ||
            ( "$routing" != notifications.unread.changed.v1 &&
              "$routing" != notifications.unread.checkpoint.v1 ) ]]; then
        binding_bad=true
      fi
    done
  done <<<"$bindings"
  if (( binding_count == 4 )) && [[ "$binding_bad" == false && "$exchange_ok" == true ]]; then
    local queue key seen
    exact=true
    for queue in "${queue_names[@]}"; do
      for key in notifications.unread.changed.v1 notifications.unread.checkpoint.v1; do
        seen=0
        while IFS=$'\t' read -r source destination destination_kind routing; do
          if [[ "$source" == discordia.notifications.unread && "$destination" == "$queue" &&
                "$destination_kind" == queue && "$routing" == "$key" ]]; then ((seen += 1)); fi
        done <<<"$bindings"
        (( seen == 1 )) || exact=false
      done
    done
  fi
  comm_id=$(compose ps -q communications)
  replica_id=$(compose ps -q communications-replica)
  if [[ -n "$comm_id" && -n "$replica_id" ]]; then
    comm_ip=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$comm_id" 2>/dev/null || true)
    replica_ip=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$replica_id" 2>/dev/null || true)
    if [[ -n "$comm_ip" && -n "$replica_ip" && "$comm_ip" != "$replica_ip" ]]; then
      compose_capture connections topology broker_inspection_failed exec -T rabbitmq-test \
        rabbitmqctl --quiet list_connections --no-table-headers peer_host
      if grep -Fxq "$comm_ip" <<<"$connections" && grep -Fxq "$replica_ip" <<<"$connections"; then
        distinct=true
      fi
    fi
  fi
  jq -cn --argjson one "$one_broker" --argjson queues "$two_queues" \
    --argjson bindings "$exact" --argjson exclusive "$exclusive" \
    --argjson bounded "$bounded" --argjson distinct "$distinct" \
    '{one_broker:$one,two_process_queues:$queues,exact_bindings:$bindings,
      exclusive_auto_delete:$exclusive,reject_publish_4096:$bounded,distinct_connections:$distinct}'
}

handle_request() {
  local number=$1 request action scope data case_id proof='{}' scope_arg scope_kind db result
  printf -v request '%s/request-%04d.json' "$state_directory" "$number"
  if ! jq -e --argjson id "$number" '
      .version == 1 and .id == $id and
      (.case | type == "string" and test("^[a-z0-9-]+$")) and
      (.action | type == "string" and test("^[a-z-]+$")) and (.data | type == "object")
    ' "$request" >/dev/null 2>&1; then
    fail controller request_schema "$number"
  fi
  action=$(jq -r '.action' "$request")
  case_id=$(jq -r '.case' "$request")
  data=$(jq -c '.data' "$request")
  scope_kind=$(jq -r 'if has("scope") then (.scope|type) else "missing" end' <<<"$data")
  scope_arg=$(jq -r 'if has("scope") then (.scope|tostring) else "" end' <<<"$data")
  scope=0
  case "$action" in
    arm-commit|activity-committed|partial-on|partial-lock|partial-release|partial-off|\
    earlier-read-committed|pending-committed|permission-off|permission-on|membership-remove)
      if [[ "$scope_kind" != number || ! "$scope_arg" =~ ^[01]$ ]]; then
        fail controller scope_invalid "$number"
      fi
      scope=$scope_arg
      ;;
    *)
      [[ "$scope_kind" == missing ]] || fail controller unexpected_scope "$number"
      ;;
  esac

  case "$action" in
    topology)
      proof=$(topology_proof)
      ;;
    arm-commit)
      local channel server
      channel=$(jq -er '.data.channel_id' "$request")
      server=$(jq -er --argjson scope "$scope" '.scopes[$scope].server_id' "$state_directory/fixtures.json")
      valid_uuid "$channel" || fail controller channel_invalid "$number"
      scope_channel_allowed "$scope" "$channel" || fail controller channel_scope_mismatch "$number"
      [[ -z "$sampler_pid" ]] || fail controller sampler_already_armed "$number"
      sampler_channel=$channel
      compose_capture sampler_pid controller sampler_start_failed exec -T \
        -e "SAMPLER_CHANNEL=$channel" -e "SAMPLER_SERVER=$server" notifications-db-test \
        bash -c 'bash /test-support/live-unread-sampler.sh start "$SAMPLER_CHANNEL" "$SAMPLER_SERVER"'
      ;;
    activity-committed)
      local server channel sequence sampler_json lower upper sampled wait_until
      server=$(jq -er '.data.server_id' "$request")
      channel=$(jq -er '.data.channel_id' "$request")
      sequence=$(jq -er '.data.sequence | tostring' "$request")
      valid_uuid "$server" && valid_uuid "$channel" && [[ "$sequence" =~ ^[1-9][0-9]*$ ]] || \
        fail controller activity_metadata_invalid "$number"
      [[ "$server" == "$(fixture_field "$scope" server_id)" ]] && \
        scope_channel_allowed "$scope" "$channel" || fail controller commit_scope_mismatch "$number"
      if [[ -n "$sampler_pid" ]]; then
        [[ "$channel" == "$sampler_channel" ]] || fail controller commit_scope_mismatch "$number"
        wait_until=$((SECONDS + 12))
        sampler_json=''
        while (( SECONDS < wait_until )); do
          if sampler_json=$(compose exec -T -e "SAMPLER_CHANNEL=$channel" notifications-db-test \
              bash -c 'bash /test-support/live-unread-sampler.sh read "$SAMPLER_CHANNEL"' 2>/dev/null); then break; fi
          sleep 0.05
        done
        [[ -n "$sampler_json" ]] || fail controller commit_sample_timeout "$number"
        lower=$(jq -er '.lower_ns' <<<"$sampler_json")
        upper=$(jq -er '.upper_ns' <<<"$sampler_json")
        sampled=$(jq -er '.sequence' <<<"$sampler_json")
        if (( upper < lower || upper - lower > 250000000 || sampled < sequence )); then
          fail controller commit_sample_uncertain "$number"
        fi
        result=$(fixture_sql notifications-db-test activity_committed "$scope" "$sequence" "$channel")
        [[ "$result" == t || "$result" == true ]] || fail controller activity_not_committed "$number"
        proof=$(jq -cn --argjson lower "$lower" --argjson upper "$upper" \
          '{committed:true,commit_lower_ns:$lower,commit_upper_ns:$upper}')
        compose_quiet controller sampler_stop_failed exec -T -e "SAMPLER_CHANNEL=$channel" \
          -e "SAMPLER_PID=$sampler_pid" notifications-db-test bash -c \
          'bash /test-support/live-unread-sampler.sh stop "$SAMPLER_CHANNEL" "$SAMPLER_PID"'
        sampler_pid=''
        sampler_channel=''
      else
        wait_until=$((SECONDS + 12))
        result=false
        while (( SECONDS < wait_until )); do
          result=$(fixture_sql notifications-db-test activity_committed "$scope" "$sequence" "$channel")
          [[ "$result" == t || "$result" == true ]] && break
          sleep 0.05
        done
        [[ "$result" == t || "$result" == true ]] || fail controller activity_commit_timeout "$number"
        proof='{"committed":true}'
      fi
      ;;
    snapshot-lock|partial-lock)
      local lock_scope wait_until lock_query
      if [[ "$action" == snapshot-lock ]]; then
        lock_scope=0
      else
        [[ "$scope_arg" =~ ^[01]$ ]] || fail controller scope_invalid "$number"
        lock_scope=$scope
      fi
      if [[ "$action" == snapshot-lock ]]; then fault_snapshot_lock=1; else fault_partial_lock=1; fi
      if [[ "$action" == partial-lock ]]; then fault_partial_lock_scope=$lock_scope; fi
      # Execute the lock SQL from PostgreSQL itself. The script may sleep only
      # after acquiring the intended relation/row lock; acknowledge that barrier.
      if [[ "$action" == snapshot-lock ]]; then
        fixture_sql_background notifications-db-test snapshot_lock "$lock_scope"
        lock_query="SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name='dis273_snapshot_lock' AND state='active' AND query LIKE '%pg_sleep%')"
      else
        fixture_sql_background notifications-db-test partial_lock "$lock_scope"
        lock_query="SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name='dis273_partial_lock' AND state='active' AND query LIKE '%pg_sleep%')"
      fi
      wait_until=$((SECONDS + 3))
      result=false
      while (( SECONDS < wait_until )); do
        result=$(sql_scalar notifications-db-test "$lock_query")
        [[ "$result" == t || "$result" == true ]] && break
        sleep 0.05
      done
      [[ "$result" == t || "$result" == true ]] || fail controller lock_not_acquired 1
      proof='{"acquired":true}'
      ;;
    snapshot-waiting)
      local wait_until
      wait_until=$((SECONDS + 2))
      result=false
      while (( SECONDS < wait_until )); do
        result=$(fixture_sql notifications-db-test snapshot_waiting 0)
        [[ "$result" == t || "$result" == true ]] && break
        sleep 0.05
      done
      [[ "$result" == t || "$result" == true ]] || fail controller snapshot_query_not_waiting 1
      proof='{"waiting":true}'
      ;;
    snapshot-release|partial-release)
      if [[ "$action" == snapshot-release ]]; then
        result=$(fixture_sql notifications-db-test snapshot_release 0)
        fault_snapshot_lock=0
      else
        [[ "$scope_arg" =~ ^[01]$ ]] || fail controller scope_invalid "$number"
        result=$(fixture_sql notifications-db-test partial_release "$scope")
        fault_partial_lock=0
      fi
      if [[ -n "$lock_exec_pid" ]]; then wait "$lock_exec_pid" 2>/dev/null || true; lock_exec_pid=''; fi
      proof='{"released":true}'
      ;;
    partial-on|partial-off)
      [[ "$scope_arg" =~ ^[01]$ ]] || fail controller scope_invalid "$number"
      if [[ "$action" == partial-on ]]; then
        fault_partial=1
        fault_partial_scope=$scope
        result=$(fixture_sql notifications-db-test partial_on "$scope")
      else
        result=$(fixture_sql notifications-db-test partial_off "$scope")
        fault_partial=0
      fi
      proof='{"applied":true}'
      ;;
    earlier-read-committed)
      [[ "$scope_arg" =~ ^[01]$ ]] || fail controller scope_invalid "$number"
      local sequence
      sequence=$(jq -er '.data.sequence | tostring' "$request")
      [[ "$sequence" =~ ^[0-9]+$ ]] || fail controller sequence_invalid "$number"
      result=$(fixture_sql notifications-db-test earlier_read_committed "$scope" "$sequence")
      [[ "$result" == t || "$result" == true ]] || fail controller earlier_read_not_committed 1
      proof='{"committed":true}'
      ;;
    permission-off|permission-on|membership-remove)
      [[ "$scope_arg" =~ ^[01]$ ]] || fail controller scope_invalid "$number"
      case "$action" in
        permission-off)
          fault_permission=1
          fault_permission_scope=$scope
          result=$(fixture_sql servers-db-test permission_off "$scope")
          ;;
        permission-on)
          result=$(fixture_sql servers-db-test permission_on "$scope")
          fault_permission=0
          ;;
        membership-remove)
          result=$(fixture_sql servers-db-test membership_remove "$scope")
          ;;
      esac
      proof='{"applied":true}'
      ;;
    process-stop|process-start|notifications-stop|notifications-start|broker-stop|broker-start)
      case "$action" in
        process-stop) compose_quiet controller process_stop_failed stop communications ;;
        process-start) compose_quiet controller process_start_failed up -d --no-deps --wait --wait-timeout 60 communications ;;
        notifications-stop) compose_quiet controller notifications_stop_failed stop notifications ;;
        notifications-start) compose_quiet controller notifications_start_failed up -d --no-deps --wait --wait-timeout 60 notifications ;;
        broker-stop) compose_quiet controller broker_stop_failed stop rabbitmq-test ;;
        broker-start) compose_quiet controller broker_start_failed up -d --no-deps --wait --wait-timeout 45 rabbitmq-test ;;
      esac
      proof='{"applied":true}'
      ;;
    publisher-off|publisher-on)
      local gate
      gate=false
      [[ "$action" == publisher-on ]] && gate=true
      if NOTIFICATIONS_UNREAD_LIVE_ENABLED="$gate" compose >"$command_log" 2>&1 \
          up -d --no-deps --force-recreate --wait --wait-timeout 60 notifications; then
        :
      else
        local status=$?
        fail controller publisher_restart_failed "$status"
      fi
      proof=$(jq -cn --argjson enabled "$gate" '{enabled:$enabled}')
      ;;
    pending-committed)
      [[ "$scope_arg" =~ ^[01]$ ]] || fail controller scope_invalid "$number"
      local channel server
      channel=$(fixture_field "$scope" channel_id); server=$(fixture_field "$scope" server_id)
      result=$(fixture_sql notifications-db-test pending_committed "$scope")
      [[ "$result" == t || "$result" == true ]] || fail controller publication_not_pending 1
      proof='{"pending":true}'
      ;;
    unread-processes-restart)
      compose_quiet controller process_restart_failed up -d --no-deps --force-recreate \
        --wait --wait-timeout 60 communications communications-replica
      proof='{"restarted":true}'
      ;;
    *)
      fail controller action_not_allowed "$number"
      ;;
  esac
  write_resume "$number" done "$proof"
}

# Both databases retain their container identity throughout all probe faults.
for database in notifications-db-test servers-db-test; do
  fixture_database_containers[$database]=$(compose ps --quiet "$database")
  [[ "${fixture_database_containers[$database]}" =~ ^[0-9a-f]+$ ]] || fail controller database_identity_missing 1
done

current_stage=controller
controller_deadline=$((SECONDS + 930))
request_deadline=$((SECONDS + 75))
request_number=1
while (( SECONDS < controller_deadline )); do
  printf -v request_path '%s/request-%04d.json' "$state_directory" "$request_number"
  if [[ -f "$request_path" ]]; then
    request_deadline=$((SECONDS + 75))
    handle_request "$request_number"
    ((request_number += 1))
    request_deadline=$((SECONDS + 75))
    continue
  fi
  running=$(docker inspect -f '{{.State.Running}}' "$probe_id" 2>/dev/null || true)
  if [[ "$running" != true ]]; then break; fi
  if (( SECONDS >= request_deadline )); then
    fail controller request_deadline "$request_number"
  fi
  sleep 0.05
done
if (( SECONDS >= controller_deadline )); then fail controller outer_deadline 124; fi

current_stage=probe_result
probe_exit=''
capture_command probe_exit probe_result probe_wait_failed docker wait "$probe_id"
if [[ "$probe_exit" != 0 ]]; then
  fail probe_result probe_assertion_failed "$probe_exit"
fi
assert_output=''
compose_capture assert_output probe_assert probe_assertion_failed run --rm -T --no-deps \
  --user "$probe_uid:$probe_gid" --entrypoint python communications \
  /test-support/live-unread-probe.py assert
if ! jq -e '.status == "passed" and .case == "all" and .cases == 22' \
    <<<"$assert_output" >/dev/null; then
  fail probe_assert probe_result_invalid 1
fi
if [[ ! -f "$result_file" ]] || ! jq -e '.version == 1 and .status == "passed" and
    (.cases | length == 22) and (.platform_evidence == "pending")' "$result_file" >/dev/null; then
  fail probe_result result_file_invalid 1
fi

current_stage=image_ledger
for pair in \
  'discordia-users:test discordia-users' \
  'discordia-servers:test discordia-servers' \
  'discordia-notifications:test discordia-notifications' \
  'discordia-communications:test discordia-communications' \
  'discordia-gateway:test discordia-gateway'; do
  read -r image_name repo_name <<<"$pair"
  image_id=''
  capture_command image_id image_ledger image_id_missing docker image inspect --format '{{.Id}}' "$image_name"
  jq -e --arg image "$image_name" --arg repo "$repo_name" --arg id "$image_id" \
    '.repositories |= map(if .repository == $repo then . + {image:$image,image_id:$id} else . end)' \
    "$source_file" >"$temp_directory/sources.updated.json"
  mv "$temp_directory/sources.updated.json" "$source_file"
done
if ! jq -e 'all(.repositories[]; has("sha") and has("context")) and
    all(.repositories[] | select(.repository == "discordia-infra" or .repository == "discordia-app");
        (has("image") | not) and (has("image_id") | not))' "$source_file" >/dev/null; then
  fail image_ledger source_ledger_invalid 1
fi

# Only this whitelisted probe result and source/image ledger leave the 0700 state
# directory. Credentials, HTTP bodies, WebSocket frames, and raw command logs are
# excluded even if a child process unexpectedly writes them.
jq -c --slurpfile sources "$source_file" '. + {source_images:$sources[0].repositories}' \
  "$result_file"
printf 'live-unread: status=passed project=%s communications_processes=2\n' "$project"
