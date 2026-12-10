#!/usr/bin/env bash
# Prove owner deletion through real sessions, Gateway and both durable consumers.
set -Eeuo pipefail
umask 077

env_file=$(realpath "${1:?usage: assert-owner-server-deletion-contract.sh ENV_FILE COMPOSE_FILE}")
compose_file=$(realpath "${2:?usage: assert-owner-server-deletion-contract.sh ENV_FILE COMPOSE_FILE}")
repository=$(realpath "$(dirname "${BASH_SOURCE[0]}")/..")
infra=$(dirname "$compose_file")
temporary_directory=$(mktemp -d /tmp/discordia-owner-deletion.XXXXXX)
project="discordia-owner-deletion-${temporary_directory##*.}"
project=${project,,}
compose=()
stage=prepare

cleanup() {
  local result=$?
  if (( result != 0 )); then
    echo "Owner deletion assertion failed during: $stage" >&2
  fi
  if (( ${#compose[@]} )); then
    "${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true
    docker image rm "$project-users:test" "$project-servers:test" \
      "$project-communications:test" "$project-notifications:test" \
      "$project-gateway:test" "$project-cdn:test" >/dev/null 2>&1 || true
  fi
  if [[ "$temporary_directory" == /tmp/discordia-owner-deletion.* ]]; then
    rm -rf -- "$temporary_directory"
  fi
  return "$result"
}
trap cleanup EXIT

export USERS_AUTH_PRIVATE_KEY_PATH="$temporary_directory/keys/private.pem"
export USERS_AUTH_PUBLIC_KEY_PATH="$temporary_directory/keys/public.pem"
export COMMUNICATIONS_MONGODB_KEYFILE_PATH="$temporary_directory/communications.key"
bash "$infra/scripts/prepare-users-auth-keypair.sh" generate "$temporary_directory/keys"
bash "$infra/database-init/mongodb/prepare-keyfile.sh" generate "$temporary_directory/communications.key"
mkdir "$temporary_directory/state"
chmod 0777 "$temporary_directory/state"
docker compose --env-file "$env_file" -f "$compose_file" config --format json >"$temporary_directory/base.json"
python3 "$repository/scripts/support/owner-server-deletion-probe.py" prepare \
  "$temporary_directory/base.json" "$temporary_directory/compose.json" \
  "$repository" "$temporary_directory/state" "$project" "$infra"
compose=(docker compose --project-name "$project" -f "$temporary_directory/compose.json")
probe=("${compose[@]}" exec -T servers python /test-support/owner-server-deletion-probe.py)
mongo_probe=("${compose[@]}" exec -T communications python /test-support/owner-server-deletion-probe.py)
notifications_sql=("${compose[@]}" exec -T notifications-db-test sh -c 'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -tA')

stage=start
"${compose[@]}" build users servers communications notifications gateway cdn
"${compose[@]}" up --detach --wait users servers communications-replica gateway

stage=identity-fixtures
password_hash=$("${compose[@]}" exec -T users python -c 'from argon2 import PasswordHasher; print(PasswordHasher().hash("owner-deletion-test-only-password"))')
"${compose[@]}" exec -T users-db-test sh -c 'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -v password_hash="$1"' _ "$password_hash" <<'SQL' >/dev/null
INSERT INTO users (id,email,password_hash,status,is_staff,security_version) VALUES
('00000000-0000-4000-8000-000000000310','delete-owner@example.test', :'password_hash','active',false,1),
('00000000-0000-4000-8000-000000000311','delete-member@example.test', :'password_hash','active',false,1),
('00000000-0000-4000-8000-000000000312','delete-staff@example.test', :'password_hash','active',true,1);
INSERT INTO profiles(user_id,display_name,bio) VALUES
('00000000-0000-4000-8000-000000000310','Owner',''),
('00000000-0000-4000-8000-000000000311','Member',''),
('00000000-0000-4000-8000-000000000312','Staff','');
SQL
unset password_hash

stage=community-fixtures
"${probe[@]}" bootstrap
"${probe[@]}" fixtures
"${mongo_probe[@]}" mongo seed
"${probe[@]}" notification-sql seed | "${notifications_sql[@]}" >/dev/null
"${probe[@]}" denials

stage=broker-outage-acceptance
"${compose[@]}" stop rabbitmq-test >/dev/null
"${probe[@]}" accept
"${probe[@]}" pending

stage=durable-purge-recovery
"${compose[@]}" start rabbitmq-test >/dev/null
"${probe[@]}" recover
"${probe[@]}" completed
"${mongo_probe[@]}" mongo check
"${probe[@]}" notification-sql check | "${notifications_sql[@]}" | "${probe[@]}" assert-notifications
echo 'Owner server deletion Gateway/broker/consumer contract passed.'
