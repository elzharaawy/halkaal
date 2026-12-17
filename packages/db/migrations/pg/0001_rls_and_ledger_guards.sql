-- Tenant isolation (row-level security), runtime role grants, auth lookup functions and
-- ledger guarantees. Hand-written: Drizzle generates tables, this file holds the rules.
--
-- Roles:
--   tably_owner  owns the schema and runs migrations. Must be superuser or have BYPASSRLS,
--                because FORCE ROW LEVEL SECURITY applies RLS to table owners too.
--   tably_app    the API's runtime role: no superuser, no BYPASSRLS. Created here if missing
--                (local Docker / CI create it with a password in infra/postgres/init.sql).

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tably_app') THEN
    CREATE ROLE tably_app NOLOGIN NOSUPERUSER NOBYPASSRLS;
  END IF;
END
$$;--> statement-breakpoint

GRANT USAGE ON SCHEMA public TO tably_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO tably_app;--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO tably_app;--> statement-breakpoint

-- ─── Current tenant ─────────────────────────────────────────────────────────
-- The API sets app.org_id per transaction: select set_config('app.org_id', <uuid>, true).
-- Unset or empty means NULL, which matches no rows.
CREATE FUNCTION app_current_org_id() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.org_id', true), '')::uuid $$;--> statement-breakpoint

-- ─── Row-level security ─────────────────────────────────────────────────────
ALTER TABLE organisations ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE organisations FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON organisations
  USING (id = app_current_org_id())
  WITH CHECK (id = app_current_org_id());--> statement-breakpoint

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'businesses', 'locations', 'roles', 'memberships', 'devices',
    'accounts', 'journal_entries', 'journal_lines'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id())',
      t
    );
  END LOOP;
END
$$;--> statement-breakpoint

-- users and sessions are global identity tables (no tenant data) and have no RLS.

-- ─── Auth lookups (before a tenant is known) ────────────────────────────────
-- Narrow SECURITY DEFINER functions are the only way the app role reads across tenants.

CREATE FUNCTION auth_user_memberships(p_user_id uuid)
  RETURNS TABLE (
    membership_id uuid,
    org_id uuid,
    org_name text,
    business_id uuid,
    location_id uuid,
    role_key text,
    role_name text,
    permissions text[]
  )
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT m.id, m.org_id, o.name, m.business_id, m.location_id, r.key, r.name, r.permissions
    FROM memberships m
    JOIN organisations o ON o.id = m.org_id
    JOIN roles r ON r.id = m.role_id AND r.org_id = m.org_id
    WHERE m.user_id = p_user_id AND m.is_active
    ORDER BY o.name, m.id
  $$;--> statement-breakpoint

CREATE FUNCTION auth_device_by_token_hash(p_token_hash text)
  RETURNS TABLE (device_id uuid, device_name text, org_id uuid, business_id uuid, location_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT d.id, d.name, d.org_id, d.business_id, d.location_id
    FROM devices d
    WHERE d.token_hash = p_token_hash AND d.revoked_at IS NULL
  $$;--> statement-breakpoint

REVOKE ALL ON FUNCTION auth_user_memberships(uuid) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION auth_device_by_token_hash(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION auth_user_memberships(uuid) TO tably_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION auth_device_by_token_hash(text) TO tably_app;--> statement-breakpoint

-- ─── Ledger: every entry balances ───────────────────────────────────────────
-- Checked at COMMIT (deferred), once all lines of the entry have been written.
CREATE FUNCTION ledger_assert_entry_balanced(p_entry_id uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_lines int;
    v_debit bigint;
    v_credit bigint;
  BEGIN
    -- The entry may have been rolled back to a savepoint; nothing to check then.
    IF NOT EXISTS (SELECT 1 FROM journal_entries WHERE id = p_entry_id) THEN
      RETURN;
    END IF;
    SELECT count(*), coalesce(sum(debit_minor), 0), coalesce(sum(credit_minor), 0)
      INTO v_lines, v_debit, v_credit
      FROM journal_lines WHERE entry_id = p_entry_id;
    IF v_lines < 2 THEN
      RAISE EXCEPTION 'journal entry % has fewer than two lines', p_entry_id
        USING ERRCODE = 'check_violation';
    END IF;
    IF v_debit <> v_credit THEN
      RAISE EXCEPTION 'journal entry % is unbalanced: debits % <> credits %', p_entry_id, v_debit, v_credit
        USING ERRCODE = 'check_violation';
    END IF;
  END
  $$;--> statement-breakpoint

CREATE FUNCTION ledger_check_entry() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    PERFORM ledger_assert_entry_balanced(NEW.id);
    RETURN NULL;
  END
  $$;--> statement-breakpoint

CREATE FUNCTION ledger_check_line() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    PERFORM ledger_assert_entry_balanced(NEW.entry_id);
    RETURN NULL;
  END
  $$;--> statement-breakpoint

CREATE CONSTRAINT TRIGGER journal_entries_balanced
  AFTER INSERT ON journal_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ledger_check_entry();--> statement-breakpoint

CREATE CONSTRAINT TRIGGER journal_lines_balanced
  AFTER INSERT ON journal_lines
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ledger_check_line();--> statement-breakpoint

-- ─── Ledger: posted entries are immutable ───────────────────────────────────
-- Corrections are made by posting a reversing entry.
REVOKE UPDATE, DELETE ON journal_entries, journal_lines FROM tably_app;--> statement-breakpoint

CREATE FUNCTION ledger_forbid_mutation() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    RAISE EXCEPTION '% rows are immutable: post a reversing entry instead', TG_TABLE_NAME
      USING ERRCODE = 'insufficient_privilege';
  END
  $$;--> statement-breakpoint

CREATE TRIGGER journal_entries_immutable
  BEFORE UPDATE OR DELETE ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION ledger_forbid_mutation();--> statement-breakpoint

CREATE TRIGGER journal_lines_immutable
  BEFORE UPDATE OR DELETE ON journal_lines
  FOR EACH ROW EXECUTE FUNCTION ledger_forbid_mutation();
