-- Expenses recorded in HQ and their receipt photos: tenant isolation, and records that never change. An expense can
-- only be undone, once (the bank records' rule); a photo is added once.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['expenses', 'expense_receipts']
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
REVOKE ALL ON "expenses", "expense_receipts" FROM tably_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "expenses" TO tably_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "expense_receipts" TO tably_app;--> statement-breakpoint
CREATE TRIGGER expenses_guard BEFORE UPDATE OR DELETE ON "expenses"
  FOR EACH ROW EXECUTE FUNCTION bank_records_guard();--> statement-breakpoint
CREATE FUNCTION expense_receipts_insert_only() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    RAISE EXCEPTION 'expense_receipts rows are immutable'
      USING ERRCODE = 'insufficient_privilege';
  END
  $$;--> statement-breakpoint
CREATE TRIGGER expense_receipts_guard BEFORE UPDATE OR DELETE ON "expense_receipts"
  FOR EACH ROW EXECUTE FUNCTION expense_receipts_insert_only();
