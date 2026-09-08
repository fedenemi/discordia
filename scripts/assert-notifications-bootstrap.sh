#!/usr/bin/env bash
set -Eeuo pipefail

env_file=${1:?usage: assert-notifications-bootstrap.sh ENV_FILE COMPOSE_FILE}
compose_file=${2:?usage: assert-notifications-bootstrap.sh ENV_FILE COMPOSE_FILE}
compose=(docker compose --env-file "$env_file" -f "$compose_file")

"${compose[@]}" exec -T notifications-db-test bash -s <<'CONTAINER_SCRIPT'
set -Eeuo pipefail

admin_psql() {
  PGPASSWORD="$POSTGRES_PASSWORD" psql \
    --username "$POSTGRES_USER" \
    --dbname "$POSTGRES_DB" \
    --no-password \
    --set=ON_ERROR_STOP=1 \
    "$@"
}

migration_psql() {
  PGPASSWORD="$MIGRATION_DATABASE_PASSWORD" psql \
    --username "$MIGRATION_DATABASE_USER" \
    --dbname "$POSTGRES_DB" \
    --no-password \
    --set=ON_ERROR_STOP=1 \
    "$@"
}

admin_psql \
  --set=app_user="$APP_DATABASE_USER" \
  --set=app_password="$APP_DATABASE_PASSWORD" \
  --set=migration_user="$MIGRATION_DATABASE_USER" \
  --set=migration_password="$MIGRATION_DATABASE_PASSWORD" <<'SQL'
SELECT format(
  'CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',
  :'app_user',
  :'app_password'
)
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = :'app_user') \gexec

SELECT format(
  'CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',
  :'migration_user',
  :'migration_password'
)
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = :'migration_user') \gexec

SQL

admin_psql \
  --set=database_name="$POSTGRES_DB" \
  --set=migration_user="$MIGRATION_DATABASE_USER" \
  --set=app_user="$APP_DATABASE_USER" <<'SQL'
SELECT format('GRANT CONNECT, TEMPORARY ON DATABASE %I TO %I', :'database_name', :'migration_user')
\gexec
SELECT format('GRANT USAGE, CREATE ON SCHEMA public TO %I', :'migration_user') \gexec
SQL

migration_psql --set=app_user="$APP_DATABASE_USER" <<'SQL'
CREATE TABLE public.flyway_schema_history (
  installed_rank integer NOT NULL,
  version varchar(50),
  description varchar(200) NOT NULL,
  type varchar(20) NOT NULL,
  script varchar(1000) NOT NULL,
  checksum integer,
  installed_by varchar(100) NOT NULL,
  installed_on timestamp without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
  execution_time integer NOT NULL,
  success boolean NOT NULL,
  CONSTRAINT flyway_schema_history_pk PRIMARY KEY (installed_rank)
);
INSERT INTO public.flyway_schema_history(
  installed_rank, version, description, type, script, installed_by, execution_time, success
) VALUES (1, '1', 'notification schema', 'SQL', 'V1__notification_schema.sql', current_user, 1, true);

SELECT format('GRANT INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.flyway_schema_history TO %I', :'app_user') \gexec

CREATE TABLE public.notifications_retained_fixture (
  id integer PRIMARY KEY,
  marker text NOT NULL
);
INSERT INTO public.notifications_retained_fixture(id, marker) VALUES (1, 'retained');
SQL
CONTAINER_SCRIPT

"${compose[@]}" run --rm notifications-db-bootstrap-test
"${compose[@]}" run --rm notifications-db-bootstrap-test

"${compose[@]}" exec -T notifications-db-test bash -s <<'CONTAINER_SCRIPT'
set -Eeuo pipefail

admin_psql() {
  PGPASSWORD="$POSTGRES_PASSWORD" psql \
    --username "$POSTGRES_USER" \
    --dbname "$POSTGRES_DB" \
    --no-password \
    --set=ON_ERROR_STOP=1 \
    "$@"
}

runtime_psql() {
  PGPASSWORD="$APP_DATABASE_PASSWORD" psql \
    --username "$APP_DATABASE_USER" \
    --dbname "$POSTGRES_DB" \
    --no-password \
    --set=ON_ERROR_STOP=1 \
    "$@"
}

admin_psql \
  --set=migration_user="$MIGRATION_DATABASE_USER" \
  --set=database_name="$POSTGRES_DB" \
  --tuples-only --no-align \
  --command="SELECT (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = 'public.flyway_schema_history'::regclass) = :'migration_user' AND (SELECT count(*) FROM public.flyway_schema_history) = 1 AND (SELECT marker FROM public.notifications_retained_fixture WHERE id = 1) = 'retained'" | grep --quiet --fixed-strings t

runtime_psql --tuples-only --no-align --command="SELECT has_table_privilege(current_user, 'public.flyway_schema_history', 'SELECT') AND NOT has_table_privilege(current_user, 'public.flyway_schema_history', 'INSERT') AND NOT has_table_privilege(current_user, 'public.flyway_schema_history', 'UPDATE') AND NOT has_table_privilege(current_user, 'public.flyway_schema_history', 'DELETE') AND NOT has_table_privilege(current_user, 'public.flyway_schema_history', 'TRUNCATE')" | grep --quiet --fixed-strings t
runtime_psql --tuples-only --no-align --command='SELECT count(*) FROM public.flyway_schema_history' | grep --quiet --fixed-strings 1

if runtime_psql --command='INSERT INTO public.flyway_schema_history SELECT * FROM public.flyway_schema_history WHERE false' >/dev/null 2>&1; then
  echo 'Runtime history INSERT privilege was not removed.' >&2
  exit 1
fi
if runtime_psql --command='UPDATE public.flyway_schema_history SET success = success WHERE false' >/dev/null 2>&1; then
  echo 'Runtime history UPDATE privilege was not removed.' >&2
  exit 1
fi
if runtime_psql --command='DELETE FROM public.flyway_schema_history WHERE false' >/dev/null 2>&1; then
  echo 'Runtime history DELETE privilege was not removed.' >&2
  exit 1
fi
if runtime_psql --command='TRUNCATE TABLE public.flyway_schema_history' >/dev/null 2>&1; then
  echo 'Runtime history TRUNCATE privilege was not removed.' >&2
  exit 1
fi

admin_psql \
  --set=migration_user="$MIGRATION_DATABASE_USER" \
  --tuples-only --no-align \
  --command="SELECT (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = 'public.notifications_retained_fixture'::regclass) = :'migration_user'" | grep --quiet --fixed-strings t
CONTAINER_SCRIPT

echo 'Notifications bootstrap idempotence assertions passed.'
