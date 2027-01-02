-- Row-level security for returns to stock, supplier credit notes and re-runs of deductions (same policy as every
-- tenant table). All three are insert-only records.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['stock_returns', 'supplier_credits', 'stock_deduction_runs']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id())',
      t
    );
    EXECUTE format('REVOKE ALL ON %I FROM tably_app', t);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO tably_app', t);
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION stock_waste_forbid_mutation()',
      t || '_immutable', t
    );
  END LOOP;
END
$$;
