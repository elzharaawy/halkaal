-- Pay runs (phase 6 slice 7): tenant isolation; a run's status only moves forward (exported, imported, posted) and only
-- its status and posting columns change; lines, imports and results are insert-only, and nothing is added to a posted
-- run. Plus the Payroll admin role for existing organisations and the payroll accounts for existing charts.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['pay_runs', 'pay_run_lines', 'pay_run_imports', 'pay_run_results']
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
GRANT SELECT, INSERT, UPDATE ON "pay_runs" TO tably_app;--> statement-breakpoint
REVOKE DELETE ON "pay_runs" FROM tably_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "pay_run_lines", "pay_run_imports", "pay_run_results" TO tably_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "pay_run_lines", "pay_run_imports", "pay_run_results" FROM tably_app;--> statement-breakpoint

CREATE FUNCTION pay_runs_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  DECLARE
    rank_old int;
    rank_new int;
  BEGIN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'a pay run is never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    rank_old := array_position(ARRAY['exported', 'imported', 'posted'], OLD.status);
    rank_new := array_position(ARRAY['exported', 'imported', 'posted'], NEW.status);
    IF OLD.status = 'posted' OR rank_new < rank_old
       OR (to_jsonb(NEW) - ARRAY['status', 'posted_by_name', 'posted_at'])
          <> (to_jsonb(OLD) - ARRAY['status', 'posted_by_name', 'posted_at']) THEN
      RAISE EXCEPTION 'a pay run only moves forward, and a posted one never changes' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END
  $$;--> statement-breakpoint
CREATE TRIGGER pay_runs_guard BEFORE UPDATE OR DELETE ON "pay_runs"
  FOR EACH ROW EXECUTE FUNCTION pay_runs_guard();--> statement-breakpoint

CREATE FUNCTION pay_run_rows_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  DECLARE
    run uuid;
  BEGIN
    IF TG_OP <> 'INSERT' THEN
      RAISE EXCEPTION '% rows are never changed or deleted', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_TABLE_NAME = 'pay_run_results' THEN
      SELECT pay_run_id INTO run FROM pay_run_imports WHERE id = NEW.import_id;
    ELSE
      run := NEW.pay_run_id;
    END IF;
    IF EXISTS (SELECT 1 FROM pay_runs WHERE id = run AND status = 'posted') THEN
      RAISE EXCEPTION 'PAY_RUN_POSTED: the pay run is in the books' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END
  $$;--> statement-breakpoint
CREATE TRIGGER pay_run_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON "pay_run_lines"
  FOR EACH ROW EXECUTE FUNCTION pay_run_rows_guard();--> statement-breakpoint
CREATE TRIGGER pay_run_imports_guard BEFORE INSERT OR UPDATE OR DELETE ON "pay_run_imports"
  FOR EACH ROW EXECUTE FUNCTION pay_run_rows_guard();--> statement-breakpoint
CREATE TRIGGER pay_run_results_guard BEFORE INSERT OR UPDATE OR DELETE ON "pay_run_results"
  FOR EACH ROW EXECUTE FUNCTION pay_run_rows_guard();--> statement-breakpoint

-- Payroll admin: runs payroll, approves time and plans the rota (the seed writes it for new organisations).
INSERT INTO "roles" ("org_id", "key", "name", "permissions", "is_system")
SELECT o."id", 'payroll_admin', 'Payroll admin',
  ARRAY['payroll:run', 'time:approve', 'staff:schedule', 'reports:read'], true
FROM "organisations" o
ON CONFLICT ("org_id", "key") DO NOTHING;--> statement-breakpoint

-- Payroll accounts for every business that already has a chart (it has 1000).
INSERT INTO "accounts" ("org_id", "business_id", "code", "name", "type", "currency")
SELECT a."org_id", a."business_id", v."code", v."name", v."type"::account_type, a."currency"
FROM "accounts" a
CROSS JOIN (VALUES
  ('2410', 'Payroll taxes payable', 'liability'),
  ('2420', 'Payroll deductions payable', 'liability'),
  ('7000', 'Wages and salaries', 'expense'),
  ('7010', 'Employer payroll taxes', 'expense'),
  ('7020', 'Employee benefits', 'expense')
) AS v("code", "name", "type")
WHERE a."code" = '1000'
ON CONFLICT ("business_id", "code") DO NOTHING;
