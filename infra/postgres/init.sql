-- Runs once, on a fresh Postgres volume (and in CI before migrations).
-- tably_owner (POSTGRES_USER) owns the schema and runs migrations.
-- tably_app is the runtime role: no superuser, no BYPASSRLS, so row-level security applies.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tably_app') THEN
    CREATE ROLE tably_app LOGIN PASSWORD 'tably_app' NOSUPERUSER NOBYPASSRLS;
  END IF;
END
$$;

SELECT 'CREATE DATABASE tably_test OWNER tably_owner'
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'tably_test')\gexec
