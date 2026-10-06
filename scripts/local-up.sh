#!/usr/bin/env bash
set -Eeuo pipefail

# Prepare ignored local credentials once, then preserve them with their data volumes.
cd "$(dirname "$0")/.."
umask 077

for tool in docker python3 openssl; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "Missing required command: $tool" >&2
    exit 1
  fi
done

# Docker Desktop integration can replace WSL's Docker socket while the native
# daemon still owns this stack's published ports and persistent volumes.
if [[ "$(docker info --format '{{.Name}}')" == "docker-desktop" ]] &&
   command -v systemctl >/dev/null 2>&1 &&
   systemctl is-active --quiet docker.service &&
   command -v pgrep >/dev/null 2>&1 &&
   pgrep -f '^/usr/bin/docker-proxy .* -host-port (55436|18008|18009)( |$)' >/dev/null; then
  cat >&2 <<'EOF'
Docker Desktop is selected, but WSL's native Docker daemon already owns Discordia ports.
The two engines have separate containers and volumes. To run this stack in Docker
Desktop, stop and disable the native daemon, then restart Desktop. In PowerShell:
  wsl -u root systemctl disable --now docker.service docker.socket
  docker desktop restart
Then rerun bash scripts/local-up.sh. See README.md, Docker engine conflict.
EOF
  exit 1
fi

python3 - <<'PY'
from pathlib import Path
import hashlib
import os
import secrets

environment = Path(".env")
if not environment.exists():
    checkout_id = hashlib.sha256(str(Path.cwd().resolve()).encode()).hexdigest()[:12]
    secret_directory = Path.home() / ".local" / "share" / "discordia-local" / checkout_id
    values = {
        name: secrets.token_hex(32)
        for name in (
            "USERS_DATABASE_ADMIN_PASSWORD",
            "USERS_DATABASE_MIGRATION_PASSWORD",
            "USERS_DATABASE_PASSWORD",
            "SERVERS_DATABASE_ADMIN_PASSWORD",
            "SERVERS_DATABASE_MIGRATION_PASSWORD",
            "SERVERS_DATABASE_PASSWORD",
            "NOTIFICATIONS_DATABASE_ADMIN_PASSWORD",
            "NOTIFICATIONS_DATABASE_MIGRATION_PASSWORD",
            "NOTIFICATIONS_DATABASE_PASSWORD",
            "COMMUNICATIONS_MONGODB_ADMIN_PASSWORD",
            "COMMUNICATIONS_MONGODB_MIGRATION_PASSWORD",
            "COMMUNICATIONS_MONGODB_PASSWORD",
            "RABBITMQ_PASSWORD",
            "INTERNAL_SERVICE_CREDENTIAL",
        )
    }
    values.update(
        USERS_AUTH_PRIVATE_KEY_PATH=str(secret_directory / "users" / "private.pem"),
        USERS_AUTH_PUBLIC_KEY_PATH=str(secret_directory / "users" / "public.pem"),
        COMMUNICATIONS_MONGODB_KEYFILE_PATH=str(secret_directory / "communications.key"),
        RECOVERY_ENVELOPE_KEY=secrets.token_urlsafe(32),
        USERS_RECOVERY_ENABLED="true",
        USERS_RECOVERY_PUBLISHER_ENABLED="true",
        NOTIFICATIONS_RECOVERY_EMAIL_ENABLED="true",
        NOTIFICATIONS_CHANNEL_READ_ENABLED="true",
        NOTIFICATIONS_CHANNEL_UNREAD_ENABLED="true",
        NOTIFICATIONS_UNREAD_LIVE_ENABLED="false",
    )
    lines = Path(".env.example").read_text(encoding="utf-8").splitlines()
    found = set()
    for index, line in enumerate(lines):
        name, separator, _ = line.partition("=")
        if separator and name in values:
            lines[index] = f"{name}={values[name]}"
            found.add(name)
    if found != values.keys():
        raise SystemExit("The local environment template is missing a required setting.")
    descriptor = os.open(environment, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "w", encoding="utf-8") as output:
        output.write("\n".join(lines) + "\n")
    print("Created ignored .env with unique local credentials and enabled local flows.")
