#!/bin/sh

set -eu

config_source=/etc/kong/kong.yaml
config_rendered=/tmp/discordia-kong.yaml

normalize_url() {
    value=$1
    while [ "${value%/}" != "$value" ]; do
        value=${value%/}
    done
    printf '%s' "$value"
}

require_production_value() {
    name=$1
    value=$2
    if [ -z "$value" ]; then
        echo "Missing required production setting: $name" >&2
        exit 1
    fi
}

if [ "${DISCORDIA_ENVIRONMENT:-}" = "production" ] || [ "${RENDER:-}" = "true" ]; then
    require_production_value DISCORDIA_USERS_BASE_URL "${DISCORDIA_USERS_BASE_URL:-}"
    require_production_value DISCORDIA_SERVERS_BASE_URL "${DISCORDIA_SERVERS_BASE_URL:-}"
    require_production_value DISCORDIA_COMMUNICATIONS_BASE_URL "${DISCORDIA_COMMUNICATIONS_BASE_URL:-}"
    require_production_value DISCORDIA_NOTIFICATIONS_BASE_URL "${DISCORDIA_NOTIFICATIONS_BASE_URL:-}"
    require_production_value DISCORDIA_AUTH_PUBLIC_KEY_PATH "${DISCORDIA_AUTH_PUBLIC_KEY_PATH:-}"
    require_production_value DISCORDIA_AUTH_KEY_ID "${DISCORDIA_AUTH_KEY_ID:-}"
    require_production_value DISCORDIA_CORS_ORIGINS "${DISCORDIA_CORS_ORIGINS:-}"
    require_production_value DISCORDIA_BACKEND_SERVICE_CREDENTIAL "${DISCORDIA_BACKEND_SERVICE_CREDENTIAL:-}"
fi

users_base_url=$(normalize_url "${DISCORDIA_USERS_BASE_URL:-http://users:8000}")
servers_base_url=$(normalize_url "${DISCORDIA_SERVERS_BASE_URL:-http://servers:8000}")
communications_base_url=$(normalize_url "${DISCORDIA_COMMUNICATIONS_BASE_URL:-http://communications:8000}")
notifications_base_url=$(normalize_url "${DISCORDIA_NOTIFICATIONS_BASE_URL:-http://notifications:8080}")
public_key_path=${DISCORDIA_AUTH_PUBLIC_KEY_PATH:-/run/secrets/users_auth_public_key}
auth_key_id=${DISCORDIA_AUTH_KEY_ID:-discordia-local-1}
cors_origins=${DISCORDIA_CORS_ORIGINS:-http://localhost:8081,http://127.0.0.1:8081,http://localhost:5173,http://127.0.0.1:5173,http://localhost:18007,http://127.0.0.1:18007,http://localhost:18008,http://127.0.0.1:18008}
communications_service_url=http://communications-upstream
strip_communications_upstream=false
if [ "$communications_base_url" != "http://communications:8000" ]; then
    communications_service_url=$communications_base_url
    strip_communications_upstream=true
fi

cors_file=$(mktemp /tmp/discordia-cors.XXXXXX)
trap 'rm -f "$cors_file" "$config_rendered" "${config_rendered}.tmp"' EXIT

printf '%s\n' "$cors_origins" | tr ',' '\n' | while IFS= read -r origin; do
    origin=$(printf '%s' "$origin" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')
    if [ -n "$origin" ]; then
        printf '        - %s\n' "$origin"
    fi
done > "$cors_file"

if [ ! -s "$cors_file" ]; then
    echo "DISCORDIA_CORS_ORIGINS must contain at least one origin" >&2
    exit 1
fi

sed \
    -e "s|http://users:8000|$users_base_url|g" \
    -e "s|http://servers:8000|$servers_base_url|g" \
    -e "s|http://communications:8000|$communications_base_url|g" \
    -e "s|http://communications-upstream|$communications_service_url|g" \
    -e "s|http://notifications:8080|$notifications_base_url|g" \
    -e "s|/run/secrets/users_auth_public_key|$public_key_path|g" \
    -e "s|discordia-local-1|$auth_key_id|g" \
    "$config_source" > "$config_rendered"

if [ "$strip_communications_upstream" = true ]; then
    awk '
/^upstreams:$/ { in_communications_upstreams=1; next }
in_communications_upstreams && /^services:$/ {
    in_communications_upstreams=0
    print
    next
}
!in_communications_upstreams { print }
' "$config_rendered" > "${config_rendered}.tmp"
    mv "${config_rendered}.tmp" "$config_rendered"
fi

awk -v cors_file="$cors_file" '
/        # DISCORDIA_CORS_ORIGINS_START/ {
    print
    while ((getline line < cors_file) > 0) print line
    close(cors_file)
    in_cors=1
    next
}
/        # DISCORDIA_CORS_ORIGINS_END/ {
    in_cors=0
    print
    next
}
!in_cors { print }
' "$config_rendered" > "${config_rendered}.tmp"
mv "${config_rendered}.tmp" "$config_rendered"

# Render never connects a client to this container directly: the public request
# passes Render's edge and private proxies, and the last hop is a loopback proxy in
# the instance. Without this block Kong takes that hop as the client, so every user
# shares one "per IP" rate-limit bucket. Trusting only Render's own hops and reading
# X-Forwarded-For from the right makes Kong stop at the first address Render did
# not add itself; values a client writes into the header sit further left and are
# never reached. Local Compose has no proxy in front, so the header stays untrusted
# there. The three settings can be overridden per deployment.
if [ "${RENDER:-}" = "true" ]; then
    export KONG_TRUSTED_IPS="${KONG_TRUSTED_IPS:-127.0.0.1,10.0.0.0/8}"
    export KONG_REAL_IP_HEADER="${KONG_REAL_IP_HEADER:-X-Forwarded-For}"
    export KONG_REAL_IP_RECURSIVE="${KONG_REAL_IP_RECURSIVE:-on}"
fi

export KONG_DECLARATIVE_CONFIG="$config_rendered"
export KONG_PROXY_LISTEN="0.0.0.0:${PORT:-8000}"

exec /docker-entrypoint.sh kong docker-start
