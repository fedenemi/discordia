#!/bin/bash
set -Eeuo pipefail

validate_keyfile() {
  local keyfile_path="$1"
  local keyfile_mode
  local keyfile_size

  if [[ ! -f "$keyfile_path" ]]; then
    echo "MongoDB keyfile does not exist." >&2
    exit 1
  fi
  keyfile_mode="$(stat -c '%a' "$keyfile_path")"
  if (( (8#$keyfile_mode & 077) != 0 )); then
    echo "MongoDB keyfile must not be accessible by group or other users." >&2
    exit 1
  fi
  keyfile_size="$(wc -c < "$keyfile_path")"
  if (( keyfile_size < 6 || keyfile_size > 1024 )); then
    echo "MongoDB keyfile length must be between 6 and 1024 bytes." >&2
    exit 1
  fi
  if [[ "$(wc -l < "$keyfile_path")" -ne 0 ]] ||
     ! LC_ALL=C grep -Eq '^[A-Za-z0-9+/=]+$' "$keyfile_path"; then
    echo "MongoDB keyfile contains unsupported characters." >&2
    exit 1
  fi
}

generate_keyfile() {
  local keyfile_path="$1"
  local keyfile_directory
  local temporary_keyfile

  if [[ -e "$keyfile_path" ]]; then
    validate_keyfile "$keyfile_path"
    return
  fi

  keyfile_directory="$(dirname "$keyfile_path")"
  umask 077
  mkdir -p "$keyfile_directory"
  temporary_keyfile="$(mktemp "${keyfile_directory}/.mongodb-keyfile.XXXXXX")"
  trap 'rm -f "$temporary_keyfile"' RETURN
  openssl rand -base64 756 | tr -d '\n' > "$temporary_keyfile"
  chmod 600 "$temporary_keyfile"
  validate_keyfile "$temporary_keyfile"
  if ln "$temporary_keyfile" "$keyfile_path" 2>/dev/null; then
    rm -f "$temporary_keyfile"
  else
    validate_keyfile "$keyfile_path"
    rm -f "$temporary_keyfile"
  fi
  trap - RETURN
  echo "MongoDB keyfile is present with restricted permissions."
}

run_mongodb() {
  local source_path="${MONGODB_KEYFILE_SOURCE:-/run/discordia-keyfile/source}"
  local target_path="${MONGODB_KEYFILE_TARGET:-/run/discordia-internal/keyfile}"

  validate_keyfile "$source_path"
  install -d -o mongodb -g mongodb -m 700 "$(dirname "$target_path")"
  install -o mongodb -g mongodb -m 400 "$source_path" "$target_path"
  exec /usr/local/bin/docker-entrypoint.sh "$@"
}

case "${1:-}" in
  generate)
    if [[ $# -ne 2 ]]; then
      echo "Usage: prepare-keyfile.sh generate <path>" >&2
      exit 1
    fi
    generate_keyfile "$2"
    ;;
  run)
    shift
    if [[ $# -eq 0 ]]; then
      echo "A MongoDB command is required." >&2
      exit 1
    fi
    run_mongodb "$@"
    ;;
  *)
    echo "Usage: prepare-keyfile.sh {generate <path>|run <mongodb command...>}" >&2
    exit 1
    ;;
esac
