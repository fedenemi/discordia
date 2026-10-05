#!/usr/bin/env bash
# Database fixture operations for the isolated live-unread acceptance controller.
# The caller owns its unique project, private state_directory, command_log, fault
# cleanup, compose() and fail(). Sourcing only defines functions; initialization
# happens after preparation. All fixture identities are immutable task data.
# Cache them once so short SQL-lock windows contain database work, not repeated
# JSON parsing or Compose model construction. Never echo identities or use eval.

declare -A fixture_database_containers=() fixture_values=()

initialize_fixture_databases() {
  local database scope field value
  for database in notifications-db-test servers-db-test; do
    fixture_database_containers[$database]=$(compose ps --quiet "$database")
    [[ "${fixture_database_containers[$database]}" =~ ^[0-9a-f]+$ ]] || fail controller database_identity_missing 1
  done
  while IFS=$'\t' read -r scope field value; do
    fixture_values[$scope:$field]=$value
  done < <(jq -r '. as $f | range(-1;2) as $s |
    ["membership_id","server_id","channel_id","second_channel_id","role_id","fault_membership_id","user_id"][] as $field |
    ($f.scopes[$s][$field] // $f[$field]) as $value |
    select($value | type == "string") | [$s,$field,$value] | @tsv' "$state_directory/fixtures.json")
}

fixture_field() {
  local scope=$1 field=$2
  local value=${fixture_values[$scope:$field]:-}
  [[ -n "$value" ]] || return 1
  printf '%s' "$value"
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
