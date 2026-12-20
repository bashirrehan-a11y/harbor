-- Create/refresh the read-only advisor role during first Postgres initialization.
-- This file is executed by the official Postgres entrypoint (via psql) only when
-- the database cluster is first created. For an existing cluster, run it once
-- manually:
--   docker compose exec -T db psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" \
--     --dbname "$POSTGRES_DB" -f /docker-entrypoint-initdb.d/01-advisor-role.sql
--
-- The password is taken from the db container's ADVISOR_DB_PASSWORD environment
-- variable. The app's migration 0003 grants SELECT on the advisor_* views.

\set ON_ERROR_STOP on
\getenv advisor_password ADVISOR_DB_PASSWORD

\if :{?advisor_password}
\else
  DO $guard$
  BEGIN
    RAISE EXCEPTION 'ADVISOR_DB_PASSWORD is required to create the harbor_advisor role';
  END
  $guard$;
\endif

DO $role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'harbor_advisor') THEN
    CREATE ROLE harbor_advisor LOGIN;
  END IF;
END
$role$;

ALTER ROLE harbor_advisor WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD :'advisor_password';
ALTER ROLE harbor_advisor SET default_transaction_read_only = on;
ALTER ROLE harbor_advisor SET statement_timeout = '30s';
