# syntax=docker/dockerfile:1.7

FROM kong:3.9.3

COPY --chown=kong:0 config/kong.yaml /etc/kong/kong.yaml
COPY --chown=kong:0 kong/plugins/discordia-session-auth \
    /usr/local/share/lua/5.1/kong/plugins/discordia-session-auth

ENV KONG_DATABASE=off \
    KONG_DECLARATIVE_CONFIG=/etc/kong/kong.yaml \
    KONG_PLUGINS=bundled,discordia-session-auth \
    KONG_ADMIN_LISTEN=off \
    KONG_STATUS_LISTEN=0.0.0.0:8100 \
    KONG_PROXY_ACCESS_LOG=/dev/stdout \
    KONG_PROXY_ERROR_LOG=/dev/stderr \
    KONG_STATUS_ACCESS_LOG=off \
    KONG_NGINX_WORKER_PROCESSES=auto

USER kong

EXPOSE 8000 8100
