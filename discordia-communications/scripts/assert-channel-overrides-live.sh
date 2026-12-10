#!/usr/bin/env bash
# Reuse the real Users/Gateway/Servers/two-Communications isolation harness.
set -Eeuo pipefail
scripts=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
bash "$scripts/assert-settings-live.sh" \
  "${1:?usage: assert-channel-overrides-live.sh INFRA_DIRECTORY SERVERS_DIRECTORY}" \
  "${2:?usage: assert-channel-overrides-live.sh INFRA_DIRECTORY SERVERS_DIRECTORY}" \
  "$scripts/support/channel-overrides-live-probe.py"
