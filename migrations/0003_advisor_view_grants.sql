-- Grant the read-only advisor role access to safe views only. The role is
-- created by the Postgres entrypoint (infra/postgres-init/01-advisor-role.sql)
-- before the app runs migrations. If the role does not exist (for example in
-- local PGlite development), this migration is a no-op.

DO $$
DECLARE
  advisor_role text := 'harbor_advisor';
  view_name text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = advisor_role) THEN
    EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), advisor_role);
    EXECUTE format('GRANT USAGE ON SCHEMA public TO %I', advisor_role);
    -- Start from no object privileges, then grant only the safe views. This
    -- removes any broad grants that may exist on an older Harbor database.
    EXECUTE format('REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM %I', advisor_role);
    EXECUTE format('REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM %I', advisor_role);
    EXECUTE format('REVOKE CREATE ON SCHEMA public FROM %I', advisor_role);
    FOR view_name IN
      SELECT c.relname
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public'
         AND c.relkind = 'v'
         AND c.relname LIKE 'advisor_%'
    LOOP
      EXECUTE format('GRANT SELECT ON public.%I TO %I', view_name, advisor_role);
    END LOOP;
  END IF;
END
$$;
