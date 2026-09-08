#!/bin/bash
set -Eeuo pipefail

required_variables=(
  POSTGRES_DB
  POSTGRES_USER
  POSTGRES_PASSWORD
  APP_DATABASE_USER
  APP_DATABASE_PASSWORD
  MIGRATION_DATABASE_USER
  MIGRATION_DATABASE_PASSWORD
)

for variable in "${required_variables[@]}"; do
  if [[ -z "${!variable:-}" ]]; then
    echo "Required database bootstrap variable is missing: ${variable}" >&2
    exit 1
  fi
done

if [[ "$POSTGRES_USER" == "$APP_DATABASE_USER" ||
      "$POSTGRES_USER" == "$MIGRATION_DATABASE_USER" ||
      "$APP_DATABASE_USER" == "$MIGRATION_DATABASE_USER" ]]; then
  echo "Administrator, migration, and runtime database roles must be distinct." >&2
  exit 1
fi

postgres_host_arguments=()
if [[ -n "${POSTGRES_HOST:-}" ]]; then
  postgres_host_arguments+=(--host "$POSTGRES_HOST" --port "${POSTGRES_PORT:-5432}")
fi

export PGCONNECT_TIMEOUT="${POSTGRES_CONNECT_TIMEOUT_SECONDS:-5}"
export PGOPTIONS="-c statement_timeout=${POSTGRES_STATEMENT_TIMEOUT_MS:-5000} -c lock_timeout=${POSTGRES_LOCK_TIMEOUT_MS:-2000}"

roles=("$APP_DATABASE_USER" "$MIGRATION_DATABASE_USER")
passwords=("$APP_DATABASE_PASSWORD" "$MIGRATION_DATABASE_PASSWORD")

if [[ -n "${POSTGRES_HOST:-}" ]]; then
  for index in "${!roles[@]}"; do
    role_exists="$(
      PGPASSWORD="$POSTGRES_PASSWORD" psql \
        "${postgres_host_arguments[@]}" \
        --username "$POSTGRES_USER" \
        --dbname "$POSTGRES_DB" \
        --no-password \
        --tuples-only \
        --no-align \
        --set=ON_ERROR_STOP=1 \
        --set=service_role="${roles[$index]}" <<'SQL'
SELECT EXISTS (SELECT FROM pg_roles WHERE rolname = :'service_role');
SQL
    )"
    if [[ "$role_exists" == "t" ]]; then
      PGPASSWORD="${passwords[$index]}" psql \
        "${postgres_host_arguments[@]}" \
        --username "${roles[$index]}" \
        --dbname "$POSTGRES_DB" \
        --no-password \
        --set=ON_ERROR_STOP=1 \
        --command='SELECT 1' >/dev/null
    fi
  done
fi

PGPASSWORD="$POSTGRES_PASSWORD" psql \
  "${postgres_host_arguments[@]}" \
  --username "$POSTGRES_USER" \
  --dbname "$POSTGRES_DB" \
  --no-password \
  --set=ON_ERROR_STOP=1 \
  --set=database_name="$POSTGRES_DB" \
  --set=admin_user="$POSTGRES_USER" \
  --set=runtime_user="$APP_DATABASE_USER" \
  --set=runtime_password="$APP_DATABASE_PASSWORD" \
  --set=migration_user="$MIGRATION_DATABASE_USER" \
  --set=migration_password="$MIGRATION_DATABASE_PASSWORD" <<'SQL'
SELECT current_user = :'admin_user' AS valid_current_user \gset
\if :valid_current_user
\else
  \echo 'Database administrator identity does not match the configured administrator role.'
  SELECT 1 / 0;
\endif

SELECT pg_get_userbyid(datdba) = :'admin_user' AS valid_database_owner
FROM pg_database
WHERE datname = :'database_name' \gset
\if :valid_database_owner
\else
  \echo 'Database ownership does not match the configured administrator role.'
  SELECT 1 / 0;
\endif

SELECT EXISTS (
  SELECT 1
  FROM pg_namespace
  WHERE nspname = 'public'
    AND pg_get_userbyid(nspowner) IN (:'admin_user', 'pg_database_owner')
) AS valid_schema_owner \gset
\if :valid_schema_owner
\else
  \echo 'Schema public has an unexpected owner; refusing to take ownership.'
  SELECT 1 / 0;
\endif

SELECT NOT EXISTS (
  SELECT 1
  FROM pg_class AS object
  JOIN pg_namespace AS namespace ON namespace.oid = object.relnamespace
  WHERE namespace.nspname = 'public'
    AND object.relkind IN ('r', 'p', 'S', 'v', 'm', 'f')
    AND pg_get_userbyid(object.relowner) <> :'migration_user'
) AS valid_object_owners \gset
\if :valid_object_owners
\else
  \echo 'Schema public contains an object not owned by the configured migration role; refusing to reassign it.'
  SELECT 1 / 0;
\endif

