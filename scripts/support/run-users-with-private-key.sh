#!/bin/sh
set -eu

source_path=${AUTH_PRIVATE_KEY_SOURCE_PATH:-/run/secrets/users_auth_private_key}
target_path=${AUTH_PRIVATE_KEY_PATH:?AUTH_PRIVATE_KEY_PATH is required}
target_directory=${target_path%/*}

mkdir -p "$target_directory"
install -o app -g app -m 0400 "$source_path" "$target_path"

export HOME=/home/app
export USER=app
export LOGNAME=app
exec setpriv --reuid=app --regid=app --init-groups -- "$@"