else:
    settings = dict(
        line.split("=", 1)
        for line in environment.read_text(encoding="utf-8").splitlines()
        if line and not line.startswith("#") and "=" in line
    )
    required = (
        "USERS_DATABASE_ADMIN_PASSWORD",
        "USERS_DATABASE_MIGRATION_PASSWORD",
        "USERS_DATABASE_PASSWORD",
        "SERVERS_DATABASE_ADMIN_PASSWORD",
        "SERVERS_DATABASE_MIGRATION_PASSWORD",
        "SERVERS_DATABASE_PASSWORD",
        "NOTIFICATIONS_DATABASE_ADMIN_PASSWORD",
        "NOTIFICATIONS_DATABASE_MIGRATION_PASSWORD",
        "NOTIFICATIONS_DATABASE_PASSWORD",
        "COMMUNICATIONS_MONGODB_ADMIN_PASSWORD",
        "COMMUNICATIONS_MONGODB_MIGRATION_PASSWORD",
        "COMMUNICATIONS_MONGODB_PASSWORD",
        "RABBITMQ_PASSWORD",
        "INTERNAL_SERVICE_CREDENTIAL",
    )
    if any(not settings.get(name) or settings[name].startswith("replace-with-") for name in required):
        raise SystemExit("Existing .env has a missing or example credential; update it before starting.")
    print("Using existing ignored .env without changing its credentials or switches.")
PY

users_private_path="$(sed -n 's/^USERS_AUTH_PRIVATE_KEY_PATH=//p' .env | tr -d '\r')"
users_public_path="$(sed -n 's/^USERS_AUTH_PUBLIC_KEY_PATH=//p' .env | tr -d '\r')"
mongodb_keyfile_path="$(sed -n 's/^COMMUNICATIONS_MONGODB_KEYFILE_PATH=//p' .env | tr -d '\r')"
if [[ -z "$users_private_path" || -z "$users_public_path" ||
      -z "$mongodb_keyfile_path" ||
      "$(dirname "$users_private_path")" != "$(dirname "$users_public_path")" ||
      "$(basename "$users_private_path")" != "private.pem" ||
      "$(basename "$users_public_path")" != "public.pem" ]]; then
  echo "The configured local key paths are incomplete or inconsistent." >&2
  exit 1
fi
bash scripts/prepare-users-auth-keypair.sh generate "$(dirname "$users_private_path")"
bash database-init/mongodb/prepare-keyfile.sh generate "$mongodb_keyfile_path"

for volume in \
  discordia-local_users_postgres_data \
  discordia-local_servers_postgres_data \
  discordia-local_notifications_postgres_data \
  discordia-local_communications_mongodb_data \
  discordia-local_rabbitmq_data \
  discordia-local_cdn_data; do
  if ! docker volume inspect "$volume" >/dev/null 2>&1; then
    docker volume create "$volume" >/dev/null
  fi
done

docker compose config --quiet
docker compose --progress quiet up -d --build --wait
if [[ ${NOTIFICATIONS_UNREAD_LIVE_ENABLED+x} ]]; then
  live_unread_enabled="$NOTIFICATIONS_UNREAD_LIVE_ENABLED"
else
  live_unread_enabled="$(sed -n 's/^NOTIFICATIONS_UNREAD_LIVE_ENABLED=//p' .env | tail -n 1 | tr -d '\r')"
fi
if [[ -z "$live_unread_enabled" ]]; then
  live_unread_enabled=false
fi
printf '\nLive unread publication gate: %s\n' "$live_unread_enabled"
if [[ "$live_unread_enabled" != true ]]; then
  printf 'Opt in with NOTIFICATIONS_UNREAD_LIVE_ENABLED=true only after the compatible runtime revisions and isolated assertion are ready.\n'
fi
printf '\nWeb: http://127.0.0.1:18008\nMailpit: http://127.0.0.1:8025\nLocal avatars: http://127.0.0.1:18009\n'