SELECT NOT EXISTS (
  SELECT 1
  FROM pg_roles
  WHERE rolname IN (:'runtime_user', :'migration_user')
    AND NOT (
      rolcanlogin
      AND NOT rolsuper
      AND NOT rolcreatedb
      AND NOT rolcreaterole
      AND NOT rolreplication
      AND NOT rolbypassrls
    )
) AS valid_existing_role_attributes \gset
\if :valid_existing_role_attributes
\else
  \echo 'A configured service role has unexpected attributes; refusing to alter it.'
  SELECT 1 / 0;
\endif

SELECT NOT EXISTS (
  SELECT 1
  FROM pg_auth_members AS membership
  JOIN pg_roles AS member_role ON member_role.oid = membership.member
  WHERE member_role.rolname IN (:'runtime_user', :'migration_user')
) AS valid_role_memberships \gset
\if :valid_role_memberships
\else
  \echo 'A configured service role has unexpected role membership; refusing to alter it.'
  SELECT 1 / 0;
\endif

BEGIN;

SELECT format(
  'CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',
  :'runtime_user',
  :'runtime_password'
)
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = :'runtime_user') \gexec

SELECT format(
  'CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',
  :'migration_user',
  :'migration_password'
)
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = :'migration_user') \gexec

SELECT count(*) = 2 AS valid_role_attributes
FROM pg_roles
WHERE rolname IN (:'runtime_user', :'migration_user')
  AND rolcanlogin
  AND NOT rolsuper
  AND NOT rolcreatedb
  AND NOT rolcreaterole
  AND NOT rolreplication
  AND NOT rolbypassrls \gset
\if :valid_role_attributes
\else
  \echo 'A configured service role has unexpected attributes; refusing to alter it.'
  SELECT 1 / 0;
\endif

SELECT format('REVOKE CONNECT, TEMPORARY ON DATABASE %I FROM PUBLIC', :'database_name') \gexec
REVOKE ALL PRIVILEGES ON SCHEMA public FROM PUBLIC;

SELECT format('REVOKE ALL PRIVILEGES ON DATABASE %I FROM %I', :'database_name', :'runtime_user') \gexec
SELECT format('REVOKE ALL PRIVILEGES ON DATABASE %I FROM %I', :'database_name', :'migration_user') \gexec
SELECT format('REVOKE ALL PRIVILEGES ON SCHEMA public FROM %I', :'runtime_user') \gexec
SELECT format('REVOKE ALL PRIVILEGES ON SCHEMA public FROM %I', :'migration_user') \gexec

SELECT format('GRANT CONNECT ON DATABASE %I TO %I', :'database_name', :'runtime_user') \gexec
SELECT format('GRANT CONNECT, TEMPORARY ON DATABASE %I TO %I', :'database_name', :'migration_user') \gexec
SELECT format('GRANT USAGE ON SCHEMA public TO %I', :'runtime_user') \gexec
SELECT format('GRANT USAGE, CREATE ON SCHEMA public TO %I', :'migration_user') \gexec

SELECT format(
  'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL PRIVILEGES ON TABLES FROM %I',
  :'migration_user',
  :'runtime_user'
) \gexec
SELECT format(
  'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL PRIVILEGES ON SEQUENCES FROM %I',
  :'migration_user',
  :'runtime_user'
) \gexec
SELECT format(
  'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL PRIVILEGES ON FUNCTIONS FROM %I',
  :'migration_user',
  :'runtime_user'
) \gexec
SELECT format(
  'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL PRIVILEGES ON TYPES FROM %I',
  :'migration_user',
  :'runtime_user'
) \gexec

SELECT EXISTS (
  SELECT 1
  FROM pg_class AS object
  JOIN pg_namespace AS namespace ON namespace.oid = object.relnamespace
  WHERE namespace.nspname = 'public'
    AND object.relname = 'flyway_schema_history'
    AND object.relkind = 'r'
) AS history_exists \gset
\if :history_exists
SELECT pg_get_userbyid(object.relowner) = :'migration_user' AS valid_history_owner
FROM pg_class AS object
JOIN pg_namespace AS namespace ON namespace.oid = object.relnamespace
WHERE namespace.nspname = 'public'
  AND object.relname = 'flyway_schema_history'
  AND object.relkind = 'r' \gset
\if :valid_history_owner
SELECT format('REVOKE ALL PRIVILEGES ON TABLE public.flyway_schema_history FROM %I', :'runtime_user') \gexec
SELECT format('GRANT SELECT ON TABLE public.flyway_schema_history TO %I', :'runtime_user') \gexec
\else
  \echo 'Flyway history is not owned by the configured migration role; refusing to alter it.'
  SELECT 1 / 0;
\endif
\endif
COMMIT;
SQL

if [[ -n "${POSTGRES_HOST:-}" ]]; then
  for index in "${!roles[@]}"; do
    PGPASSWORD="${passwords[$index]}" psql \
      --host "$POSTGRES_HOST" \
      --port "${POSTGRES_PORT:-5432}" \
      --username "${roles[$index]}" \
      --dbname "$POSTGRES_DB" \
      --no-password \
      --set=ON_ERROR_STOP=1 \
      --tuples-only \
      --command='SELECT 1' >/dev/null
  done
fi

echo "Database roles and schema privileges are valid."
