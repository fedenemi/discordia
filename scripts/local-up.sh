#!/usr/bin/env bash
set -Eeuo pipefail

# Prepare ignored local credentials once, then preserve them with their data volumes.
cd "$(dirname "$0")/.."
umask 077
datadog_local=false
if [[ ${1:-} == --datadog-local && $# == 1 ]]; then
  datadog_local=true
elif [[ $# != 0 ]]; then
  echo 'Usage: local-up.sh [--datadog-local]' >&2
  exit 1
fi

for tool in docker python3 openssl flock git; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "Missing required command: $tool" >&2
    exit 1
  fi
done

# Serialize endpoint preparation, service recreation and APK publication.
mkdir -p .local
exec 9>.local/startup.lock
if ! flock --nonblock 9; then
  echo 'Another local-up.sh is running in this checkout; wait for it to finish.' >&2
  exit 1
fi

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
import base64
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
        TOTP_ENVELOPE_KEY=base64.urlsafe_b64encode(
            secrets.token_bytes(32)
        ).decode().rstrip("="),
        MERCADOPAGO_MOCK_WEBHOOK_SECRET=secrets.token_hex(32),
        PAYPAL_MOCK_CLIENT_SECRET=secrets.token_hex(32),
        TWO_FACTOR_ENABLED="true",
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

python3 scripts/support/local-network.py "$PWD"
# Use the just-validated configuration even if the caller inherited an old list.
export COMPOSE_FILE COMPOSE_PATH_SEPARATOR
COMPOSE_FILE="$(sed -n 's/^COMPOSE_FILE=//p' .env | tail -n 1 | tr -d '\r')"
COMPOSE_PATH_SEPARATOR="$(sed -n 's/^COMPOSE_PATH_SEPARATOR=//p' .env | tail -n 1 | tr -d '\r')"

# Keep this opt-in invocation-local; the network preparer preserves user overlays.
# Never replace a real Datadog key or persist the emulator overlay in .env.
if [[ $datadog_local == true ]]; then
  export DATADOG_LOCAL_CREDENTIAL
  DATADOG_LOCAL_CREDENTIAL="$(python3 scripts/support/prepare-datadog-local.py .local/datadog-credential)"
  COMPOSE_FILE="$COMPOSE_FILE$COMPOSE_PATH_SEPARATOR$PWD/compose.datadog-local.yaml"
  export COMPOSE_PROFILES="${COMPOSE_PROFILES:+$COMPOSE_PROFILES,}datadog-local"
else
  # A previous opt-in may have left this one optional container running.
  project_name=$(docker compose config --format json | python3 -c 'import json,sys; print(json.load(sys.stdin)["name"])')
  emulator_id=$(docker ps --all --quiet --filter "label=com.docker.compose.project=$project_name" \
    --filter label=com.docker.compose.service=datadog-emulator)
  if [[ -n "$emulator_id" ]]; then
    docker stop "$emulator_id" >/dev/null
  fi
fi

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
# Build each selected context directly. Desktop Bake otherwise requires extra
# filesystem entitlements for sibling repositories and worktree contexts.
COMPOSE_BAKE=false docker compose --progress quiet up -d --build --wait

# The effective Web context also owns the native client. Resolve it privately;
# never print the full expanded Compose model, which contains local credentials.
app_context="$(docker compose config --format json | python3 -c 'import json,sys; print(json.load(sys.stdin)["services"]["web"]["build"]["context"])')"
gateway_url="$(python3 -c 'import json; print(json.load(open(".local/network-state.json"))["mobile_api"])')"
if [[ ! -f "$app_context/apps/mobile/Dockerfile.local" ]]; then
  echo 'The selected App checkout lacks the local Android builder. Select an App source context containing the local Android builder.' >&2
  exit 1
fi
# Optional Firebase Android configuration enables push in the testing APK. The
# file goes to BuildKit only as a secret, never as a build argument or context
# file; its SHA-256 is the non-secret cache key the builder checks it against.
if [[ ${GOOGLE_SERVICES_JSON+x} ]]; then
  google_services_json="$GOOGLE_SERVICES_JSON"
else
  google_services_json="$(sed -n 's/^GOOGLE_SERVICES_JSON=//p' .env | tail -n 1 | tr -d '\r')"
fi
firebase_build_args=()
if [[ -n "$google_services_json" ]]; then
  if [[ ! -f "$google_services_json" || ! -r "$google_services_json" ]]; then
    echo 'GOOGLE_SERVICES_JSON must be a readable google-services.json path; leave it empty to build without push.' >&2
    exit 1
  fi
  firebase_build_args=(
    --secret "id=google_services,src=$google_services_json"
    --build-arg "GOOGLE_SERVICES_SHA256=$(sha256sum -- "$google_services_json" | cut -d ' ' -f 1)"
  )
fi
apk_staging="$(mktemp -d "$PWD/.local/android-build.XXXXXX")"
trap 'rm -rf -- "$apk_staging"' EXIT
docker buildx build --file "$app_context/apps/mobile/Dockerfile.local" \
  ${firebase_build_args[@]+"${firebase_build_args[@]}"} \
  --build-arg "EXPO_PUBLIC_API_BASE_URL=$gateway_url" \
  --build-arg "APP_SOURCE_REVISION=$(git -C "$app_context" rev-parse HEAD)" \
  --build-arg "APP_SOURCE_DIRTY=$(test -z "$(git -C "$app_context" status --porcelain)" && echo false || echo true)" \
  --output "type=local,dest=$apk_staging" "$app_context"
test -s "$apk_staging/discordia-local.apk"
mkdir -p .local/android
mv -- "$apk_staging/discordia-local.apk" .local/android/discordia-local.apk
mv -- "$apk_staging/build-info.json" .local/android/build-info.json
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
python3 - <<'PY'
import json
from pathlib import Path
from subprocess import check_output

state = json.loads(Path(".local/network-state.json").read_text())
print(f"\nWeb: {state['web']}\nGateway: {state['gateway']}\nAndroid API: {state['mobile_api']}\nLocal images: {state['cdn']}")
settings = dict(line.split("=", 1) for line in Path(".env").read_text().splitlines() if "=" in line and not line.startswith("#"))
print(f"Mailpit: http://127.0.0.1:{settings.get('MAILPIT_UI_HOST_PORT', '8025')}")
apk = str(Path(".local/android/discordia-local.apk").resolve())
if "microsoft" in Path("/proc/sys/kernel/osrelease").read_text().lower():
    apk = check_output(["wslpath", "-w", apk], text=True).strip()
print(f"Android testing APK: {apk}")
build_info = json.loads(Path(".local/android/build-info.json").read_text())
push = "enabled" if build_info.get("push_notifications") else "disabled (set GOOGLE_SERVICES_JSON to enable)"
print(f"Android push notifications: {push}")
print("Copy the APK to your phone and install it; Metro is not required.")
print("Rerun this command and reinstall after App source changes.")
print("The APK connects directly to the PC IPv4 address shown above; USB forwarding is not required.")
print("Rebuild and reinstall the APK after the PC IPv4 address or configured ports change.")
PY
