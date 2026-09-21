#!/bin/sh

set -eu

export SERVER_ADDRESS="${SERVER_ADDRESS:-0.0.0.0}"
export SERVER_PORT="${SERVER_PORT:-${PORT:-8080}}"

exec java -jar /app/application.jar "$@"
